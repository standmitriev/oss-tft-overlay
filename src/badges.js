const layer = document.getElementById("layer");

function pinnedComp(state) {
  const pinnedId = localStorage.getItem("pinnedId");
  return (state.meta?.comps || []).find((comp) => comp.id === pinnedId) || null;
}

function ownedNames(state) {
  const owned = JSON.parse(localStorage.getItem("ownedUnits") || "[]");
  const names = new Set();
  for (const id of owned) {
    const unit = state.catalog?.units?.[id] || (state.catalog?.shopUnits || []).find((item) => item.apiName === id);
    if (unit?.name) names.add(unit.name.toLowerCase());
  }
  return names;
}

function compFit(comp, owned) {
  return (comp.units || []).filter((unit) => owned.has(unit.name.toLowerCase())).length;
}

function activeComp(state) {
  const pinned = pinnedComp(state);
  if (pinned) return pinned;
  const owned = ownedNames(state);
  if (!owned.size) return null;
  return [...(state.meta?.comps || [])].sort((a, b) => {
    const fit = compFit(b, owned) - compFit(a, owned);
    return fit || a.avgPlace - b.avgPlace;
  })[0] || null;
}

function render(state) {
  const comp = activeComp(state);
  const wanted = new Set((comp?.units || []).map((unit) => unit.name.toLowerCase()));
  const bits = [];
  for (const slot of state.live?.shop || []) {
    if (!comp || !wanted.has(String(slot.name || "").toLowerCase()) || !slot.badgeLocal) continue;
    bits.push(
      `<div class="badge buy" style="left:${slot.badgeLocal.x}px;top:${slot.badgeLocal.y}px">Buy</div>`
    );
  }
  for (const player of state.live?.lobby || []) {
    if (!player.badgeLocal || player.hp == null) continue;
    bits.push(
      `<div class="badge next" style="left:${player.badgeLocal.x}px;top:${player.badgeLocal.y}px">${player.nextPct || 0}%</div>`
    );
  }
  layer.innerHTML = bits.join("");
}

window.overlay.onState(render);
window.overlay.getState().then(render);
window.addEventListener("storage", () => {
  window.overlay.getState().then(render);
});
setInterval(() => window.overlay.getState().then(render), 800);
