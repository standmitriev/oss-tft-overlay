// Renders build/icon.svg (and build/icon-small.svg for the tiny sizes) into
// build/icon.ico and build/icon.png. Run with `npm run icon`.
// Pass `--preview <file.png>` to also write a contact sheet of every size.
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const BUILD = path.join(__dirname, "..", "build");
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SMALL_MAX = 24;

function previewArg() {
  const i = process.argv.indexOf("--preview");
  return i > 0 ? process.argv[i + 1] : null;
}

function rasterize(sizes, small, large) {
  return `(async () => {
    const load = (svg) => new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = "data:image/svg+xml;base64," + btoa(svg);
    });
    const small = await load(${JSON.stringify(small)});
    const large = await load(${JSON.stringify(large)});
    const out = {};
    for (const size of ${JSON.stringify(sizes)}) {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(size <= ${SMALL_MAX} ? small : large, 0, 0, size, size);
      out[size] = {
        png: canvas.toDataURL("image/png").split(",")[1],
        rgba: Array.from(ctx.getImageData(0, 0, size, size).data),
      };
    }
    return out;
  })()`;
}

function preview(pngs) {
  return `(async () => {
    const pngs = ${JSON.stringify(pngs)};
    const load = (b64) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.src = "data:image/png;base64," + b64;
    });
    const imgs = {};
    for (const size of Object.keys(pngs)) imgs[size] = await load(pngs[size]);
    const actual = [16, 24, 32, 48, 64, 128, 256];
    const zoomed = [16, 24, 32, 48];
    const zoom = 6;
    const themes = [
      { bg: "#0a0c10", fg: "#a7a093", name: "Overlay dark" },
      { bg: "#202020", fg: "#c8c8c8", name: "Windows dark taskbar" },
      { bg: "#f3f3f3", fg: "#555555", name: "Windows light taskbar" },
    ];
    const pad = 24;
    const rowH = 256 + 56;
    const zoomH = 48 * zoom + 56;
    const width = Math.max(
      pad + actual.reduce((sum, s) => sum + s + pad, 0),
      pad + zoomed.reduce((sum, s) => sum + s * zoom + pad, 0)
    );
    const height = themes.length * (rowH + zoomH);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.font = "13px 'Segoe UI', sans-serif";
    let y = 0;
    for (const theme of themes) {
      ctx.fillStyle = theme.bg;
      ctx.fillRect(0, y, width, rowH + zoomH);
      ctx.fillStyle = theme.fg;
      ctx.fillText(theme.name + " · actual size", pad, y + 22);
      let x = pad;
      for (const size of actual) {
        ctx.drawImage(imgs[size], x, y + 32 + (256 - size));
        ctx.fillStyle = theme.fg;
        ctx.fillText(size + "px", x, y + 32 + 256 + 16);
        x += size + pad;
      }
      y += rowH;
      ctx.fillStyle = theme.fg;
      ctx.fillText(theme.name + " · 16/24/32/48 px at " + zoom + "x (nearest neighbour)", pad, y + 22);
      x = pad;
      for (const size of zoomed) {
        ctx.drawImage(imgs[size], x, y + 32 + (48 - size) * zoom, size * zoom, size * zoom);
        x += size * zoom + pad;
      }
      y += zoomH;
    }
    return canvas.toDataURL("image/png").split(",")[1];
  })()`;
}

function bmpEntry(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      const dst = (row * size + x) * 4;
      pixels[dst] = rgba[src + 2];
      pixels[dst + 1] = rgba[src + 1];
      pixels[dst + 2] = rgba[src];
      pixels[dst + 3] = rgba[src + 3];
    }
  }
  const maskStride = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskStride * size);
  return Buffer.concat([header, pixels, mask]);
}

// 256 px is stored as PNG; smaller sizes as 32-bit BMP for older consumers
// such as the NSIS installer header and legacy shell code paths.
function buildIco(images) {
  const sizes = Object.keys(images).map(Number).sort((a, b) => a - b);
  const blobs = sizes.map((size) =>
    size >= 256 ? images[size].png : bmpEntry(size, images[size].rgba)
  );
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(size >= 256 ? 0 : size, at);
    head.writeUInt8(size >= 256 ? 0 : size, at + 1);
    head.writeUInt8(0, at + 2);
    head.writeUInt8(0, at + 3);
    head.writeUInt16LE(1, at + 4);
    head.writeUInt16LE(32, at + 6);
    head.writeUInt32LE(blobs[i].length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += blobs[i].length;
  });
  return Buffer.concat([head, ...blobs]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await win.loadURL("data:text/html,<html><body></body></html>");
  const small = fs.readFileSync(path.join(BUILD, "icon-small.svg"), "utf8");
  const large = fs.readFileSync(path.join(BUILD, "icon.svg"), "utf8");
  const raw = await win.webContents.executeJavaScript(rasterize(SIZES, small, large));
  const images = {};
  for (const size of SIZES) {
    images[size] = {
      png: Buffer.from(raw[size].png, "base64"),
      rgba: raw[size].rgba,
    };
  }
  fs.writeFileSync(path.join(BUILD, "icon.ico"), buildIco(images));
  fs.writeFileSync(path.join(BUILD, "icon.png"), images[256].png);
  console.log("wrote build/icon.ico (" + SIZES.join(", ") + " px) and build/icon.png");

  const out = previewArg();
  if (out) {
    const pngs = {};
    for (const size of SIZES) pngs[size] = raw[size].png;
    const sheet = await win.webContents.executeJavaScript(preview(pngs));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(sheet, "base64"));
    console.log("wrote " + out);
  }
  app.quit();
});
