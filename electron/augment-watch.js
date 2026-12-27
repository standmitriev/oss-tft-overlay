const {
  readAugments,
  augmentProbeRects,
  augmentCardsVisible,
  mergeAugmentChoices,
} = require("./live");

const PROBE_MS = 120;
// Re-read titles while the cards stay up so a reroll is picked up.
const REREAD_MS = 400;
// If only two titles read, show them once the third has had this long.
const PARTIAL_WAIT_MS = 600;
// Cards hidden to look at the board come back with the same offer.
const OFFER_TTL_MS = 60000;
// The slow scan's OCR is only trusted when the probe has not seen cards for this long.
const FALLBACK_QUIET_MS = 5000;

function choicesKey(list) {
  return (list || []).map((item) => `${item.apiName}@${item.badge.x},${item.badge.y}`).join("|");
}

// Polls a cheap pixel probe of the three card bodies. OCR runs only while the
// cards are on screen, and badges hide as soon as the probe loses the cards.
class AugmentWatch {
  constructor({ worker, getBounds, getCatalog, onChange, probeMs = PROBE_MS, now = Date.now }) {
    this.worker = worker;
    this.getBounds = getBounds;
    this.getCatalog = getCatalog;
    this.onChange = onChange;
    this.probeMs = probeMs;
    this.now = now;
    this.running = false;
    this.timer = null;
    this.visible = false;
    this.choices = [];
    this.fallbackChoices = [];
    this.seenAt = 0;
    this.shownAt = 0;
    this.readAt = 0;
    this.emittedKey = "";
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.generation = (this.generation || 0) + 1;
    this.loop(this.generation);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.visible = false;
    this.fallbackChoices = [];
    this.emit();
  }

  async loop(generation) {
    if (!this.running || generation !== this.generation) return;
    const started = this.now();
    try {
      await this.tick();
    } catch {
      // The worker restarts itself; try again next tick.
    }
    // A stop/start during the await started a newer loop; let this one end.
    if (!this.running || generation !== this.generation) return;
    this.timer = setTimeout(() => this.loop(generation), Math.max(0, this.probeMs - (this.now() - started)));
  }

  async tick() {
    const bounds = this.getBounds();
    if (!bounds) {
      this.visible = false;
      this.emit();
      return;
    }
    const stats = await this.worker.request("probe", { rects: augmentProbeRects(bounds) }, 2000);
    const now = this.now();
    const visible = augmentCardsVisible(stats, this.visible);
    if (!visible) {
      this.visible = false;
      if (this.choices.length && now - this.seenAt > OFFER_TTL_MS) this.choices = [];
      this.emit();
      return;
    }
    if (!this.visible) {
      if (now - this.seenAt > OFFER_TTL_MS) this.choices = [];
      this.visible = true;
      this.shownAt = now;
    }
    this.seenAt = now;
    this.fallbackChoices = [];
    this.emit();
    if (this.choices.length >= 3 && now - this.readAt < REREAD_MS) return;
    this.readAt = now;
    const read = await readAugments(this.worker, bounds, this.getCatalog());
    if (read.length) this.choices = mergeAugmentChoices(this.choices, read, bounds.width * 0.12);
    this.emit();
  }

  // Floor for card layouts the probe misses (unusual aspect ratios): the slow
  // scan's plain OCR read, held until the next scan finds no cards.
  fallback(read) {
    if (this.now() - this.seenAt < FALLBACK_QUIET_MS) return;
    this.fallbackChoices = (read || []).length >= 2 ? read : [];
    this.emit();
  }

  snapshot() {
    if (!this.visible && this.fallbackChoices.length) {
      return { visible: false, augments: this.fallbackChoices, offer: this.fallbackChoices };
    }
    const ready =
      this.choices.length >= 3 ||
      (this.choices.length >= 2 && this.now() - this.shownAt >= PARTIAL_WAIT_MS);
    const offerLive = this.choices.length >= 2 && this.now() - this.seenAt <= OFFER_TTL_MS;
    return {
      visible: this.visible,
      augments: this.visible && ready ? this.choices : [],
      offer: offerLive ? this.choices : [],
    };
  }

  emit() {
    const snap = this.snapshot();
    const key = `${snap.visible}|${choicesKey(snap.augments)}|${choicesKey(snap.offer)}`;
    if (key === this.emittedKey) return;
    this.emittedKey = key;
    this.onChange(snap);
  }
}

module.exports = { AugmentWatch, PROBE_MS };
