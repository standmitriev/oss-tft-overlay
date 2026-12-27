function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function ocrWords(result) {
  const words = [];
  for (const line of asArray(result.lines)) {
    for (const word of asArray(line.words)) words.push(word);
  }
  return words;
}

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function namesInText(text, names) {
  const hay = ` ${normalize(text)} `;
  return names.filter((name) => {
    const needle = normalize(name);
    return needle.length >= 3 && hay.includes(` ${needle} `);
  });
}

function parseLobby(text) {
  const raw = String(text || "")
    .replace(/\b\d{1,3}\s*%/g, " ")
    .replace(/[^\w\s']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hpValues = [...raw.matchAll(/\b(\d{1,3})\b/g)]
    .map((match) => Number(match[1]))
    .filter((value) => value >= 0 && value <= 100);
  const names = raw
    .replace(/\b\d{1,3}\b/g, " ")
    .split(/\s+/)
    .map((name) => name.trim())
    .filter((name) => name.length >= 3 && !/^(the|and|for)$/i.test(name));
  const merged = [];
  for (const name of names) {
    const prev = merged[merged.length - 1];
    if (prev && (/^[a-z]/.test(name) || /^(Game|Kat|Nas\d+)$/i.test(name))) {
      merged[merged.length - 1] = `${prev}${/^[A-Z0-9]/.test(name) && !/^Game$/i.test(name) ? "" : " "}${name}`.replace(/\s+/g, " ");
    } else {
      merged.push(name);
    }
  }
  return merged.slice(0, 8).map((name, index) => ({
    name: name.replace(/\s+/g, ""),
    hp: hpValues[index] ?? null,
  }));
}

function nextOdds(players) {
  // Nameplates are opponents. The local player usually has no nameplate,
  // so the equal share is split across the living opponents we can see.
  const alive = players.filter((player) => player.hp == null || player.hp > 0);
  const pct = alive.length ? Math.round((100 / alive.length) * 10) / 10 : 0;
  return players.map((player) => ({
    ...player,
    nextPct: player.hp === 0 ? 0 : pct,
  }));
}

function screenBox(word, origin, scale) {
  return {
    x: Math.round(origin.x + Number(word.x || 0) / scale),
    y: Math.round(origin.y + Number(word.y || 0) / scale),
    w: Math.round(Number(word.w || 0) / scale),
    h: Math.round(Number(word.h || 0) / scale),
  };
}

function shopSlotsFromOcr(result, catalog, origin, scale) {
  const units = catalog?.shopUnits || [];
  const byName = new Map(units.map((unit) => [normalize(unit.name), unit]));
  const slots = [];
  for (const word of ocrWords(result)) {
    const unit = byName.get(normalize(word.text));
    if (!unit) continue;
    const box = screenBox(word, origin, scale);
    slots.push({
      name: unit.name,
      cost: unit.cost || null,
      icon: unit.icon || "",
      box,
      badge: { x: box.x - 6, y: Math.max(origin.y + 8, box.y - 86) },
    });
  }
  slots.sort((a, b) => a.box.x - b.box.x);
  return slots.map((slot, index) => ({ ...slot, slot: index }));
}

function lobbyFromOcr(result, origin, scale) {
  const names = [];
  const numbers = [];
  for (const line of asArray(result.lines)) {
    const words = asArray(line.words).filter((word) => {
      const token = String(word.text || "").trim();
      return token && !/^\d{1,3}%$/.test(token) && !/^x$/i.test(token) && !/^vs$/i.test(token);
    });
    if (!words.length) continue;
    const text = words.map((word) => String(word.text || "").trim()).filter(Boolean).join(" ");
    const box = screenBox(
      {
        x: Math.min(...words.map((word) => Number(word.x || 0))),
        y: Math.min(...words.map((word) => Number(word.y || 0))),
        w:
          Math.max(...words.map((word) => Number(word.x || 0) + Number(word.w || 0))) -
          Math.min(...words.map((word) => Number(word.x || 0))),
        h: Math.max(...words.map((word) => Number(word.h || 0))),
      },
      origin,
      scale
    );
    if (/^\d{1,3}%(\s*x)?$/i.test(text.replace(/\s+/g, " ").trim()) || /^x$/i.test(text) || /^vs\b/i.test(text)) {
      continue;
    }
    if (/%/.test(text)) continue;
    if (/^\d{1,3}$/.test(text)) {
      const value = Number(text);
      if (value >= 0 && value <= 100) numbers.push({ value, box });
      continue;
    }
    if (!/[a-z]/i.test(text) || /^[^a-z0-9]/i.test(text)) continue;
    if (/level\s*\d/i.test(text) || /!/.test(text)) continue;
    if (text.replace(/[^a-z0-9]/gi, "").length < 3) continue;
    names.push({ name: text, box });
  }
  names.sort((a, b) => a.box.y - b.box.y);
  const players = names.slice(0, 8).map((entry) => {
    const hp = numbers.find((item) => Math.abs(item.box.y - entry.box.y) < 28);
    return {
      name: entry.name,
      hp: hp ? hp.value : null,
      box: entry.box,
      badge: { x: entry.box.x, y: entry.box.y + entry.box.h + 3 },
    };
  });
  return nextOdds(players);
}

function augmentKey(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[’`]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => (/^[il1|]{2,3}$/.test(token) ? "i".repeat(token.length) : token))
    .join(" ")
    .replace(/'/g, "");
}

function editDistance(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length];
}

function augmentIndex(catalog) {
  const index = new Map();
  for (const augment of Object.values(catalog?.augments || {})) {
    if (!augment?.name) continue;
    const key = augmentKey(augment.name);
    if (key.length < 4) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(augment);
  }
  return index;
}

function pickVariant(candidates, rawText) {
  if (candidates.length === 1) return candidates[0];
  const plus = (String(rawText).match(/\+/g) || []).length;
  return (
    candidates.find((augment) => (augment.name.match(/\+/g) || []).length === plus) ||
    candidates.find((augment) => !/\+/.test(augment.name)) ||
    candidates[0]
  );
}

function matchAugment(rawText, index) {
  const key = augmentKey(rawText);
  if (key.length < 4) return null;
  if (index.has(key)) return pickVariant(index.get(key), rawText);
  let best = null;
  for (const [name, candidates] of index) {
    if (Math.abs(name.length - key.length) > 3) continue;
    const distance = editDistance(name, key);
    const limit = Math.max(1, Math.floor(name.length * 0.15));
    if (distance <= limit && (!best || distance < best.distance)) best = { distance, candidates };
  }
  return best ? pickVariant(best.candidates, rawText) : null;
}

// Card titles sit on one baseline, so OCR can merge them into one line.
// Split each line wherever the gap between words is much wider than a space.
function wordGroups(result) {
  const groups = [];
  for (const line of asArray(result.lines)) {
    const words = asArray(line.words)
      .filter((word) => String(word.text || "").trim())
      .sort((a, b) => Number(a.x) - Number(b.x));
    let current = [];
    for (const word of words) {
      const prev = current[current.length - 1];
      const gap = prev ? Number(word.x) - (Number(prev.x) + Number(prev.w)) : 0;
      const height = Math.max(Number(word.h) || 0, Number(prev?.h) || 0, 8);
      if (prev && gap > height * 2.5) {
        groups.push(current);
        current = [];
      }
      current.push(word);
    }
    if (current.length) groups.push(current);
  }
  return groups;
}

function augmentChoicesFromOcr(result, catalog, origin, scale) {
  const index = augmentIndex(catalog);
  const found = [];
  for (const words of wordGroups(result)) {
    const text = words.map((word) => String(word.text || "").trim()).join(" ");
    const augment = matchAugment(text, index);
    if (!augment) continue;
    const left = Math.min(...words.map((word) => Number(word.x)));
    const top = Math.min(...words.map((word) => Number(word.y)));
    const right = Math.max(...words.map((word) => Number(word.x) + Number(word.w)));
    const bottom = Math.max(...words.map((word) => Number(word.y) + Number(word.h)));
    const box = screenBox({ x: left, y: top, w: right - left, h: bottom - top }, origin, scale);
    if (found.some((item) => item.apiName === augment.apiName)) continue;
    found.push({
      apiName: augment.apiName,
      name: augment.name,
      box,
      badge: { x: Math.round(box.x + box.w / 2), y: Math.max(origin.y, box.y - 52) },
    });
  }
  found.sort((a, b) => a.box.x - b.box.x);
  const columns = found.filter(
    (item, i) => i === 0 || item.box.x - found[i - 1].box.x > origin.width * 0.12
  );
  return columns.length >= 2 ? columns.slice(0, 4) : [];
}

function shopAdvice(shopNames, catalog, meta, pinnedId) {
  const units = catalog?.shopUnits || [];
  const byName = new Map(units.map((unit) => [unit.name.toLowerCase(), unit]));
  const pinned = (meta?.comps || []).find((comp) => comp.id === pinnedId);
  const pinnedNames = new Set((pinned?.units || []).map((unit) => unit.name.toLowerCase()));
  const topNames = new Map();
  for (const comp of (meta?.comps || []).slice(0, 12)) {
    for (const unit of comp.units || []) {
      const key = unit.name.toLowerCase();
      if (!topNames.has(key)) topNames.set(key, comp.name);
    }
  }
  return shopNames.map((name) => {
    const unit = byName.get(name.toLowerCase());
    const pinnedHit = pinnedNames.has(name.toLowerCase());
    const metaHit = topNames.get(name.toLowerCase());
    return {
      name,
      cost: unit?.cost || null,
      icon: unit?.icon || "",
      buy: pinnedHit || Boolean(metaHit),
      reason: pinnedHit
        ? `Needed for ${pinned.name}`
        : metaHit
          ? `Used in ${metaHit}`
          : "Skip unless you are flexing",
    };
  });
}

// Band across the augment choice cards that holds their titles.
function augmentRegion(tftBounds) {
  return {
    x: Math.round(tftBounds.x + tftBounds.width * 0.15),
    y: Math.round(tftBounds.y + tftBounds.height * 0.42),
    width: Math.round(tftBounds.width * 0.7),
    height: Math.round(tftBounds.height * 0.16),
  };
}

// Titles are large enough at 1440p to read unscaled, which is ~5x faster than 2x.
function augmentOcrScale(tftBounds) {
  return tftBounds.height >= 1300 ? 1 : 1.5;
}

// The cards are laid out from the screen centre, scaled to the largest 16:9 box
// that fits the window (window height on 16:9 and wider screens).
const CARD_SPACING = 0.3986;

// A patch of each card's dark body under its title, as flat [x, y, w, h, ...].
function augmentProbeRects(tftBounds) {
  const unit = Math.min(tftBounds.height, (tftBounds.width * 9) / 16);
  const cy = tftBounds.y + tftBounds.height / 2;
  const rects = [];
  for (const k of [-1, 0, 1]) {
    const cx = tftBounds.x + tftBounds.width / 2 + k * CARD_SPACING * unit;
    rects.push(
      Math.round(cx - 0.06 * unit),
      Math.round(cy + 0.06 * unit),
      Math.round(0.12 * unit),
      Math.round(0.1 * unit)
    );
  }
  return rects;
}

// Card bodies are dark navy (>0.5 of the patch); the board is under 0.03.
// Two of three keeps the previous answer so reroll and hover animations do not flicker,
// while hiding the cards drops all three at once.
function augmentCardsVisible(stats, wasVisible) {
  const dark = asArray(stats).filter((cell) => Number(cell?.[0]) >= 0.3).length;
  if (dark >= 3) return true;
  if (dark <= 1) return false;
  return Boolean(wasVisible);
}

// A new read replaces the card in the same column and keeps the others,
// so a reroll or a partial read does not drop cards that were already known.
function mergeAugmentChoices(current, next, minGap) {
  const merged = (current || []).filter(
    (item) => !(next || []).some((fresh) => Math.abs(fresh.box.x + fresh.box.w / 2 - (item.box.x + item.box.w / 2)) < minGap)
  );
  return [...merged, ...(next || [])].sort((a, b) => a.box.x - b.box.x).slice(0, 4);
}

async function readAugments(worker, tftBounds, catalog) {
  const region = augmentRegion(tftBounds);
  const scale = augmentOcrScale(tftBounds);
  const [ocr] = await worker.request(
    "ocr",
    { regions: [{ x: region.x, y: region.y, w: region.width, h: region.height, scale }] },
    4000
  );
  return augmentChoicesFromOcr(ocr || {}, catalog, region, scale);
}

async function scanLive(worker, tftBounds, catalog, meta, pinnedId) {
  if (!tftBounds || tftBounds.width < 800) {
    return { shop: [], lobby: [], augments: [], buys: [], scannedAt: null, error: "TFT window not found" };
  }
  const lobbyBounds = {
    x: Math.round(tftBounds.x + tftBounds.width * 0.82),
    y: Math.round(tftBounds.y + tftBounds.height * 0.08),
    width: Math.round(tftBounds.width * 0.18),
    height: Math.round(tftBounds.height * 0.74),
  };
  const shopBounds = {
    x: Math.round(tftBounds.x + tftBounds.width * 0.2),
    y: Math.round(tftBounds.y + tftBounds.height * 0.86),
    width: Math.round(tftBounds.width * 0.58),
    height: Math.round(tftBounds.height * 0.13),
  };
  const region = (bounds, scale = 2) => ({ x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height, scale });
  const augmentBounds = augmentRegion(tftBounds);
  const augmentScale = augmentOcrScale(tftBounds);
  try {
    const [lobbyOcr, shopOcr, augmentOcr] = await worker.request(
      "ocr",
      { regions: [region(lobbyBounds), region(shopBounds), region(augmentBounds, augmentScale)] },
      8000
    );
    const augments = augmentChoicesFromOcr(augmentOcr || {}, catalog, augmentBounds, augmentScale);
    const lobbyText = String(lobbyOcr.text || "");
    const shopText = String(shopOcr.text || "");
    const unitNames = (catalog?.shopUnits || []).map((unit) => unit.name);
    const shopNames = namesInText(shopText, unitNames);
    const slots = shopSlotsFromOcr(shopOcr, catalog, shopBounds, 2);
    const lobbyPlayers = lobbyFromOcr(lobbyOcr, lobbyBounds, 2).filter((player) => player.hp != null);
  const lobby = lobbyPlayers.length >= 3 ? nextOdds(lobbyPlayers) : [];
    const shop = (slots.length ? slots : shopAdvice(shopNames, catalog, meta, pinnedId)).map((slot) => ({
      ...slot,
      buy: false,
      reason: "",
    }));
    return {
      shop,
      shopNames: shop.map((slot) => slot.name),
      lobby,
      augments,
      buys: [],
      lobbyText: lobbyText.trim(),
      shopText: shopText.trim(),
      scannedAt: new Date().toISOString(),
      error: null,
    };
  } catch (err) {
    return {
      shop: [],
      lobby: [],
      augments: [],
      buys: [],
      scannedAt: new Date().toISOString(),
      error: String(err.message || err),
    };
  }
}

module.exports = {
  scanLive,
  readAugments,
  augmentChoicesFromOcr,
  augmentRegion,
  augmentOcrScale,
  augmentProbeRects,
  augmentCardsVisible,
  mergeAugmentChoices,
};
