const pinMode = new URLSearchParams(location.search).get("mode") === "pin";
const hudPanel = new URLSearchParams(location.search).get("panel") || "";
const searchMode = hudPanel === "search";

const state = {
  meta: null,
  catalog: null,
  guides: [],
  tab: pinMode ? "lobby" : "comps",
  query: "",
  pinnedId: localStorage.getItem("pinnedId"),
  expandedId: null,
  selectedComponents: [],
  owned: JSON.parse(localStorage.getItem("ownedUnits") || "[]"),
  tftRunning: false,
  docked: false,
  compact: false,
  clickThrough: false,
  seeThrough: false,
  error: null,
  live: { shop: [], lobby: [], buys: [] },
};

const view = document.getElementById("view");
const pinBar = document.getElementById("pinBar");
const statusLine = document.getElementById("statusLine");
const search = document.getElementById("search");

function pct(value) {
  return `${Math.round((value || 0) * 1000) / 10}%`;
}

function searchWords(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function wordAbbreviation(word) {
  return String(word || "").replace(/[aeiou]/g, "");
}

function expandSearchQuery(haystack, query) {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      if (haystack.includes(token)) return token;
      const word = searchWords(haystack).find((item) => wordAbbreviation(item) === token);
      return word || token;
    })
    .join(" ");
}

function matches(text) {
  if (!state.query) return true;
  const haystack = String(text || "").toLowerCase();
  if (haystack.includes(state.query)) return true;
  const expanded = expandSearchQuery(haystack, state.query);
  return expanded !== state.query && haystack.includes(expanded);
}

function normUnit(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function guideFit(guide, comp) {
  const have = new Set((comp.units || []).map((unit) => normUnit(unit.name)));
  const units = guide.units || [];
  const hits = units.filter((name) => have.has(normUnit(name))).length;
  const score = hits / Math.max(units.length, 1);
  const boardNames = new Set((comp.units || []).map((unit) => normUnit(unit.name)));
  const carries = (comp.carries || []).filter((name) => boardNames.has(normUnit(name)));
  const carryOk =
    !carries.length ||
    carries.every((name) => units.some((unit) => normUnit(unit) === normUnit(name)));
  const ok =
    hits >= 5 &&
    score >= 0.75 &&
    (score >= 0.85 || (carries.length ? carryOk : hits >= 6 && score >= 0.85));
  return { hits, score, ok };
}

function rankedGuideFits(guide) {
  return (state.meta?.comps || [])
    .map((comp) => ({ comp, fit: guideFit(guide, comp) }))
    .filter((row) => row.fit.ok)
    .sort((a, b) => b.fit.score - a.fit.score || b.fit.hits - a.fit.hits);
}

let guideMatchCache = { key: "", byComp: new Map() };

function guideCacheKey() {
  const comps = state.meta?.comps || [];
  const guides = state.guides || [];
  return `${state.meta?.updatedAt || ""}|${comps.length}|${guides.length}|${comps[0]?.id || ""}|${guides[0]?.name || ""}`;
}

function guidesFor(comp) {
  if (!comp) return [];
  const key = guideCacheKey();
  if (guideMatchCache.key !== key) {
    const byComp = new Map();
    for (const guide of state.guides || []) {
      const best = rankedGuideFits(guide)[0];
      if (!best) continue;
      const list = byComp.get(best.comp.id) || [];
      list.push(guide);
      byComp.set(best.comp.id, list);
    }
    for (const [id, list] of byComp) {
      const owner = (state.meta?.comps || []).find((item) => item.id === id);
      list.sort((a, b) => guideFit(b, owner).score - guideFit(a, owner).score);
    }
    guideMatchCache = { key, byComp };
  }
  return guideMatchCache.byComp.get(comp.id) || [];
}

function aliasNames(comp) {
  return [...new Set(guidesFor(comp).map((guide) => guide.name.trim()).filter((name) => name && name !== comp.name))];
}

function compHaystack(comp) {
  return [
    comp.name,
    comp.style,
    ...aliasNames(comp),
    ...(comp.units || []).map((unit) => unit.name),
    ...activeTraits(comp).map((trait) => trait.name),
  ].join(" ");
}

function unitRange(unit) {
  return state.catalog?.units?.[unit.apiName]?.stats?.range || 1;
}

function spreadRow(names) {
  const row = Array(7).fill(null);
  const list = (names || []).filter(Boolean).slice(0, 7);
  const start = Math.max(0, Math.floor((7 - list.length) / 2));
  list.forEach((name, index) => {
    row[start + index] = name;
  });
  return row;
}

function fallbackHexes(comp) {
  const front = [];
  const second = [];
  const back = [];
  for (const unit of comp.units || []) {
    const range = unitRange(unit);
    if (range <= 1) front.push(unit.name);
    else if (range === 2) second.push(unit.name);
    else back.push(unit.name);
  }
  return [spreadRow(front), spreadRow(second), spreadRow([]), spreadRow(back)];
}

function rowsToHexes(rows) {
  return [
    spreadRow(rows.front || []),
    spreadRow(rows.second || []),
    spreadRow(rows.third || []),
    spreadRow(rows.back || []),
  ];
}

function positioningFor(comp) {
  const ranked = guidesFor(comp)
    .map((guide) => ({ guide, fit: guideFit(guide, comp) }))
    .sort((a, b) => {
      const hexBoost = (row) => (row.guide.hexes ? 0.02 : 0);
      return b.fit.score + hexBoost(b) - (a.fit.score + hexBoost(a));
    });
  const best = ranked.find((row) => row.guide.hexes || row.guide.rows);
  if (best?.guide.hexes) return { hexes: best.guide.hexes, source: `${best.guide.source}: ${best.guide.name.trim()}` };
  if (best?.guide.rows) return { hexes: rowsToHexes(best.guide.rows), source: `${best.guide.source}: ${best.guide.name.trim()}` };
  return { hexes: fallbackHexes(comp), source: "Frontline and backline by attack range" };
}

function hexBoardHtml(comp) {
  const board = positioningFor(comp);
  const byName = new Map((comp.units || []).map((unit) => [normUnit(unit.name), unit]));
  for (const unit of Object.values(state.catalog?.units || {})) {
    const key = normUnit(unit.name);
    if (!byName.has(key)) byName.set(key, unit);
  }
  return `
    <div class="card">
      <strong>Recommended positioning</strong>
      <div class="muted">${board.source}. Front row faces the enemy.</div>
      <div class="hex-board">
        ${board.hexes
          .map(
            (row, rowIndex) => `<div class="hex-row ${rowIndex % 2 ? "offset" : ""}">
              ${row
                .map((name) => {
                  const unit = name ? byName.get(normUnit(name)) : null;
                  if (!unit) return `<div class="hex"></div>`;
                  return `<div class="hex filled" title="${unit.name}">
                    ${img(unit.icon, "", unit.name)}
                    <span>${unit.name}</span>
                  </div>`;
                })
                .join("")}
            </div>`
          )
          .join("")}
      </div>
    </div>`;
}

function img(src, className, title) {
  const safe = src || "";
  return `<img class="${className}" src="${safe}" title="${title || ""}" alt="${title || ""}" onerror="this.style.opacity=0.25" />`;
}

function costClass(cost) {
  return `cost${cost || 1}`;
}

function persist() {
  if (state.pinnedId) localStorage.setItem("pinnedId", state.pinnedId);
  else localStorage.removeItem("pinnedId");
  localStorage.setItem("ownedUnits", JSON.stringify(state.owned));
}

function syncPinnedFromStorage() {
  state.pinnedId = localStorage.getItem("pinnedId");
  state.owned = JSON.parse(localStorage.getItem("ownedUnits") || "[]");
}

function pinnedComp() {
  return (state.meta?.comps || []).find((comp) => comp.id === state.pinnedId) || null;
}

function ownedSet() {
  return new Set(state.owned);
}

function unitOwned(unit) {
  const owned = ownedSet();
  return owned.has(unit.apiName) || [...owned].some((id) => {
    const info = state.catalog?.units?.[id];
    return info && info.name === unit.name;
  });
}

function compFit(comp) {
  const units = comp.units || [];
  const have = units.filter((unit) => unitOwned(unit)).length;
  return { have, total: units.length, missing: units.filter((unit) => !unitOwned(unit)) };
}

function renderStatus() {
  const meta = state.meta;
  if (!meta) {
    statusLine.textContent = state.error || "Waiting for meta comps…";
    return;
  }
  const when = meta.updatedAt
    ? new Date(meta.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "unknown";
  const game = state.tftRunning ? "live" : "idle";
  const click = state.clickThrough ? " · click-through" : "";
  statusLine.textContent = `${meta.setName || "TFT"} · ${meta.patch} · ${game}${click} · ${when}`;
}

function renderPinBar() {
  const comp = pinnedComp();
  if (!comp || hudPanel || (state.docked && !pinMode)) {
    pinBar.classList.add("hidden");
    pinBar.innerHTML = "";
    return;
  }
  const fit = compFit(comp);
  pinBar.classList.remove("hidden");
  pinBar.innerHTML = `
    <div class="row">
      <span class="tier ${comp.tier === "S+" ? "Splus" : comp.tier}">${comp.tier}</span>
      <div class="grow"><strong>${comp.name}</strong><div class="muted">${comp.style || "Flex"} · avg ${comp.avgPlace} · ${fit.have}/${fit.total} owned</div></div>
      <button id="unpinBtn">Unpin</button>
    </div>
    <div class="units" style="margin-top:6px">
      ${comp.units
        .map((unit) =>
          img(
            unit.icon,
            `unit ${costClass(unit.cost)} ${unit.carry ? "carry" : ""} ${unitOwned(unit) ? "owned" : "missing"}`,
            unit.name
          )
        )
        .join("")}
    </div>
    <div class="traits-line">${
      fit.missing.length
        ? `Need: ${fit.missing.map((unit) => unit.name).join(", ")}`
        : "All listed units marked owned."
    }</div>
    ${
      (comp.items || [])
        .map(
          (build) => `<div class="build"><strong>${build.unit}</strong>
            <div class="icons">${(build.items || []).map((item) => img(item.icon, "icon", item.name)).join("")}</div></div>`
        )
        .join("")
    }
  `;
  document.getElementById("unpinBtn").onclick = () => {
    state.pinnedId = null;
    persist();
    render();
  };
}

function recommendedComps() {
  return [...(state.meta?.comps || [])]
    .map((comp) => ({ comp, fit: compFit(comp) }))
    .sort((a, b) => b.fit.have - a.fit.have || a.comp.avgPlace - b.comp.avgPlace)
    .map((row) => row.comp);
}

function activeComp() {
  return pinnedComp() || (state.owned.length ? recommendedComps()[0] : null);
}

function plannerSlot(unit) {
  const info = state.catalog?.units?.[unit.apiName] || state.catalog?.units?.[unit.name];
  return String(unit.code || info?.code || "").toLowerCase();
}

function teamPlannerCode(comp) {
  if (!comp) return "";
  const slots = [];
  const seen = new Set();
  for (const unit of comp.units || []) {
    const code = plannerSlot(unit);
    if (!/^[0-9a-f]{3}$/.test(code) || code === "000" || seen.has(code)) continue;
    seen.add(code);
    slots.push(code);
    if (slots.length === 10) break;
  }
  if (!slots.length) return "";
  while (slots.length < 10) slots.push("000");
  const setId = state.meta?.set || state.catalog?.set || "TFTSet19";
  return `02${slots.join("")}${setId}`;
}

async function copyTeamCode(comp, button) {
  const code = teamPlannerCode(comp);
  if (!code) {
    if (button) button.textContent = "No code";
    return;
  }
  const ok = await window.overlay.copyText(code);
  if (!button) return;
  const previous = button.getAttribute("data-label") || button.textContent;
  button.setAttribute("data-label", previous);
  button.textContent = ok ? "Copied" : "Failed";
  setTimeout(() => {
    if (button.isConnected) button.textContent = button.getAttribute("data-label") || "Copy";
  }, 1200);
}

function augmentScore(augment, comp) {
  return augmentFit(augment, comp, state.catalog).score;
}

function augmentPickHtml() {
  const offered = state.live?.augmentOffer || state.live?.augments || [];
  if (offered.length < 2) return "";
  const ranked = rankOfferedAugments(offered, activeComp(), state.catalog);
  const best = ranked[0];
  const why = best.reasons.length ? ` · ${best.reasons.slice(0, 2).join(", ")}` : "";
  return `
    <div class="aug-pick">
      <span class="aug-pick-label">Take</span>
      ${best.tier ? `<span class="tier ${best.tier}">${best.tier}</span>` : ""}
      <span class="grow aug-pick-name">${best.name}<span class="muted">${why}</span></span>
    </div>
  `;
}

function recommendedAugments(comp, limit = 6) {
  const tiers = state.catalog?.augmentTiers || {};
  return Object.values(state.catalog?.augments || {})
    .filter((augment, index, list) => list.findIndex((item) => item.apiName === augment.apiName) === index)
    .map((augment) => ({ augment, score: augmentScore(augment, comp), tier: tiers[augment.apiName] || "" }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.augment.name.localeCompare(b.augment.name))
    .slice(0, limit);
}

function recommendationHtml() {
  const comp = activeComp();
  const selected = pinnedComp();
  const ownedCount = state.owned.length;
  const augs = recommendedAugments(comp, state.docked ? 3 : 6);
  if (state.docked) {
    if (!selected) {
      return `
        ${augmentPickHtml()}
        <div class="card">
          <strong>${ownedCount ? "Best comps for your units" : "Select a comp"}</strong>
          <div class="muted">Select a comp to see its board, items, and augments.</div>
        </div>
      `;
    }
    return `
      <div class="card dock-pick">
        <div class="row">
          <span class="tier ${selected.tier === "S+" ? "Splus" : selected.tier}">${selected.tier}</span>
          <div class="grow"><strong>${selected.name}</strong></div>
          <button data-expand="1">Expand</button>
          <button data-copy-comp="${selected.id}">Copy</button>
          <button id="clearPick">Change</button>
        </div>
        ${augmentPickHtml()}
        <div class="units" style="margin-top:6px">
          ${(selected.units || [])
            .map(
              (unit) =>
                `<img class="unit ${costClass(unit.cost)} ${unit.carry ? "carry" : ""} ${unitOwned(unit) ? "owned" : ""}" data-own-unit="${unit.apiName || ""}" src="${unit.icon || ""}" title="${unit.name}" alt="${unit.name}" />`
            )
            .join("")}
        </div>
        <div class="dock-label">Items</div>
        <div class="dock-item-grid">
        ${(selected.items || [])
          .map(
            (build) => `<div class="dock-items">
              <span>${build.unit}</span>
              <div class="icons">${(build.items || []).map((item) => img(item.icon, "icon", item.name)).join("")}</div>
            </div>`
          )
          .join("") || `<div class="muted">No item builds yet.</div>`}
        </div>
        <div class="dock-label">Augments</div>
        <div class="dock-augs">
        ${recommendedAugments(selected, 4)
          .map(
            (row) => `<div class="row dock-aug">
              ${row.tier ? `<span class="tier ${row.tier}">${row.tier}</span>` : ""}
              ${img(row.augment.icon, "icon", row.augment.name)}
              <div class="grow">${row.augment.name}</div>
            </div>`
          )
          .join("")}
        </div>
      </div>
    `;
  }
  return `
    <div class="card">
      <strong>${selected ? `Building ${selected.name}` : ownedCount ? "Comps for your units" : "Pick a comp"}</strong>
      <div class="muted">${
        selected
          ? "Shop buys follow this comp. Click a unit to mark what you already have."
          : "Click units you already have, then select a comp. Shop buys follow that comp."
      }</div>
    </div>
    ${
      augs.length
        ? `<div class="card">
            <strong>Augments for ${comp ? comp.name : "this meta"}</strong>
            <div class="muted">Static tier list, matched to the selected comp. Not a live pick call.</div>
            ${augs
              .map(
                (row) => `<div class="row" style="margin-top:6px">
                  ${row.tier ? `<span class="tier ${row.tier}">${row.tier}</span>` : ""}
                  ${img(row.augment.icon, "icon", row.augment.name)}
                  <div class="grow"><strong>${row.augment.name}</strong><div class="muted">${row.augment.rarity || "Augment"}</div></div>
                </div>`
              )
              .join("")}
          </div>`
        : ""
    }
  `;
}

function itemBuildHtml(build) {
  return `
    <div class="build">
      <strong>${build.unit}</strong>
      <div class="item-builds">
        ${(build.items || [])
          .map((item) => {
            const info = state.catalog?.items?.[item.apiName];
            const parts = (info?.composition || [])
              .map((id) => state.catalog?.items?.[id])
              .filter(Boolean);
            return `<div class="item-line">
              ${img(item.icon, "icon", item.name)}
              <div>
                <div>${item.name}</div>
                <div class="muted">${parts.length ? parts.map((part) => part.name).join(" + ") : "Completed item"}</div>
              </div>
            </div>`;
          })
          .join("")}
      </div>
    </div>`;
}

function activeTraits(comp) {
  return (comp.traits || []).filter((trait) => trait.active !== false);
}

function traitPillHtml(trait) {
  const title = [
    trait.breakpoints?.length ? `Breakpoints ${trait.breakpoints.join(" / ")}` : "",
    trait.emblems ? `Includes ${trait.emblems} emblem${trait.emblems > 1 ? "s" : ""} from the item builds` : "",
  ]
    .filter(Boolean)
    .join(". ");
  return `<span class="trait-pill ${trait.active === false ? "inactive" : ""}" title="${title}">${img(trait.icon, "icon", trait.name)} ${
    trait.name
  } ${trait.count}${trait.next ? `<span class="trait-next">/${trait.next}</span>` : ""}</span>`;
}

function compDetailHtml(comp) {
  if (!comp) return `<div class="empty">Select a comp to see items, traits, and augments.</div>`;
  const pinned = state.pinnedId === comp.id;
  const augs = recommendedAugments(comp, 6);
  return `
    <article class="comp pinned">
      <div class="row">
        <span class="tier ${comp.tier === "S+" ? "Splus" : comp.tier}">${comp.tier}</span>
        <div class="grow">
          <strong>${comp.name}</strong>
          ${aliasNames(comp).length ? `<div class="alias-line">${aliasNames(comp).slice(0, 4).join(" · ")}</div>` : ""}
          <div class="muted">${comp.style || "Standard"} · ${(comp.carries || []).join(" / ") || "Flex"}</div>
        </div>
        <button data-copy-comp="${comp.id}">Copy code</button>
        <button data-pin="${comp.id}">${pinned ? "Selected" : "Select"}</button>
      </div>
      <div class="stats">
        <span>Avg ${comp.avgPlace}</span>
        <span>Top 4 ${pct(comp.top4Rate)}</span>
        <span>Win ${pct(comp.winRate)}</span>
        <span>Play ${pct(comp.playRate)}</span>
      </div>
      <div class="muted team-code">${teamPlannerCode(comp) || "Team code unavailable"}</div>
    </article>
    ${hexBoardHtml(comp)}
    <div class="card">
      <strong>Board</strong>
      <div class="units" style="margin-top:8px">
        ${(comp.units || [])
          .map(
            (unit) => `<div class="board-unit">
              ${img(unit.icon, `unit ${costClass(unit.cost)} ${unit.carry ? "carry" : ""}`, unit.name)}
              <span>${unit.name}</span>
            </div>`
          )
          .join("")}
      </div>
    </div>
    <div class="card">
      <strong>Traits</strong>
      <div class="trait-row">
        ${(comp.traits || []).map(traitPillHtml).join("")}
      </div>
    </div>
    <div class="card">
      <strong>Recommended items</strong>
      <div class="muted">Best item sets from recent games.</div>
      ${(comp.items || []).map(itemBuildHtml).join("") || `<div class="muted">No stable item builds yet.</div>`}
    </div>
    <div class="card">
      <strong>Augments for ${comp.name}</strong>
      <div class="muted">Static tier list matched to this comp.</div>
      ${augs
        .map(
          (row) => `<div class="row" style="margin-top:6px">
            ${row.tier ? `<span class="tier ${row.tier}">${row.tier}</span>` : ""}
            ${img(row.augment.icon, "icon", row.augment.name)}
            <div class="grow"><strong>${row.augment.name}</strong><div class="muted">${row.augment.rarity || "Augment"}</div></div>
          </div>`
        )
        .join("")}
    </div>
  `;
}

function renderSearchComps() {
  const ranked = state.owned.length ? recommendedComps() : state.meta?.comps || [];
  const visible = ranked.filter((comp) => {
    return matches(compHaystack(comp));
  });
  const focusId = state.expandedId || state.pinnedId || visible[0]?.id;
  const focus = visible.find((comp) => comp.id === focusId) || visible[0] || null;
  const prevList = view.querySelector(".search-list");
  const prevDetail = view.querySelector(".search-detail");
  const listScroll = prevList ? prevList.scrollTop : 0;
  const sameFocus = prevDetail && prevDetail.getAttribute("data-focus") === (focus?.id || "");
  const detailScroll = sameFocus ? prevDetail.scrollTop : 0;
  view.innerHTML = `
    <div class="search-layout">
      <div class="search-list">${compsHtml(visible)}</div>
      <div class="search-detail" data-focus="${focus?.id || ""}">${compDetailHtml(focus)}</div>
    </div>
  `;
  view.querySelector(".search-list").scrollTop = listScroll;
  view.querySelector(".search-detail").scrollTop = detailScroll;
  bindCompHandlers();
}

function renderComps(list) {
  if (searchMode) {
    renderSearchComps();
    return;
  }
  const ranked = list || (state.owned.length ? recommendedComps() : null);
  const selectedDock = state.docked && !searchMode && pinnedComp();
  view.innerHTML = selectedDock ? recommendationHtml() : `${recommendationHtml()}${compsHtml(ranked)}`;
  bindCompHandlers();
  const clearPick = document.getElementById("clearPick");
  if (clearPick) {
    clearPick.onclick = () => {
      state.pinnedId = null;
      persist();
      render();
    };
  }
}

function bindCompHandlers() {
  view.querySelectorAll(".comp").forEach((node) => {
    node.onclick = (event) => {
      if (event.target.closest("button") || event.target.closest("[data-own-unit]")) return;
      const id = node.getAttribute("data-id");
      if (searchMode) {
        state.expandedId = id;
        render();
        return;
      }
      state.pinnedId = state.pinnedId === id ? null : id;
      state.expandedId = id;
      persist();
      render();
    };
  });
  view.querySelectorAll("[data-expand]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      window.overlay.openSearch();
    };
  });
  view.querySelectorAll("[data-copy-comp]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      const id = btn.getAttribute("data-copy-comp");
      const comp = (state.meta?.comps || []).find((item) => item.id === id);
      copyTeamCode(comp, btn);
    };
  });
  view.querySelectorAll("[data-pin]").forEach((btn) => {
    btn.onclick = (event) => {
      event.stopPropagation();
      const id = btn.getAttribute("data-pin");
      state.pinnedId = state.pinnedId === id ? null : id;
      persist();
      render();
    };
  });
  view.querySelectorAll("[data-own-unit]").forEach((node) => {
    node.onclick = (event) => {
      event.stopPropagation();
      const id = node.getAttribute("data-own-unit");
      state.owned = state.owned.includes(id)
        ? state.owned.filter((item) => item !== id)
        : [...state.owned, id];
      persist();
      render();
    };
  });
}

function compsHtml(list) {
  const comps = (list || state.meta?.comps || []).filter((comp) => {
    return matches(compHaystack(comp));
  });
  if (!comps.length) return `<div class="empty">No comps match that search.</div>`;
  return comps
    .map((comp) => {
      const open = state.expandedId === comp.id;
      const pinned = state.pinnedId === comp.id;
      const fit = compFit(comp);
      return `
        <article class="comp ${pinned ? "pinned" : ""}" data-id="${comp.id}">
          <div class="row">
            <span class="tier ${comp.tier === "S+" ? "Splus" : comp.tier}">${comp.tier}</span>
            <div class="grow">
              <strong>${comp.name}</strong>
              ${aliasNames(comp).length ? `<div class="alias-line">${aliasNames(comp).slice(0, 3).join(" · ")}</div>` : ""}
              <div class="muted">${comp.style || "Standard"} · ${(comp.carries && comp.carries.length ? comp.carries.join(" / ") : (comp.units[0] && comp.units[0].name) || "Flex")}</div>
              ${state.owned.length ? `<div class="fit">${fit.have}/${fit.total} units owned</div>` : ""}
            </div>
            <button data-copy-comp="${comp.id}">Copy</button>
            <button data-pin="${comp.id}">${pinned ? "Selected" : "Select"}</button>
          </div>
          <div class="units" style="margin-top:6px">
            ${comp.units
              .map(
                (unit) =>
                  `<img data-own-unit="${unit.apiName}" class="unit ${costClass(unit.cost)} ${unit.carry ? "carry" : ""} ${
                    unitOwned(unit) ? "owned" : state.owned.length ? "missing" : ""
                  }" src="${unit.icon || ""}" title="${unit.name}" alt="${unit.name}" onerror="this.style.opacity=0.25" />`
              )
              .join("")}
          </div>
          <div class="stats">
            <span>Avg ${comp.avgPlace}</span>
            <span>Top 4 ${pct(comp.top4Rate)}</span>
            <span>Win ${pct(comp.winRate)}</span>
            <span>Play ${pct(comp.playRate)}</span>
          </div>
          <div class="traits-line">${activeTraits(comp).map((trait) => `${trait.name} ${trait.count}`).join(" · ")}</div>
          ${
            open
              ? `<div class="detail">
                  ${(comp.items || [])
                    .map(
                      (build) => `<div class="build"><strong>${build.unit}</strong>
                        <div class="icons">${(build.items || [])
                          .map((item) => img(item.icon, "icon", item.name))
                          .join("")}</div></div>`
                    )
                    .join("") || `<div class="muted">No stable item builds yet.</div>`}
                </div>`
              : ""
          }
        </article>
      `;
    })
    .join("");
}

function renderPlanner() {
  const units = (state.catalog?.shopUnits || []).filter((unit) =>
    matches([unit.name, ...(unit.traits || [])].join(" "))
  );
  const ranked = [...(state.meta?.comps || [])]
    .map((comp) => ({ comp, fit: compFit(comp) }))
    .sort((a, b) => b.fit.have - a.fit.have || a.comp.avgPlace - b.comp.avgPlace)
    .map((row) => row.comp);

  view.innerHTML = `
    <div class="card">
      <div class="row">
        <div class="grow"><strong>Mark units you already have</strong><div class="muted">Planner ranks comps by overlap, then average place.</div></div>
        <button id="clearOwned">Clear</button>
      </div>
      <div class="planner-grid">
        ${units
          .map(
            (unit) => `<button data-own="${unit.apiName}" title="${unit.name}">
              ${img(unit.icon, `unit ${costClass(unit.cost)} ${unitOwned(unit) ? "owned" : ""}`, unit.name)}
            </button>`
          )
          .join("")}
      </div>
    </div>
    ${compsHtml(ranked)}
  `;

  document.getElementById("clearOwned").onclick = () => {
    state.owned = [];
    persist();
    render();
  };
  view.querySelectorAll("[data-own]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.getAttribute("data-own");
      state.owned = state.owned.includes(id)
        ? state.owned.filter((item) => item !== id)
        : [...state.owned, id];
      persist();
      render();
    };
  });
  bindCompHandlers();
}

function componentButtons() {
  const components = state.catalog?.components || [];
  return components
    .map((item) => {
      const active = state.selectedComponents.includes(item.apiName);
      return `<button class="comp-pick ${active ? "active" : ""}" data-comp="${item.apiName}" title="${item.name}">
        ${img(item.icon, "icon", item.name)}
      </button>`;
    })
    .join("");
}

function recipeResult() {
  const [a, b] = state.selectedComponents;
  if (!a || !b || !state.catalog) return null;
  return (state.catalog.recipes || []).find(
    (recipe) =>
      (recipe.a === a && recipe.b === b) || (recipe.a === b && recipe.b === a)
  );
}

function renderItems() {
  const catalog = state.catalog;
  if (!catalog) {
    view.innerHTML = `<div class="empty">Item catalog is still loading.</div>`;
    return;
  }
  const result = recipeResult();
  const resultItem = result ? catalog.items[result.apiName] : null;
  const recipes = (catalog.recipes || []).filter((recipe) => {
    const item = catalog.items[recipe.apiName];
    const a = catalog.items[recipe.a];
    const b = catalog.items[recipe.b];
    return matches([item?.name, a?.name, b?.name].join(" "));
  });

  view.innerHTML = `
    <div class="card">
      <strong>Item combiner</strong>
      <div class="muted">Pick two components.</div>
      <div class="icons" style="margin-top:8px">${componentButtons()}</div>
      <div class="build">${
        resultItem
          ? `<div class="row">${img(resultItem.icon, "icon", resultItem.name)}<div><strong>${resultItem.name}</strong><div class="muted">${resultItem.desc || ""}</div></div></div>`
          : `<div class="muted">Choose components to see the completed item.</div>`
      }</div>
    </div>
    <div class="item-grid">
      ${recipes
        .map((recipe) => {
          const item = catalog.items[recipe.apiName];
          const a = catalog.items[recipe.a];
          const b = catalog.items[recipe.b];
          return `<div class="recipe">${img(a?.icon, "icon", a?.name)}<span>+</span>${img(b?.icon, "icon", b?.name)}<span>=</span>${img(item?.icon, "icon", item?.name)}<span>${item?.name || recipe.name}</span></div>`;
        })
        .join("")}
    </div>
  `;

  view.querySelectorAll("[data-comp]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.getAttribute("data-comp");
      if (state.selectedComponents.includes(id) && state.selectedComponents.length === 1) {
        state.selectedComponents = [id, id];
      } else if (state.selectedComponents.length >= 2) {
        state.selectedComponents = [id];
      } else {
        state.selectedComponents = [...state.selectedComponents, id];
      }
      render();
    };
  });
}

function renderTraits() {
  const traits = Object.values(state.catalog?.traits || {})
    .filter((trait, index, list) => list.findIndex((item) => item.apiName === trait.apiName) === index)
    .filter((trait) => matches([trait.name, trait.desc].join(" ")));
  if (!traits.length) {
    view.innerHTML = `<div class="empty">No traits match that search.</div>`;
    return;
  }
  view.innerHTML = traits
    .map(
      (trait) => `
      <article class="trait">
        <div class="row">${img(trait.icon, "icon", trait.name)}<strong>${trait.name}</strong></div>
        <div class="muted" style="margin-top:6px">${trait.desc || ""}</div>
        <div class="traits-line">${(trait.effects || [])
          .filter((effect) => effect.desc)
          .map((effect) => `${effect.minUnits}: ${effect.desc}`)
          .join("<br>")}</div>
      </article>`
    )
    .join("");
}

function renderAugments() {
  const tiers = state.catalog?.augmentTiers || {};
  const order = { S: 0, A: 1, B: 2, C: 3, D: 4 };
  const comp = activeComp();
  const augments = Object.values(state.catalog?.augments || {})
    .filter((augment, index, list) => list.findIndex((item) => item.apiName === augment.apiName) === index)
    .filter((augment) => matches([augment.name, augment.desc, augment.rarity, tiers[augment.apiName]].join(" ")))
    .sort((a, b) => {
      if (comp) return augmentScore(b, comp) - augmentScore(a, comp) || a.name.localeCompare(b.name);
      const tierDiff = (order[tiers[a.apiName]] ?? 9) - (order[tiers[b.apiName]] ?? 9);
      return tierDiff || a.name.localeCompare(b.name);
    });
  if (!augments.length) {
    view.innerHTML = `<div class="empty">No augments match that search.</div>`;
    return;
  }
  view.innerHTML = `
    <div class="card">
      <strong>${comp ? `Augments for ${comp.name}` : "Meta augment tiers"}</strong>
      <div class="muted">Ranked by tier and fit with the selected comp. On the augment choice screen, the overlay marks which offered augment to take.</div>
    </div>
    ${augments
      .map((augment) => {
        const tier = tiers[augment.apiName];
        return `
      <article class="aug">
        <div class="row">
          ${tier ? `<span class="tier ${tier}">${tier}</span>` : ""}
          ${img(augment.icon, "icon", augment.name)}
          <div><strong>${augment.name}</strong><div class="muted">${augment.rarity || "Augment"}</div></div>
        </div>
        <div class="muted" style="margin-top:6px">${augment.desc || ""}</div>
      </article>`;
      })
      .join("")}
  `;
}

function liveShop() {
  const comp = activeComp();
  const wanted = new Set((comp?.units || []).map((unit) => unit.name.toLowerCase()));
  return (state.live?.shop || []).map((slot) => {
    const hit = wanted.has(String(slot.name || "").toLowerCase());
    return {
      ...slot,
      buy: Boolean(comp && hit),
      reason: hit && comp ? `Needed for ${comp.name}` : comp ? `Not in ${comp.name}` : "Select a comp first",
    };
  });
}

function renderLobby() {
  const lobby = state.live?.lobby || [];
  if (!state.tftRunning) {
    view.innerHTML = `<div class="empty">Lobby odds appear when TFT is running.</div>`;
    return;
  }
  if (!lobby.length) {
    view.innerHTML = `<div class="empty">Reading the player list…</div>`;
    return;
  }
  view.innerHTML = `
    <div class="card">
      <strong>Next opponent</strong>
      <div class="muted">Chance is split across players still alive. It updates as the lobby changes.</div>
    </div>
    ${lobby
      .map(
        (player) => `<article class="trait">
          <div class="row">
            <div class="grow"><strong>${player.name}</strong><div class="muted">${player.hp == null ? "HP ?" : `${player.hp} HP`}</div></div>
            <span class="odds">${player.nextPct || 0}%</span>
          </div>
        </article>`
      )
      .join("")}
  `;
}

function renderShopLive() {
  const shop = liveShop();
  if (!state.tftRunning) {
    view.innerHTML = `<div class="empty">Shop advice appears when TFT is running.</div>`;
    return;
  }
  if (!shop.length) {
    view.innerHTML = `<div class="empty">No shop units read yet. Open the shop and wait a moment.</div>`;
    return;
  }
  view.innerHTML = shop
    .map(
      (slot) => `<article class="trait ${slot.buy ? "buy" : ""}">
        <div class="row">
          ${img(slot.icon, "icon", slot.name)}
          <div class="grow"><strong>${slot.name}</strong><div class="muted">${slot.reason || ""}</div></div>
          <span class="odds">${slot.buy ? "Buy" : "Skip"}</span>
        </div>
      </article>`
    )
    .join("");
}

function renderShopHud() {
  const brand = document.getElementById("brand");
  if (brand) brand.textContent = "Shop";
  const shop = liveShop();
  if (!state.tftRunning) {
    view.innerHTML = `<div class="empty">Shop opens in game.</div>`;
    return;
  }
  if (!shop.length) {
    view.innerHTML = `<div class="empty">Reading shop…</div>`;
    return;
  }
  view.innerHTML = shop
    .map(
      (slot) => `<article class="trait ${slot.buy ? "buy" : ""}">
        <div class="row">
          ${img(slot.icon, "icon", slot.name)}
          <div class="grow"><strong>${slot.name}</strong><div class="muted">${slot.reason || ""}</div></div>
          <span class="odds">${slot.buy ? "Buy" : "Skip"}</span>
        </div>
      </article>`
    )
    .join("");
}

function renderLobbyHud() {
  const brand = document.getElementById("brand");
  if (brand) brand.textContent = "Next";
  const lobby = state.live?.lobby || [];
  if (!lobby.length) {
    view.innerHTML = `<div class="empty">Reading lobby…</div>`;
    return;
  }
  view.innerHTML = lobby
    .map(
      (player) => `<article class="trait">
        <div class="row">
          <div class="grow"><strong>${player.name}</strong><div class="muted">${player.hp == null ? "HP ?" : `${player.hp} HP`}</div></div>
          <span class="odds">${player.nextPct || 0}%</span>
        </div>
      </article>`
    )
    .join("");
}

function renderDockLive() {
  const buys = liveShop().filter((slot) => slot.buy);
  const lobby = (state.live?.lobby || []).filter((player) => player.hp !== 0).slice(0, 4);
  const next = lobby.slice().sort((a, b) => (b.nextPct || 0) - (a.nextPct || 0))[0];
  view.innerHTML = `
    <div class="card">
      <strong>Buy</strong>
      <div class="muted">${
        buys.length ? buys.map((slot) => slot.name).join(", ") : "No shop buys right now."
      }</div>
    </div>
    <div class="card">
      <strong>Next opponent</strong>
      <div class="muted">${
        next ? `${next.name} · ${next.nextPct || 0}%` : "Reading lobby…"
      }</div>
      ${lobby
        .map(
          (player) =>
            `<div class="row" style="margin-top:4px"><div class="grow">${player.name}</div><span class="odds">${player.nextPct || 0}%</span></div>`
        )
        .join("")}
    </div>
  `;
}

function renderPinLive() {
  const buys = liveShop().filter((slot) => slot.buy);
  const lobby = (state.live?.lobby || []).slice(0, 8);
  view.innerHTML = `
    <div class="card">
      <strong>Buy now</strong>
      <div class="muted">${
        buys.length ? buys.map((slot) => slot.name).join(", ") : "No recommended shop units right now."
      }</div>
    </div>
    <div class="card">
      <strong>Next opponent</strong>
      ${
        lobby.length
          ? lobby
              .map(
                (player) =>
                  `<div class="row" style="margin-top:6px"><div class="grow">${player.name}</div><span class="odds">${player.nextPct || 0}%</span></div>`
              )
              .join("")
          : `<div class="muted">Reading lobby…</div>`
      }
    </div>
  `;
}

function render() {
  renderStatus();
  renderPinBar();
  document.body.classList.toggle("compact", state.compact);
  document.body.classList.toggle("pin-mode", pinMode);
  document.body.classList.toggle("dock-mode", state.docked && !pinMode && !hudPanel && !searchMode);
  document.body.classList.toggle("dock-selected", Boolean(state.docked && !pinMode && !hudPanel && !searchMode && pinnedComp()));
  document.body.classList.toggle("hud-mode", Boolean(hudPanel) && !searchMode);
  document.body.classList.toggle("search-mode", searchMode);
  document.body.classList.toggle("see-through", Boolean(state.seeThrough));
  const glassBtn = document.getElementById("glassBtn");
  if (glassBtn) glassBtn.textContent = state.seeThrough ? "Solid" : "Fade";
  const searchBtn = document.getElementById("searchBtn");
  if (searchBtn) searchBtn.classList.toggle("hidden", !(state.docked && !pinMode && !searchMode));
  const expandBtn = document.getElementById("expandBtn");
  if (expandBtn) expandBtn.classList.toggle("hidden", !(state.docked && !pinMode && !searchMode));
  if (hudPanel === "shop") {
    renderShopHud();
    return;
  }
  if (hudPanel === "lobby") {
    renderLobbyHud();
    return;
  }
  if (searchMode) {
    const brand = document.getElementById("brand");
    if (brand) brand.textContent = "Search comps";
    state.tab = "comps";
    renderComps();
    return;
  }
  if (state.docked && !pinMode) {
    const brand = document.getElementById("brand");
    if (brand) brand.textContent = "Comps";
    state.tab = "comps";
    renderComps();
    return;
  }
  if (pinMode) {
    window.overlay.showPin();
    if (state.tab === "lobby") renderLobby();
    else if (state.tab === "shop") renderShopLive();
    else if (state.tab === "comps") renderComps();
    else renderPinLive();
    return;
  }
  if (state.compact && pinnedComp() && !state.docked) {
    view.innerHTML = "";
    return;
  }
  if (state.tab === "comps") renderComps();
  if (state.tab === "lobby") renderLobby();
  if (state.tab === "shop") renderShopLive();
  if (state.tab === "planner") renderPlanner();
  if (state.tab === "items") renderItems();
  if (state.tab === "traits") renderTraits();
  if (state.tab === "augments") renderAugments();
}

let searchDrawnKey = "";

function searchStateKey() {
  return [
    state.meta?.updatedAt || "",
    (state.meta?.comps || []).length,
    (state.guides || []).length,
    state.pinnedId || "",
    (state.owned || []).join(","),
    state.query || "",
    state.expandedId || "",
    state.seeThrough ? "1" : "0",
  ].join("|");
}

function applyRemote(next) {
  const prevSearchKey = searchStateKey();
  state.meta = next.meta;
  state.catalog = next.catalog;
  state.guides = next.guides || [];
  state.tftRunning = next.tftRunning;
  const wasDocked = state.docked;
  state.docked = Boolean(next.docked);
  if (state.docked && !wasDocked && !pinMode && !hudPanel) {
    state.tab = "comps";
  }
  state.compact = next.compact;
  state.clickThrough = next.clickThrough;
  state.seeThrough = Boolean(next.seeThrough);
  state.error = next.error || null;
  state.live = next.live || state.live;
  if (searchMode) {
    renderStatus();
    document.body.classList.toggle("see-through", Boolean(state.seeThrough));
    const glassBtn = document.getElementById("glassBtn");
    if (glassBtn) glassBtn.textContent = state.seeThrough ? "Solid" : "Fade";
    if (searchDrawnKey && searchDrawnKey === searchStateKey() && prevSearchKey === searchStateKey()) return;
  }
  render();
  if (searchMode) searchDrawnKey = searchStateKey();
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll(".tab").forEach((node) => node.classList.remove("active"));
    tab.classList.add("active");
    state.tab = tab.getAttribute("data-tab");
    render();
  };
});

search.oninput = () => {
  state.query = search.value.trim().toLowerCase();
  render();
};

document.getElementById("refreshBtn").onclick = async () => {
  statusLine.textContent = "Refreshing meta…";
  applyRemote(await window.overlay.refresh());
};
document.getElementById("compactBtn").onclick = async () => {
  state.compact = !state.compact;
  await window.overlay.setCompact(state.compact);
  render();
};
document.getElementById("hideBtn").onclick = () => {
  if (searchMode) window.overlay.closeSearch();
  else window.overlay.hide();
};
const searchBtn = document.getElementById("searchBtn");
if (searchBtn) searchBtn.onclick = () => window.overlay.openSearch();
const expandBtn = document.getElementById("expandBtn");
if (expandBtn) expandBtn.onclick = () => window.overlay.openSearch();
const glassBtn = document.getElementById("glassBtn");
if (glassBtn) {
  glassBtn.onclick = async () => {
    state.seeThrough = !state.seeThrough;
    await window.overlay.setSeeThrough(state.seeThrough);
    render();
  };
}
if (searchMode) {
  document.getElementById("hideBtn").textContent = "Close";
  search.focus();
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") window.overlay.closeSearch();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      searchDrawnKey = "";
      render();
    }
  });
}

if (pinMode) {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.classList.toggle("active", tab.getAttribute("data-tab") === "lobby");
  });
}

window.overlay.onState(applyRemote);
window.overlay.getState().then(applyRemote);
window.addEventListener("storage", () => {
  syncPinnedFromStorage();
  render();
});
if (pinMode) {
  setInterval(() => {
    const pinnedId = localStorage.getItem("pinnedId");
    const owned = localStorage.getItem("ownedUnits") || "[]";
    if (pinnedId !== state.pinnedId || owned !== JSON.stringify(state.owned)) {
      syncPinnedFromStorage();
      render();
    }
  }, 500);
}
