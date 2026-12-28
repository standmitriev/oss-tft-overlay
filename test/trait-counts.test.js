const test = require("node:test");
const assert = require("node:assert/strict");

const { normalizeComps, withMetaTraitCounts } = require("../electron/data");
const catalog = require("../data/catalog.json");

// Comp 432017 "Choreographer Garen", as MetaTFT sends it: suffixes are breakpoint tiers.
const cluster = {
  Cluster: 432017,
  units_string:
    "DA_Nidalee19, DA_19_Ahri, DA_Alune19, DA_Garen19, DA_Leona19, DA_Yone19, DA_KSante19, DA_Malzahar19, DA_Viego19",
  traits_string:
    "DA_Bodyguard19_1, DA_Choreographer19_3, DA_Garen19_UniqueTrait_1, DA_Heartsteel19_2, DA_KDA19_1, DA_Malzahar19_UniqueTrait_1, DA_Manager19_1, DA_Mosher19_1, DA_Nidalee19_UniqueTrait_1, DA_Prodigy19_1",
  overall: { count: 5000, avg: 4.2 },
};

function normalize(clusterDetails) {
  return normalizeComps({ results: { data: { cluster_details: { 1: clusterDetails } } } }, {}, catalog, 1)[0];
}

function trait(comp, name) {
  return comp.traits.find((entry) => entry.name === name);
}

function summary(comp) {
  return Object.fromEntries(comp.traits.map((entry) => [entry.name, [entry.count, entry.active]]));
}

function cachedComp(unitApiNames, traits, items = []) {
  return { units: unitApiNames.map((apiName) => ({ apiName })), traits, items };
}

test("trait counts are units in the comp, not MetaTFT's breakpoint tier", () => {
  const comp = normalize(cluster);
  assert.deepEqual(summary(comp), {
    Choreographer: [4, true],
    Heartsteel: [3, true],
    Bodyguard: [2, true],
    "K/DA": [2, true],
    Manager: [2, true],
    Prodigy: [2, true],
    Slayer: [2, true],
    Composer: [1, true],
    Mariachi: [1, true],
    Synthwave: [1, true],
    Pentakill: [1, false],
  });
  const heartsteel = trait(comp, "Heartsteel");
  assert.deepEqual(heartsteel.breakpoints, [1, 3, 5, 7]);
  assert.equal(heartsteel.breakpoint, 3);
  assert.equal(heartsteel.tier, 2);
  assert.equal(heartsteel.next, 5);
  assert.equal(trait(comp, "Pentakill").next, 3);
});

test("cached meta with tier counts is corrected on load, and reloading is stable", () => {
  const meta = {
    comps: [
      cachedComp(
        ["DA_Alune19", "DA_Yone19", "DA_KSante19", "DA_Seraphine19"],
        [
          { apiName: "DA_Heartsteel19", name: "Heartsteel", count: 2 },
          { apiName: "DA_Seraphine19_SuperstarTrait", name: "Superstar", count: 1 },
        ]
      ),
    ],
  };
  const fixed = withMetaTraitCounts(meta, catalog);
  assert.deepEqual(trait(fixed.comps[0], "Heartsteel").count, 3);
  assert.deepEqual(trait(fixed.comps[0], "Superstar").count, 1);
  assert.deepEqual(withMetaTraitCounts(fixed, catalog), fixed);
});

test("a duplicate copy of a champion counts once", () => {
  const meta = { comps: [cachedComp(["DA_Yone19", "DA_Yone19", "DA_KSante19"], [])] };
  assert.equal(trait(withMetaTraitCounts(meta, catalog).comps[0], "Heartsteel").count, 2);
});

test("emblems in item builds add the trait only to champions without it", () => {
  const items = [
    { unit: "Garen", unitApiName: "DA_Garen19", items: [{ apiName: "DA_Heartsteel19_Emblem" }] },
    { unit: "K'Sante", unitApiName: "DA_KSante19", items: [{ apiName: "DA_Heartsteel19_Emblem" }] },
    { unit: "Malzahar", items: ["Prodigy Emblem"] },
  ];
  const meta = { comps: [cachedComp(["DA_Alune19", "DA_KSante19", "DA_Garen19", "DA_Malzahar19"], [], items)] };
  const comp = withMetaTraitCounts(meta, catalog).comps[0];
  assert.equal(trait(comp, "Heartsteel").count, 3);
  assert.equal(trait(comp, "Heartsteel").emblems, 1);
  assert.equal(trait(comp, "Prodigy").count, 2);
  assert.equal(trait(comp, "Prodigy").emblems, 0);
});

test("traits whose breakpoints are not unit counts keep MetaTFT's active state", () => {
  const kda = normalize({ ...cluster, units_string: "DA_19_Ahri, DA_Leona19", traits_string: "DA_KDA19_1" });
  assert.deepEqual([trait(kda, "K/DA").count, trait(kda, "K/DA").active, trait(kda, "K/DA").tier], [2, true, 1]);

  const beachPop = normalize({
    ...cluster,
    units_string: "DA_Ashe19, DA_Graves19, DA_Zac19",
    traits_string: "DA_OceanSong19_3",
  });
  assert.deepEqual([trait(beachPop, "Beach Pop").count, trait(beachPop, "Beach Pop").active], [3, true]);

  const unlisted = normalize({ ...cluster, units_string: "DA_19_Ahri", traits_string: "" });
  assert.equal(trait(unlisted, "K/DA").active, false);
});
