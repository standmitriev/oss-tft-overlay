const test = require("node:test");
const assert = require("node:assert/strict");

const { augmentCardsVisible, mergeAugmentChoices, augmentProbeRects } = require("../electron/live");
const { AugmentWatch } = require("../electron/augment-watch");

const cards = [[0.6], [0.7], [0.6]];
const board = [[0.01], [0], [0.02]];
const BOUNDS = { x: 0, y: 0, width: 2560, height: 1440 };

function choice(apiName, x) {
  return { apiName, name: apiName, box: { x, y: 716, w: 200, h: 30 }, badge: { x: x + 100, y: 664 } };
}

test("cards count as visible only when all three bodies are dark", () => {
  assert.equal(augmentCardsVisible(cards, false), true);
  assert.equal(augmentCardsVisible(board, true), false);
  assert.equal(augmentCardsVisible([[0.6], [0.7], [0.0]], false), false);
  assert.equal(augmentCardsVisible([[0.6], [0.7], [0.0]], true), true);
  assert.equal(augmentCardsVisible([[0.47], [0.15], [0.22]], true), false);
});

test("probe rects sit on the three card bodies", () => {
  const rects = augmentProbeRects(BOUNDS);
  assert.equal(rects.length, 12);
  const centres = [0, 4, 8].map((i) => rects[i] + rects[i + 2] / 2);
  assert.deepEqual(centres.map((x) => Math.round(x / 10)), [71, 128, 185]);
});

test("probe rects stay inside a portrait window", () => {
  const portrait = { x: 0, y: 0, width: 1440, height: 2560 };
  const rects = augmentProbeRects(portrait);
  for (let i = 0; i < rects.length; i += 4) {
    assert.ok(rects[i] >= 0 && rects[i] + rects[i + 2] <= portrait.width);
    assert.ok(rects[i + 1] >= 0 && rects[i + 1] + rects[i + 3] <= portrait.height);
  }
});

test("the slow scan shows cards the probe cannot see, and never overrides a working probe", async () => {
  const screen = { cards: false, ocr: titles };
  let clock = 100000;
  const watch = new AugmentWatch({
    worker: fakeWorker(screen),
    getBounds: () => BOUNDS,
    getCatalog: () => catalog,
    onChange: () => {},
    now: () => clock,
  });
  const read = [choice("A", 600), choice("B", 1180), choice("C", 1760)];
  watch.fallback(read);
  assert.equal(watch.snapshot().augments.length, 3);
  watch.fallback([]);
  assert.equal(watch.snapshot().augments.length, 0);

  screen.cards = true;
  await watch.tick();
  screen.cards = false;
  clock += 200;
  await watch.tick();
  watch.fallback(read);
  assert.equal(watch.snapshot().augments.length, 0);
});

test("a reroll replaces only the card in its column", () => {
  const current = [choice("a", 600), choice("b", 1180), choice("c", 1760)];
  const merged = mergeAugmentChoices(current, [choice("d", 1765)], 300);
  assert.deepEqual(merged.map((item) => item.apiName), ["a", "b", "d"]);
});

function fakeWorker(screen) {
  return {
    request: async (op) => {
      if (op === "probe") return screen.cards ? cards : board;
      if (op === "ocr") return [screen.ocr];
      throw new Error(op);
    },
  };
}

const catalog = {
  augments: {
    A: { apiName: "A", name: "Spirit Of Redemption" },
    B: { apiName: "B", name: "Heroic Grab Bag" },
    C: { apiName: "C", name: "The Golden Dragon" },
  },
};

const titles = {
  lines: [
    {
      words: [
        { text: "Spirit", x: 200, y: 110, w: 60, h: 24 },
        { text: "Of", x: 265, y: 110, w: 20, h: 24 },
        { text: "Redemption", x: 290, y: 110, w: 120, h: 24 },
        { text: "Heroic", x: 790, y: 110, w: 60, h: 24 },
        { text: "Grab", x: 855, y: 110, w: 40, h: 24 },
        { text: "Bag", x: 900, y: 110, w: 40, h: 24 },
        { text: "The", x: 1360, y: 110, w: 30, h: 24 },
        { text: "Golden", x: 1395, y: 110, w: 60, h: 24 },
        { text: "Dragon", x: 1460, y: 110, w: 60, h: 24 },
      ],
    },
  ],
};

test("badges appear on the first tick with cards and hide with them", async () => {
  const screen = { cards: false, ocr: titles };
  let clock = 1000;
  const seen = [];
  const watch = new AugmentWatch({
    worker: fakeWorker(screen),
    getBounds: () => BOUNDS,
    getCatalog: () => catalog,
    onChange: (snap) => seen.push(snap),
    now: () => clock,
  });

  await watch.tick();
  assert.equal(watch.snapshot().augments.length, 0);

  screen.cards = true;
  await watch.tick();
  assert.deepEqual(
    watch.snapshot().augments.map((item) => item.name),
    ["Spirit Of Redemption", "Heroic Grab Bag", "The Golden Dragon"]
  );

  screen.cards = false;
  clock += 120;
  await watch.tick();
  assert.equal(watch.snapshot().visible, false);
  assert.equal(watch.snapshot().augments.length, 0);
  assert.equal(watch.snapshot().offer.length, 3);

  // Returning cards show the cached offer before any new OCR.
  screen.cards = true;
  screen.ocr = {};
  clock += 3000;
  await watch.tick();
  assert.equal(watch.snapshot().augments.length, 3);
  assert.equal(seen[seen.length - 1].augments.length, 3);
});

test("stop then start during a probe leaves one probe loop", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let probes = 0;
  const worker = {
    request: async () => {
      probes++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight--;
      return board;
    },
  };
  const watch = new AugmentWatch({
    worker,
    getBounds: () => BOUNDS,
    getCatalog: () => catalog,
    onChange: () => {},
    probeMs: 5,
  });
  watch.start();
  await new Promise((resolve) => setTimeout(resolve, 5));
  watch.stop();
  watch.start();
  // The probe already sent before the restart may still finish once.
  await new Promise((resolve) => setTimeout(resolve, 30));
  maxInFlight = inFlight;
  const before = probes;
  await new Promise((resolve) => setTimeout(resolve, 150));
  watch.stop();
  assert.ok(probes - before > 3);
  assert.equal(maxInFlight, 1);
});

test("an old offer is not reused for a later augment round", async () => {
  const screen = { cards: true, ocr: titles };
  let clock = 1000;
  const watch = new AugmentWatch({
    worker: fakeWorker(screen),
    getBounds: () => BOUNDS,
    getCatalog: () => catalog,
    onChange: () => {},
    now: () => clock,
  });
  await watch.tick();
  screen.cards = false;
  await watch.tick();
  clock += 5 * 60 * 1000;
  screen.cards = true;
  screen.ocr = {};
  await watch.tick();
  assert.equal(watch.snapshot().augments.length, 0);
});
