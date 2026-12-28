// Shared by the overlay panels and the badge layer (loaded as a plain script).
const AUGMENT_TIER_SCORE = { S: 40, A: 28, B: 16, C: 6, D: 1 };

function augmentWordHit(text, term) {
  const needle = String(term || "").toLowerCase().trim();
  if (needle.length < 2) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
}

function compItemTerms(comp, catalog) {
  const items = new Set();
  const parts = new Set();
  for (const build of comp?.items || []) {
    for (const item of build.items || []) {
      if (item.name) items.add(item.name);
      const info = catalog?.items?.[item.apiName];
      for (const id of info?.composition || []) {
        const part = catalog?.items?.[id];
        if (part?.name) parts.add(part.name);
      }
    }
  }
  return { items: [...items], parts: [...parts] };
}

// Tier from MetaTFT plus how well the augment text fits the comp.
function augmentFit(augment, comp, catalog) {
  const tier = catalog?.augmentTiers?.[augment?.apiName] || "";
  const reasons = [];
  let score = AUGMENT_TIER_SCORE[tier] || 0;
  if (!augment || !comp) return { score, tier, reasons };
  const text = `${augment.name || ""} ${augment.desc || ""}`.toLowerCase();
  for (const carry of comp.carries || []) {
    if (augmentWordHit(text, carry)) {
      score += 18;
      reasons.push(carry);
    }
  }
  for (const trait of comp.traits || []) {
    if (trait.active === false) continue;
    if (augmentWordHit(text, trait.name)) {
      score += 14;
      reasons.push(trait.name);
    }
  }
  for (const unit of comp.units || []) {
    if (!reasons.includes(unit.name) && augmentWordHit(text, unit.name)) {
      score += 8;
      reasons.push(unit.name);
    }
  }
  const terms = compItemTerms(comp, catalog);
  for (const name of terms.items) {
    if (augmentWordHit(text, name)) {
      score += 10;
      reasons.push(name);
    }
  }
  for (const name of terms.parts) {
    if (augmentWordHit(text, name)) {
      score += 6;
      reasons.push(name);
    }
  }
  return { score, tier, reasons };
}

// Ranks the augments read from the choice screen, best first.
function rankOfferedAugments(offered, comp, catalog) {
  return (offered || [])
    .map((choice) => {
      const augment = catalog?.augments?.[choice.apiName] || { apiName: choice.apiName, name: choice.name };
      return { ...choice, ...augmentFit(augment, comp, catalog) };
    })
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
