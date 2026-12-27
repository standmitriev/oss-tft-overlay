const path = require("path");
const fs = require("fs");

let electronApp;
try {
  electronApp = require("electron").app;
} catch {
  electronApp = null;
}

const SEED_FILES = ["meta.json", "catalog.json", "comp-guides.json"];

function isPackaged() {
  return Boolean(electronApp?.isPackaged);
}

function bundleRoot() {
  if (isPackaged()) {
    return electronApp.getAppPath();
  }
  return path.join(__dirname, "..");
}

function bundleDataDir() {
  return path.join(bundleRoot(), "data");
}

function userDataDir() {
  if (!isPackaged()) {
    return path.join(bundleRoot(), "data");
  }
  return path.join(electronApp.getPath("userData"), "data");
}

let seeded = false;

function ensureUserDataSeeded() {
  if (!isPackaged()) {
    seeded = true;
    return userDataDir();
  }
  const dir = userDataDir();
  fs.mkdirSync(dir, { recursive: true });
  if (!seeded) {
    const bundle = bundleDataDir();
    for (const name of SEED_FILES) {
      const dest = path.join(dir, name);
      if (!fs.existsSync(dest)) {
        const src = path.join(bundle, name);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, dest);
        }
      }
    }
    seeded = true;
  }
  return dir;
}

function settingsPath() {
  ensureUserDataSeeded();
  return path.join(userDataDir(), "settings.json");
}

function ocrScriptPath() {
  if (isPackaged()) {
    return path.join(
      process.resourcesPath,
      "app.asar.unpacked",
      "scripts",
      "ocr-image.ps1"
    );
  }
  return path.join(bundleRoot(), "scripts", "ocr-image.ps1");
}

module.exports = {
  isPackaged,
  bundleRoot,
  bundleDataDir,
  userDataDir,
  ensureUserDataSeeded,
  settingsPath,
  ocrScriptPath,
};