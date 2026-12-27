const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "catalog.json"), "utf8"));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "meta.json"), "utf8"));

const byApi = new Map();
const byName = new Map();
for (const unit of Object.values(catalog.units || {})) {
  if (!unit?.name) continue;
  byApi.set(unit.apiName, unit.name);
  byName.set(norm(unit.name), unit.name);
}

function norm(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

async function get(url) {
  const res = await fetch(url, { headers: { "user-agent": "Mozilla/5.0" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.text();
}

function textOf(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function canonicalName(name) {
  const cleaned = String(name || "")
    .replace(/\(.*?\)/g, "")
    .trim();
  return byName.get(norm(cleaned)) || cleaned;
}

function namesFromList(value) {
  return String(value || "")
    .split(",")
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter(Boolean)
    .map(canonicalName);
}

function parseRows(text) {
  const finalAt = text.search(/Final board/i);
  if (finalAt < 0) return null;
  const slice = text.slice(finalAt, finalAt + 700);
  const labels = [
    ["front", "Front row:"],
    ["second", "Second row:"],
    ["third", "Third row:"],
    ["back", "Back row:"],
  ];
  const found = labels
    .map(([key, label]) => ({ key, at: slice.toLowerCase().indexOf(label.toLowerCase()), label }))
    .filter((row) => row.at >= 0)
    .sort((a, b) => a.at - b.at);
  const rows = {};
  found.forEach((row, index) => {
    const start = row.at + row.label.length;
    const end = index + 1 < found.length ? found[index + 1].at : slice.length;
    let value = slice.slice(start, end).trim();
    const itemsAt = value.search(/\sItems\b/i);
    if (itemsAt >= 0) value = value.slice(0, itemsAt);
    value = value.replace(/\.\s*$/, "");
    rows[row.key] = namesFromList(value);
  });
  return Object.keys(rows).length ? rows : null;
}

function overlap(guideUnits, comp) {
  const have = new Set((comp.units || []).map((unit) => norm(unit.name)));
  const hits = guideUnits.filter((name) => have.has(norm(name))).length;
  return {
    hits,
    score: hits / Math.max(guideUnits.length, 1),
  };
}

function bestComps(guideUnits) {
  return (meta.comps || [])
    .map((comp) => ({ comp, ...overlap(guideUnits, comp) }))
    .filter((row) => row.hits >= 4 && row.score >= 0.75)
    .sort((a, b) => b.score - a.score || b.hits - a.hits);
}

function academyUnits(html) {
  const counts = {};
  for (const match of html.matchAll(/champion_icons\/(DA_[A-Za-z0-9_]+)\.webp/g)) {
    counts[match[1]] = (counts[match[1]] || 0) + 1;
  }
  return Object.entries(counts)
    .filter(([, count]) => count >= 4)
    .map(([api]) => byApi.get(api))
    .filter(Boolean);
}

function academyName(html) {
  const headline = html.match(/"headline":"([^"]+)"/);
  if (headline) return headline[1];
  const title = html.match(/<title>([^<]+)/);
  return title ? title[1].replace(/\s+TFT Comp Guide.*$/i, "").trim() : "";
}

function academyRows(html) {
  const start = html.indexOf("Positioning Example");
  if (start < 0) return null;
  const end = html.indexOf("Alt Builds", start);
  const chunk = html.slice(start, end > start ? end : start + 50000);
  const parts = chunk.split("flex w-full flex-row items-center justify-center gap-x-1.5");
  const rows = parts.slice(1, 5).map((part) => {
    const cells = part.split("max-w-25");
    return cells.slice(1).map((cell) => {
      const icon = cell.match(/champion_icons\/(DA_[A-Za-z0-9_]+)\.webp/);
      return icon ? byApi.get(icon[1]) || null : null;
    });
  });
  if (rows.length < 4 || !rows.some((row) => row.some(Boolean))) return null;
  return rows;
}

(async () => {
  const guideIndex = await get("https://tftguides.net/comps/");
  const guidePaths = [...new Set([...guideIndex.matchAll(/href="(\/comps\/[a-z0-9-]+\/)"/g)].map((m) => m[1]))];
  const academyMap = await get("https://tftacademy.com/sitemap.xml");
  const academyUrls = [...new Set([...academyMap.matchAll(/https:\/\/tftacademy\.com\/tierlist\/comps\/set-19[^<\s]*/g)].map((m) => m[0]))];

  const guides = [];

  for (const guidePath of guidePaths) {
    const html = await get(`https://tftguides.net${guidePath}`);
    const text = textOf(html);
    const name = (html.match(/<h1[^>]*>([^<]+)/) || [])[1]?.replace(/:.*$/, "").trim();
    const rows = parseRows(text);
    const units = rows
      ? [...new Set(Object.values(rows).flat())]
      : [];
    if (!name || units.length < 4) {
      console.log("skip guide", guidePath, name, units.length);
      continue;
    }
    const matches = bestComps(units);
    guides.push({
      name,
      source: "Mobalytics",
      units,
      rows,
      compIds: matches.slice(0, 2).map((row) => row.comp.id),
    });
    console.log(
      "mobalytics",
      name,
      "->",
      matches.slice(0, 2).map((row) => `${row.comp.name} ${row.hits}/${units.length}`).join(" | ") || "NO MATCH"
    );
  }

  for (const url of academyUrls) {
    const html = await get(url);
    const name = academyName(html);
    const units = academyUnits(html);
    const hexes = academyRows(html);
    const boardUnits = hexes ? [...new Set(hexes.flat().filter(Boolean))] : units;
    const matchUnits = boardUnits.length >= 4 ? boardUnits : units;
    if (!name || matchUnits.length < 3) {
      console.log("skip academy", url, name, matchUnits.length);
      continue;
    }
    const matches = bestComps(matchUnits);
    guides.push({
      name,
      source: "TFT Academy",
      units: matchUnits,
      hexes,
      compIds: matches.slice(0, 2).map((row) => row.comp.id),
    });
    console.log(
      "academy",
      name,
      "->",
      matches.slice(0, 2).map((row) => `${row.comp.name} ${row.hits}/${matchUnits.length}`).join(" | ") || "NO MATCH",
      hexes ? "hex" : "nohex"
    );
  }

  const out = {
    updatedAt: new Date().toISOString(),
    guides,
  };
  fs.writeFileSync(path.join(ROOT, "data", "comp-guides.json"), JSON.stringify(out, null, 2));
  const matched = guides.filter((guide) => guide.compIds.length).length;
  console.log("wrote", guides.length, "guides,", matched, "matched");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
