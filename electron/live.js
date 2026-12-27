const { execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const OCR_SCRIPT = path.join(__dirname, "..", "scripts", "ocr-image.ps1");

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout || ""));
    });
  });
}

function captureRegion(bounds, file) {
  const script = `
Add-Type -AssemblyName System.Drawing
$src = New-Object System.Drawing.Bitmap ${bounds.width}, ${bounds.height}
$g = [System.Drawing.Graphics]::FromImage($src)
$g.CopyFromScreen(${bounds.x}, ${bounds.y}, 0, 0, (New-Object System.Drawing.Size ${bounds.width}, ${bounds.height}))
$g.Dispose()
$scale = 2
$bmp = New-Object System.Drawing.Bitmap ($src.Width * $scale), ($src.Height * $scale)
$g2 = [System.Drawing.Graphics]::FromImage($bmp)
$g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g2.DrawImage($src, 0, 0, $bmp.Width, $bmp.Height)
$g2.Dispose()
$src.Dispose()
$bmp.Save('${file.replace(/\\/g, "\\\\")}', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
`;
  return run("powershell.exe", ["-NoProfile", "-Command", script]);
}

function ocrFile(file) {
  return run("powershell.exe", ["-NoProfile", "-File", OCR_SCRIPT, "-Path", file]);
}

function ocrJson(file) {
  return run("powershell.exe", ["-NoProfile", "-File", OCR_SCRIPT, "-Path", file, "-Json"]).then((text) =>
    JSON.parse(String(text || "{}").replace(/^\uFEFF/, "").replace(/[\u0000-\u001F]+/g, " "))
  );
}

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

async function scanLive(tftBounds, catalog, meta, pinnedId) {
  if (!tftBounds || tftBounds.width < 800) {
    return { shop: [], lobby: [], augments: [], buys: [], scannedAt: null, error: "TFT window not found" };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tft-live-"));
  const lobbyFile = path.join(dir, "lobby.png");
  const shopFile = path.join(dir, "shop.png");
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
  const augmentFile = path.join(dir, "augments.png");
  const augmentBounds = augmentRegion(tftBounds);
  try {
    await captureRegion(lobbyBounds, lobbyFile);
    await captureRegion(shopBounds, shopFile);
    await captureRegion(augmentBounds, augmentFile);
    const [lobbyOcr, shopOcr, augmentOcr] = await Promise.all([
      ocrJson(lobbyFile),
      ocrJson(shopFile),
      ocrJson(augmentFile).catch(() => ({})),
    ]);
    const augments = augmentChoicesFromOcr(augmentOcr, catalog, augmentBounds, 2);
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { scanLive, augmentChoicesFromOcr, augmentRegion };
