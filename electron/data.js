const fs = require("fs");
const path = require("path");
const { ensureUserDataSeeded } = require("./paths");

function dataDir() {
  return ensureUserDataSeeded();
}

function metaPath() {
  return path.join(dataDir(), "meta.json");
}

function catalogPath() {
  return path.join(dataDir(), "catalog.json");
}

function guidesPath() {
  return path.join(dataDir(), "comp-guides.json");
}

const COMPS_URL =
  "https://api-hc.metatft.com/tft-comps-api/comps_data?queue=1100&patch=current";
const STATS_URL =
  "https://api-hc.metatft.com/tft-comps-api/comps_stats?queue=1100&patch=current&days=3&rank=DIAMOND,MASTER,GRANDMASTER,CHALLENGER";
const LOOKUP_URL =
  "https://data.metatft.com/lookups/TFTSet19_latest_en_us.json";
const PATCH_URL =
  "https://api-hc.metatft.com/tft-explorer-api/total?formatnoarray=true&compact=true&queue=1100&patch=current&days=1";
const AUGMENT_TIERS_URL =
  "https://api-hc.metatft.com/tft-stat-api/augments_tiers?queue=1100&patch=current";
const DDRAGON_VERSION = "16.24.1";

function ensureDir() {
  fs.mkdirSync(dataDir(), { recursive: true });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  ensureDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "tft-overlay/1.0 (personal overlay)" },
  });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function formatCurveValue(raw, format) {
  if (raw == null || Number.isNaN(Number(raw))) return "";
  const value = Number(raw);
  if (format === "percent" || format === "p") {
    return `${Math.round(value * 1000) / 10}%`;
  }
  if (format === "percentMinusOne") {
    return `${Math.round((value - 1) * 1000) / 10}%`;
  }
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

function lookupCurve(curveValues, row, column) {
  const table = curveValues?.[row];
  if (!Array.isArray(table) || !table.length) return null;
  if (column != null && column !== "") {
    const found = table.find((pair) => Number(pair[0]) === Number(column));
    if (found) return found[1];
  }
  return table[0][1];
}

function cleanText(value, curveValues) {
  return String(value || "")
    .replace(/<TFTCurveTable\b([^>]*)\/?>/gi, (_, attrs) => {
      const row = /row="([^"]+)"/i.exec(attrs)?.[1];
      const column = /column="([^"]+)"/i.exec(attrs)?.[1];
      const format = /format="([^"]+)"/i.exec(attrs)?.[1];
      return formatCurveValue(lookupCurve(curveValues, row, column), format);
    })
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<img\b[^>]*id="icon\.([^"]+)"[^>]*>/gi, (_, icon) => {
      const labels = {
        AS: " Attack Speed ",
        AD: " AD ",
        AP: " AP ",
        Health: " Health ",
        Armor: " Armor ",
        MR: " Magic Resist ",
        Mana: " Mana ",
        Star: "★",
        Gold: " Gold ",
        Crit: " Crit Chance ",
        CritChance: " Crit Chance ",
        Critchance: " ",
      };
      return labels[icon] || " ";
    })
    .replace(/<[^>]+>/g, " ")
    .replace(/\{[^}]+\}/g, " ")
    .replace(/@[A-Za-z0-9_]+@/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.])/g, "$1")
    .replace(/(\d)\s+%/g, "$1%")
    .replace(/\s+TFT Macao Open\.?\s*2024\.?$/i, "")
    .trim();
}

function prettyPatch(meta) {
  const release = String(meta?.release || "");
  const match = release.match(/rls-(\d+\.\d+)/i);
  if (match) return match[1];
  if (meta?.patch && meta.patch !== "pbe") return String(meta.patch);
  return "19.2";
}

// MetaTFT's traits_string suffix is the active breakpoint tier, not a unit count
// (three Heartsteel units is "DA_Heartsteel19_2").
function traitTier(token) {
  const match = String(token).match(/_(\d+)$/);
  return match ? Number(match[1]) : 1;
}

// Null when unit counts cannot place the trait: K/DA breakpoints are total star
// levels ("(3★) POP/STARS"), and some traits only ship placeholder effects.
function traitBreakpoints(catalog, apiName) {
  const info = catalog.traits?.[apiName];
  if (!info) return null;
  const effects = info.effects || [];
  if (effects.some((effect) => /★/.test(effect.desc || ""))) return null;
  const mins = effects.map((effect) => Number(effect.minUnits)).filter((min) => min > 0);
  if (mins.length) return [...new Set(mins)].sort((a, b) => a - b);
  return (info.units || []).length <= 1 ? [1] : null;
}

function catalogUnit(catalog, ref) {
  if (!ref) return null;
  return (
    catalog.units?.[ref] ||
    Object.values(catalog.units || {}).find((unit) => unit.name === ref) ||
    null
  );
}

// Emblem apiNames mostly follow the trait (DA_Heartsteel19_Emblem), but not all
// (the Prodigy Emblem is TFT_Emblem_CHANGEME), so fall back to the display name.
function emblemTraitApiName(catalog, ref) {
  const name = typeof ref === "string" ? ref : ref?.apiName || ref?.name;
  const item =
    catalog.items?.[name] || Object.values(catalog.items || {}).find((entry) => entry.name === name);
  if (!item || !(item.tags || []).includes("Emblem")) return null;
  const byApi = item.apiName.replace(/_Emblem$/, "");
  if (catalog.traits?.[byApi]) return byApi;
  const traitName = item.name.replace(/\s*Emblem$/i, "").toLowerCase();
  return Object.values(catalog.traits || {}).find((trait) => trait.name.toLowerCase() === traitName)?.apiName || null;
}

// A trait counts each distinct champion once, plus emblems on champions that lack it.
function traitSources(comp, catalog) {
  const counts = {};
  const emblems = {};
  const holders = new Map();
  for (const unit of comp.units || []) {
    const info = catalogUnit(catalog, unit.apiName) || catalogUnit(catalog, unit.name);
    if (!info || holders.has(info.apiName)) continue;
    holders.set(info.apiName, new Set(info.traitApiNames || []));
    for (const apiName of info.traitApiNames || []) counts[apiName] = (counts[apiName] || 0) + 1;
  }
  for (const build of comp.items || []) {
    const info = catalogUnit(catalog, build.unitApiName) || catalogUnit(catalog, build.unit);
    const traits = info && holders.get(info.apiName);
    if (!traits) continue;
    for (const item of build.items || []) {
      const apiName = emblemTraitApiName(catalog, item);
      if (!apiName || traits.has(apiName)) continue;
      traits.add(apiName);
      counts[apiName] = (counts[apiName] || 0) + 1;
      emblems[apiName] = (emblems[apiName] || 0) + 1;
    }
  }
  return { counts, emblems };
}

// `listed` is the comp's existing entry for the trait; MetaTFT lists only active traits.
function traitEntry(catalog, apiName, count, emblems, listed) {
  const info = traitInfo(catalog, apiName);
  const breakpoints = traitBreakpoints(catalog, apiName);
  const base = { apiName, name: info.name, icon: info.icon, count, emblems, breakpoints };
  if (!breakpoints) {
    return {
      ...base,
      tier: listed ? listed.tier ?? null : 0,
      breakpoint: null,
      next: null,
      active: listed ? listed.active ?? true : false,
    };
  }
  const reached = breakpoints.filter((min) => count >= min);
  return {
    ...base,
    tier: reached.length,
    breakpoint: reached.length ? reached[reached.length - 1] : 0,
    next: breakpoints.find((min) => count < min) || null,
    active: reached.length > 0,
  };
}

// Counts come from the comp's units and emblems, not from MetaTFT's traits_string,
// whose suffix is a breakpoint tier. Listed traits no unit carries (Superstar) keep
// the values they came with.
function withUnitTraitCounts(comp, catalog) {
  if (!catalog?.units) return comp;
  const { counts, emblems } = traitSources(comp, catalog);
  const listed = new Map((comp.traits || []).map((trait) => [trait.apiName, trait]));
  const traits = Object.entries(counts).map(([apiName, count]) =>
    traitEntry(catalog, apiName, count, emblems[apiName] || 0, listed.get(apiName))
  );
  for (const trait of comp.traits || []) {
    if (!counts[trait.apiName]) traits.push({ ...trait, active: trait.active ?? true });
  }
  traits.sort(
    (a, b) =>
      Number(b.active) - Number(a.active) ||
      b.count - a.count ||
      String(a.name).localeCompare(String(b.name))
  );
  return { ...comp, traits };
}

function withMetaTraitCounts(meta, catalog) {
  if (!meta || !catalog?.units || !Array.isArray(meta.comps)) return meta;
  return { ...meta, comps: meta.comps.map((comp) => withUnitTraitCounts(comp, catalog)) };
}

function traitApiName(token) {
  return String(token).replace(/_\d+$/, "");
}

function iconUrl(kind, apiName) {
  if (!apiName) return "";
  return `https://cdn.metatft.com/file/metatft/${kind}/${String(apiName).toLowerCase()}.png`;
}

function ddragonChampIcon(apiName) {
  return `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VERSION}/img/tft-champion/${apiName}.png`;
}

function ddragonItemIcon(apiName) {
  return `https://ddragon.leagueoflegends.com/cdn/${DDRAGON_VERSION}/img/tft-item/${apiName}.png`;
}

function buildCatalog(lookup) {
  const units = {};
  for (const unit of lookup.units || []) {
    if (!unit.apiName || !unit.shopUnit) continue;
    const iconKey = (unit.assetNames && unit.assetNames[0]) || unit.apiName;
    const entry = {
      apiName: unit.apiName,
      name: unit.name,
      cost: unit.cost,
      traits: unit.traits || [],
      traitApiNames: unit.traitApiNames || [],
      ability: unit.ability
        ? {
            name: unit.ability.name,
            desc: cleanText(unit.ability.desc, unit.ability.curveValues || unit.curveValues),
          }
        : null,
      stats: unit.stats || null,
      icon: iconUrl("champions", iconKey),
      fallbackIcon: ddragonChampIcon(unit.apiName),
      code: unit.code || "",
    };
    units[unit.apiName] = entry;
    if (unit.characterName) units[unit.characterName] = entry;
    for (const alias of unit.assetNames || []) units[alias] = entry;
  }

  const items = {};
  for (const item of lookup.items || []) {
    if (!item.apiName) continue;
    items[item.apiName] = {
      apiName: item.apiName,
      name: item.name,
      desc: cleanText(item.desc, item.curveValues),
      composition: item.composition || [],
      tags: item.tags || [],
      icon: iconUrl("items", item.apiName),
      fallbackIcon: ddragonItemIcon(item.apiName),
    };
  }

  const traits = {};
  for (const trait of lookup.traits || []) {
    if (!trait.apiName) continue;
    traits[trait.apiName] = {
      apiName: trait.apiName,
      name: trait.name,
      desc: cleanText(trait.desc, trait.curveValues),
      units: trait.units || [],
      effects: (trait.effects || [])
        .map((effect) => ({
          minUnits: effect.minUnits,
          maxUnits: effect.maxUnits,
          desc: cleanText(effect.desc, trait.curveValues),
        }))
        .filter((effect) => effect.desc),
      icon: iconUrl("traits", trait.apiName),
    };
  }

  const augments = {};
  for (const augment of lookup.augments || []) {
    if (!augment.apiName) continue;
    augments[augment.apiName] = {
      apiName: augment.apiName,
      name: augment.name,
      desc: cleanText(augment.desc, augment.curveValues),
      rarity: augment.rarity || "",
      icon: iconUrl("augments", augment.apiName),
    };
  }

  const recipes = Object.values(items)
    .filter((item) => item.composition.length === 2)
    .map((item) => ({
      apiName: item.apiName,
      name: item.name,
      a: item.composition[0],
      b: item.composition[1],
    }));

  const components = Object.values(items).filter((item) =>
    /^DA_Component_/.test(item.apiName)
  );

  const seenUnits = new Set();
  const shopUnits = [];
  for (const unit of lookup.units || []) {
    if (!unit.apiName || !unit.shopUnit || seenUnits.has(unit.apiName)) continue;
    seenUnits.add(unit.apiName);
    shopUnits.push(units[unit.apiName]);
  }
  shopUnits.sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));

  return {
    set: lookup._metadata?.set || "TFTSet19",
    setName: lookup._metadata?.setName || "Set 19",
    patch: prettyPatch(lookup._metadata),
    generatedAt: lookup._metadata?.generated || null,
    units,
    shopUnits,
    items,
    traits,
    augments,
    recipes,
    components,
    augmentTiers: {},
  };
}

function livePatchLabel(payload, fallback) {
  const resolved = payload?.resolved_patch;
  if (!resolved?.patch) return fallback;
  return `${resolved.patch}${resolved.b_patch_version || ""}`;
}

function parseAugmentTiers(payload) {
  const tiers = {};
  const list = payload?.content?.content?.tierList || [];
  for (const row of list) {
    for (const entry of row.content || []) {
      if (entry?.id) tiers[entry.id] = row.label;
    }
  }
  return tiers;
}

function unitInfo(catalog, apiName) {
  return (
    catalog.units[apiName] || {
      apiName,
      name: apiName.replace(/^DA_/, "").replace(/19(_.*)?$/, ""),
      cost: 0,
      traits: [],
      icon: iconUrl("champions", apiName),
    }
  );
}

function itemInfo(catalog, apiName) {
  return (
    catalog.items[apiName] || {
      apiName,
      name: apiName.replace(/^DA_/, ""),
      composition: [],
      icon: iconUrl("items", apiName),
    }
  );
}

function traitInfo(catalog, apiName) {
  return (
    catalog.traits[apiName] || {
      apiName,
      name: apiName.replace(/^DA_/, "").replace(/19$/, ""),
      icon: iconUrl("traits", apiName),
    }
  );
}

function tierFromAvg(avg) {
  if (avg <= 4.15) return "S+";
  if (avg <= 4.3) return "S";
  if (avg <= 4.45) return "A";
  if (avg <= 4.65) return "B";
  return "C";
}

function compName(cluster, catalog) {
  const parts = (cluster.name || []).map((entry) => {
    if (entry.type === "unit") return unitInfo(catalog, entry.name).name;
    return traitInfo(catalog, entry.name).name;
  });
  if (parts.length) return parts.join(" ");
  const first = String(cluster.units_string || "")
    .split(",")[0]
    .trim();
  return unitInfo(catalog, first).name || "Unknown comp";
}

function statsFor(statsMap, clusterId) {
  const row = statsMap.get(String(clusterId));
  if (!row || !Array.isArray(row.places) || row.places.length < 9) {
    return { games: row?.count || 0, avgPlace: null, top4Rate: 0, winRate: 0 };
  }
  const places = row.places.slice(0, 8);
  const games = row.count || places.reduce((sum, n) => sum + n, 0);
  const weighted = places.reduce((sum, n, i) => sum + n * (i + 1), 0);
  const top4 = places.slice(0, 4).reduce((sum, n) => sum + n, 0);
  return {
    games,
    avgPlace: games ? weighted / games : null,
    top4Rate: games ? top4 / games : 0,
    winRate: games ? places[0] / games : 0,
  };
}

function normalizeComps(compsPayload, statsPayload, catalog, totalGames) {
  const details = compsPayload?.results?.data?.cluster_details || {};
  const statsMap = new Map(
    (statsPayload?.results || [])
      .filter((row) => row.cluster)
      .map((row) => [String(row.cluster), row])
  );

  const comps = [];
  for (const cluster of Object.values(details)) {
    const stats = statsFor(statsMap, cluster.Cluster);
    const games = stats.games || cluster.overall?.count || 0;
    if (games < 1500) continue;
    const avgPlace = stats.avgPlace ?? cluster.overall?.avg ?? 4.5;
    const units = String(cluster.units_string || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((apiName) => {
        const info = unitInfo(catalog, apiName);
        return {
          apiName,
          name: info.name,
          cost: info.cost,
          traits: info.traits,
          icon: info.icon,
          code: info.code || "",
          carry: (cluster.stars || []).slice(0, 2).includes(apiName),
        };
      })
      .sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name));

    const traits = String(cluster.traits_string || "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((token) => {
        const apiName = traitApiName(token);
        const info = traitInfo(catalog, apiName);
        return {
          apiName,
          name: info.name,
          tier: traitTier(token),
          count: traitTier(token),
          icon: info.icon,
        };
      });

    const buildsByUnit = {};
    for (const build of cluster.builds || []) {
      if (!build.unit || !Array.isArray(build.buildName)) continue;
      if (!buildsByUnit[build.unit]) buildsByUnit[build.unit] = [];
      buildsByUnit[build.unit].push(build);
    }

    const items = Object.entries(buildsByUnit)
      .map(([unitApi, builds]) => {
        const best = builds
          .filter((build) => (build.num_items || build.buildName.length) >= 2)
          .sort((a, b) => a.avg - b.avg || b.count - a.count)[0];
        if (!best) return null;
        return {
          unit: unitInfo(catalog, unitApi).name,
          unitApiName: unitApi,
          items: best.buildName.map((apiName) => ({
            apiName,
            name: itemInfo(catalog, apiName).name,
            icon: itemInfo(catalog, apiName).icon,
          })),
          avgPlace: best.avg,
        };
      })
      .filter(Boolean)
      .slice(0, 3);

    comps.push(withUnitTraitCounts({
      id: String(cluster.Cluster),
      name: compName(cluster, catalog),
      tier: tierFromAvg(avgPlace),
      style: cluster.levelling || "",
      avgPlace: Number(avgPlace.toFixed(2)),
      top4Rate: Number((stats.top4Rate || 0).toFixed(3)),
      winRate: Number((stats.winRate || 0).toFixed(3)),
      playRate: Number((games / Math.max(totalGames, 1)).toFixed(3)),
      games,
      units,
      traits,
      carries: (cluster.stars || [])
        .slice(0, 2)
        .map((apiName) => unitInfo(catalog, apiName).name),
      items,
    }, catalog));
  }

  const order = { "S+": 0, S: 1, A: 2, B: 3, C: 4 };
  comps.sort(
    (a, b) =>
      (order[a.tier] ?? 9) - (order[b.tier] ?? 9) || a.avgPlace - b.avgPlace
  );
  return comps;
}

async function refreshAll(reason = "manual") {
  const [lookup, compsPayload, statsPayload, patchPayload, augmentPayload] =
    await Promise.all([
      fetchJson(LOOKUP_URL),
      fetchJson(COMPS_URL),
      fetchJson(STATS_URL),
      fetchJson(PATCH_URL).catch(() => null),
      fetchJson(AUGMENT_TIERS_URL).catch(() => null),
    ]);

  const catalog = buildCatalog(lookup);
  catalog.patch = livePatchLabel(patchPayload, catalog.patch);
  catalog.augmentTiers = parseAugmentTiers(augmentPayload);
  const totalGames =
    (statsPayload.results || []).find((row) => row.cluster === "")?.places?.[0] ||
    compsPayload?.results?.games?.Overall?.[0]?.count ||
    1;
  const comps = normalizeComps(compsPayload, statsPayload, catalog, totalGames);

  const meta = {
    source: "metatft",
    reason,
    set: catalog.set,
    setName: catalog.setName,
    patch: catalog.patch,
    updatedAt: new Date().toISOString(),
    sourceUpdatedAt: compsPayload.updated
      ? new Date(compsPayload.updated).toISOString()
      : null,
    rankFilter: "DIAMOND+",
    comps,
  };

  writeJson(catalogPath(), catalog);
  writeJson(metaPath(), meta);
  return { meta, catalog };
}

async function readLivePatch() {
  const payload = await fetchJson(PATCH_URL);
  return livePatchLabel(payload, null);
}

function loadCached() {
  ensureUserDataSeeded();
  const catalog = readJson(catalogPath());
  return {
    meta: withMetaTraitCounts(readJson(metaPath()), catalog),
    catalog,
    guides: readJson(guidesPath())?.guides || [],
  };
}

function isStale(meta, maxAgeMs = 6 * 60 * 60 * 1000) {
  if (!meta?.updatedAt) return true;
  return Date.now() - new Date(meta.updatedAt).getTime() > maxAgeMs;
}

module.exports = {
  get DATA_DIR() {
    return dataDir();
  },
  get META_PATH() {
    return metaPath();
  },
  get CATALOG_PATH() {
    return catalogPath();
  },
  get GUIDES_PATH() {
    return guidesPath();
  },
  refreshAll,
  loadCached,
  isStale,
  readJson,
  readLivePatch,
  normalizeComps,
  withMetaTraitCounts,
};
