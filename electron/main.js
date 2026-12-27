const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  screen,
  clipboard,
} = require("electron");
const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
const {
  META_PATH,
  refreshAll,
  loadCached,
  isStale,
  readLivePatch,
} = require("./data");
const { scanLive } = require("./live");
const { ensureUserDataSeeded, settingsPath, screenWorkerPath } = require("./paths");
const { ScreenWorker } = require("./screen-worker");
const { AugmentWatch } = require("./augment-watch");

let win;
let pinWin;
let shopWin;
let lobbyWin;
let badgeWin;
let searchWin;
let tray;
let clickThrough = false;
let compact = false;
let seeThrough = false;
let overlaysHidden = false;
let shopDismissed = false;
let lobbyDismissed = false;
let lastTft = { running: false, bounds: null, physical: null };
let lastPlaceKey = "";

const POCKETS = {
  comps: { x: 0.028, y: 0.006, w: 0.155, h: 0.214 },
  shop: { x: 0.004, y: 0.806, w: 0.109, h: 0.181 },
  lobby: { x: 0.8125, y: 0.82, w: 0.155, h: 0.167 },
};
let liveScan = { shop: [], lobby: [], buys: [], scannedAt: null, error: null };
let augmentLive = { visible: false, augments: [], offer: [] };
let liveBusy = false;
let liveTimer;
// Augment probes get their own worker so a slow shop/lobby OCR never delays them.
let scanWorker;
let augmentWorker;
let augmentWatch;
let refreshTimer;
let watchTimer;
let patchTimer;
let startWithWindows = false;

const ICON_PATH = path.join(
  __dirname,
  "..",
  "build",
  process.platform === "win32" ? "icon.ico" : "icon.png"
);
const LOGIN_ITEM_NAME = "TFT Overlay";
const AUTOSTART_ARG = "--autostart";
const launchedAtLogin = process.argv.includes(AUTOSTART_ARG);

function appIcon() {
  return nativeImage.createFromPath(ICON_PATH);
}

// In dev (`electron .`) process.execPath is the bare electron.exe, which would
// open the Electron default app at login, so only the packaged app registers.
function autostartAvailable() {
  return app.isPackaged && process.platform === "win32";
}

function ownLaunchItems() {
  return (app.getLoginItemSettings().launchItems || []).filter(
    (item) => item.scope === "user"
  );
}

function syncLoginItem({ force = false } = {}) {
  if (!autostartAvailable()) return;
  const items = ownLaunchItems();
  // v1.0.0 registered this exe under Electron's default AppUserModelId name.
  for (const item of items) {
    if (item.name !== LOGIN_ITEM_NAME) {
      app.setLoginItemSettings({ openAtLogin: false, name: item.name });
    }
  }
  const current = items.find((item) => item.name === LOGIN_ITEM_NAME);
  if (startWithWindows && current && !current.enabled && !force) {
    // Disabled in Task Manager or Windows Settings: treat that as the toggle turned off.
    startWithWindows = false;
    saveSettings();
  }
  if (!startWithWindows) {
    if (current) app.setLoginItemSettings({ openAtLogin: false, name: LOGIN_ITEM_NAME });
    return;
  }
  const upToDate =
    current &&
    current.enabled &&
    (current.args || []).length === 1 &&
    current.args[0] === AUTOSTART_ARG;
  if (upToDate) return;
  app.setLoginItemSettings({
    openAtLogin: true,
    name: LOGIN_ITEM_NAME,
    path: process.execPath,
    args: [AUTOSTART_ARG],
  });
}

function setStartWithWindows(value) {
  startWithWindows = Boolean(value) && autostartAvailable();
  saveSettings();
  syncLoginItem({ force: true });
  if (tray) tray.setContextMenu(trayMenu());
}

async function queryTftWindow() {
  try {
    return await scanWorker.request("window", {}, 4000);
  } catch {
    return queryTftWindowSpawn();
  }
}

function queryTftWindowSpawn() {
  return new Promise((resolve) => {
    const script = `
$p = Get-Process -Name 'TFTClient-Win64-Shipping' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p) { Write-Output '{"running":false}'; exit 0 }
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OverlayWin {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
$hwnd = $p.MainWindowHandle
if ($hwnd -eq 0) { Write-Output '{"running":true}'; exit 0 }
$r = New-Object OverlayWin+RECT
[OverlayWin]::GetWindowRect($hwnd, [ref]$r) | Out-Null
Write-Output ('{"running":true,"bounds":{"x":' + $r.Left + ',"y":' + $r.Top + ',"width":' + ($r.Right-$r.Left) + ',"height":' + ($r.Bottom-$r.Top) + '}}')
`;
    execFile(
      "powershell.exe",
      ["-NoProfile", "-Command", script],
      { windowsHide: true, timeout: 4000 },
      (err, stdout) => {
        if (err) return resolve({ running: false, bounds: null });
        try {
          resolve(JSON.parse(String(stdout).trim() || '{"running":false}'));
        } catch {
          resolve({ running: false, bounds: null });
        }
      }
    );
  });
}

function localBadge(point) {
  if (!point || !badgeWin || badgeWin.isDestroyed() || !lastTft.physical) return null;
  const dip = screen.screenToDipPoint({
    x: lastTft.physical.x + (point.x - lastTft.physical.x),
    y: lastTft.physical.y + (point.y - lastTft.physical.y),
  });
  const bounds = badgeWin.getBounds();
  return {
    x: Math.round(dip.x - bounds.x),
    y: Math.round(dip.y - bounds.y),
  };
}

function liveWithBadges() {
  return {
    ...liveScan,
    shop: (liveScan.shop || []).map((slot) => ({
      ...slot,
      badgeLocal: localBadge(slot.badge),
    })),
    lobby: (liveScan.lobby || []).map((player) => ({
      ...player,
      badgeLocal: localBadge(player.badge),
    })),
    augments: augmentLive.augments.map((choice) => ({
      ...choice,
      badgeLocal: localBadge(choice.badge),
    })),
    augmentOffer: augmentLive.offer,
  };
}

function pushAugments(next) {
  const offerChanged =
    next.offer.map((item) => item.apiName).join() !== augmentLive.offer.map((item) => item.apiName).join();
  augmentLive = next;
  if (badgeWin && !badgeWin.isDestroyed()) {
    badgeWin.webContents.send("live:update", liveWithBadges());
  }
  if (offerChanged) sendState({}, { search: false });
}

function augmentBounds() {
  if (!lastTft.running || !lastTft.physical || overlaysHidden) return null;
  return lastTft.physical.width >= 800 ? lastTft.physical : null;
}

function currentState(extra = {}) {
  const cached = loadCached();
  return {
    meta: cached.meta,
    catalog: cached.catalog,
    guides: cached.guides || [],
    tftRunning: lastTft.running,
    docked: Boolean(lastTft.running && lastTft.physical),
    clickThrough,
    compact,
    seeThrough,
    live: liveWithBadges(),
    ...extra,
  };
}

function sendState(extra = {}, options = {}) {
  const state = currentState(extra);
  if (win && !win.isDestroyed()) {
    win.webContents.send("state:update", state);
  }
  if (pinWin && !pinWin.isDestroyed()) {
    pinWin.webContents.send("state:update", state);
  }
  if (badgeWin && !badgeWin.isDestroyed()) {
    badgeWin.webContents.send("state:update", state);
  }
  if (options.search !== false && searchWin && !searchWin.isDestroyed()) {
    searchWin.webContents.send("state:update", state);
  }
}

function focusTftWindow() {
  const script = `
$p = Get-Process -Name 'TFTClient-Win64-Shipping' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p -or $p.MainWindowHandle -eq 0) { exit 0 }
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class FocusTft {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
[void][FocusTft]::SetForegroundWindow($p.MainWindowHandle)
`;
  execFile("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true, timeout: 2000 }, () => {});
}

function closeSearchWindow() {
  if (searchWin && !searchWin.isDestroyed() && searchWin.isVisible()) searchWin.hide();
  focusTftWindow();
}

function idleDisplay() {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  return displays.find((display) => display.id !== primary.id) || primary;
}

function toDipBounds(bounds) {
  if (!bounds) return null;
  const topLeft = screen.screenToDipPoint({ x: bounds.x, y: bounds.y });
  const bottomRight = screen.screenToDipPoint({
    x: bounds.x + bounds.width,
    y: bounds.y + bounds.height,
  });
  return {
    x: Math.round(topLeft.x),
    y: Math.round(topLeft.y),
    width: Math.round(bottomRight.x - topLeft.x),
    height: Math.round(bottomRight.y - topLeft.y),
  };
}

function displayForTftBounds(bounds) {
  if (!bounds) return idleDisplay();
  const displays = screen.getAllDisplays();
  return (
    displays.find((display) => {
      const area = display.bounds;
      return (
        bounds.x >= area.x &&
        bounds.x < area.x + area.width &&
        bounds.y >= area.y &&
        bounds.y < area.y + area.height
      );
    }) || idleDisplay()
  );
}

function pocketBounds(name) {
  const bounds = lastTft.physical;
  const pocket = POCKETS[name];
  if (!bounds || !pocket || bounds.width < 800 || bounds.height < 600) return null;
  return toDipBounds({
    x: bounds.x + Math.round(bounds.width * pocket.x),
    y: bounds.y + Math.round(bounds.height * pocket.y),
    width: Math.round(bounds.width * pocket.w),
    height: Math.round(bounds.height * pocket.h),
  });
}

function targetBounds() {
  if (lastTft.running && lastTft.physical) {
    const pocket = pocketBounds("comps");
    if (pocket) return pocket;
  }
  const display = idleDisplay().workArea;
  const width = compact ? 360 : 430;
  const height = compact ? 520 : Math.min(860, display.height - 24);
  return {
    x: display.x + display.width - width - 12,
    y: display.y + 12,
    width,
    height,
  };
}

function placeWindow() {
  if (!win || win.isDestroyed()) return;
  const next = targetBounds();
  const docked = Boolean(lastTft.running && lastTft.physical);
  win.setResizable(!docked);
  const cur = win.getBounds();
  if (
    cur.x === next.x &&
    cur.y === next.y &&
    cur.width === next.width &&
    cur.height === next.height
  ) {
    return;
  }
  lastPlaceKey = `${next.x},${next.y},${next.width},${next.height}`;
  win.setBounds(next);
}

function placePinWindow() {
  if (!pinWin || pinWin.isDestroyed() || !lastTft.bounds) return;
  const width = 300;
  const height = Math.min(560, Math.round(lastTft.bounds.height * 0.52));
  const x = lastTft.bounds.x + 12;
  const y = lastTft.bounds.y + Math.round(lastTft.bounds.height * 0.28);
  pinWin.setBounds({ x, y, width, height });
}

function syncPinWindow() {
  if (!pinWin || pinWin.isDestroyed()) return;
  if (pinWin.isVisible()) pinWin.hide();
}

function placeHud(hud, name) {
  if (!hud || hud.isDestroyed()) return;
  const dismissed = name === "shop" ? shopDismissed : lobbyDismissed;
  const show = Boolean(lastTft.running && lastTft.physical && !overlaysHidden && !dismissed);
  if (!show) {
    if (hud.isVisible()) hud.hide();
    return;
  }
  const bounds = pocketBounds(name);
  if (!bounds) return;
  const cur = hud.getBounds();
  if (
    cur.x !== bounds.x ||
    cur.y !== bounds.y ||
    cur.width !== bounds.width ||
    cur.height !== bounds.height
  ) {
    hud.setBounds(bounds);
  }
  if (!hud.isVisible()) hud.showInactive();
}

function syncBadgeWindow() {
  if (!badgeWin || badgeWin.isDestroyed()) return;
  const show = Boolean(lastTft.running && lastTft.physical && !overlaysHidden);
  if (!show) {
    if (badgeWin.isVisible()) badgeWin.hide();
    return;
  }
  const bounds = toDipBounds(lastTft.physical);
  if (bounds) badgeWin.setBounds(bounds);
  badgeWin.setIgnoreMouseEvents(true, { forward: true });
  if (!badgeWin.isVisible()) badgeWin.showInactive();
}

function syncHudWindows() {
  if (shopWin && !shopWin.isDestroyed() && shopWin.isVisible()) shopWin.hide();
  if (lobbyWin && !lobbyWin.isDestroyed() && lobbyWin.isVisible()) lobbyWin.hide();
  syncBadgeWindow();
  if (searchWin && !searchWin.isDestroyed() && searchWin.isVisible()) searchWin.moveTop();
  if (!win || win.isDestroyed()) return;
  if (overlaysHidden) {
    if (win.isVisible()) win.hide();
    if (searchWin && searchWin.isVisible()) searchWin.hide();
    return;
  }
  if (lastTft.running && !win.isVisible()) win.showInactive();
}

async function tickTft() {
  const next = await queryTftWindow();
  lastTft = {
    running: Boolean(next.running),
    bounds: toDipBounds(next.bounds),
    physical: next.bounds || null,
  };
  if (!lastTft.running) {
    liveScan = { shop: [], lobby: [], buys: [], scannedAt: null, error: null };
  }
  if (lastTft.running && lastTft.physical) augmentWatch.start();
  else augmentWatch.stop();
  syncPinWindow();
  placeWindow();
  syncHudWindows();
  sendState({}, { search: false });
}

async function tickLive() {
  if (liveBusy || !lastTft.running || !lastTft.physical) return;
  liveBusy = true;
  try {
    const cached = loadCached();
    liveScan = await scanLive(scanWorker, lastTft.physical, cached.catalog, cached.meta, null);
    augmentWatch.fallback(liveScan.augments);
    sendState({}, { search: false });
  } finally {
    liveBusy = false;
  }
}

async function doRefresh(reason) {
  try {
    await refreshAll(reason);
    sendState({ error: null });
  } catch (err) {
    sendState({ error: String(err.message || err) });
  }
}

function watchMetaFile() {
  let last = 0;
  watchTimer = setInterval(() => {
    try {
      const stat = fs.statSync(META_PATH);
      if (stat.mtimeMs !== last) {
        last = stat.mtimeMs;
        sendState();
      }
    } catch {
      // cache not written yet
    }
  }, 2000);
}

function createWindow() {
  const display = idleDisplay().workArea;
  const width = 430;
  const height = Math.min(860, display.height - 24);
  win = new BrowserWindow({
    x: display.x + display.width - width - 12,
    y: display.y + 12,
    width,
    height,
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: false,
    resizable: true,
    hasShadow: false,
    show: false,
    backgroundColor: "#00000000",
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, "..", "src", "index.html"));
  win.on("closed", () => {
    win = null;
  });
  win.once("ready-to-show", () => {
    placeWindow();
    // At login, stay in the tray until TFT starts; tickTft shows the overlay then.
    if (!launchedAtLogin) win.showInactive();
  });
  placeWindow();
}

function placeSearchWindow() {
  if (!searchWin || searchWin.isDestroyed()) return;
  const tft = lastTft.bounds;
  const display = (tft && displayForTftBounds(tft)) || screen.getPrimaryDisplay();
  const area = display.workArea;
  const width = Math.min(1120, area.width - 48);
  const height = Math.min(900, area.height - 48);
  searchWin.setBounds({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  });
}

function createSearchWindow() {
  searchWin = new BrowserWindow({
    width: 720,
    height: 860,
    icon: ICON_PATH,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    hasShadow: false,
    show: false,
    focusable: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  searchWin.setAlwaysOnTop(true, "screen-saver");
  searchWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  searchWin.loadFile(path.join(__dirname, "..", "src", "index.html"), {
    query: { panel: "search" },
  });
  searchWin.on("closed", () => {
    searchWin = null;
  });
}

function createBadgeWindow() {
  badgeWin = new BrowserWindow({
    width: 800,
    height: 600,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    focusable: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  badgeWin.setAlwaysOnTop(true, "screen-saver");
  badgeWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  badgeWin.setIgnoreMouseEvents(true, { forward: true });
  badgeWin.loadFile(path.join(__dirname, "..", "src", "badges.html"));
  badgeWin.webContents.on("did-finish-load", () => {
    badgeWin.setTitle("TFT Badges");
  });
  badgeWin.on("closed", () => {
    badgeWin = null;
  });
}

function createHudWindow(panel, title) {
  const hud = new BrowserWindow({
    width: 240,
    height: 220,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    focusable: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  hud.setAlwaysOnTop(true, "screen-saver");
  hud.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  hud.loadFile(path.join(__dirname, "..", "src", "index.html"), {
    query: { panel },
  });
  hud.webContents.on("did-finish-load", () => {
    hud.setTitle(title);
  });
  return hud;
}

function createPinWindow() {
  pinWin = new BrowserWindow({
    width: 228,
    height: 520,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    hasShadow: false,
    show: false,
    focusable: true,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  pinWin.setAlwaysOnTop(true, "screen-saver");
  pinWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  pinWin.loadFile(path.join(__dirname, "..", "src", "index.html"), {
    query: { mode: "pin" },
  });
  pinWin.webContents.on("did-finish-load", () => {
    pinWin.setTitle("TFT Pin");
  });
  pinWin.on("closed", () => {
    pinWin = null;
  });
}

function trayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "Show overlay",
      click: showOverlays,
    },
    { label: "Refresh meta", click: () => doRefresh("tray") },
    {
      label: "Click-through",
      type: "checkbox",
      checked: clickThrough,
      click: (item) => setClickThrough(item.checked),
    },
    {
      label: "See-through",
      type: "checkbox",
      checked: seeThrough,
      click: (item) => setSeeThrough(item.checked),
    },
    {
      label: autostartAvailable() ? "Start with Windows" : "Start with Windows (installed app only)",
      type: "checkbox",
      checked: startWithWindows,
      enabled: autostartAvailable(),
      click: (item) => setStartWithWindows(item.checked),
    },
    { type: "separator" },
    { label: "Quit", click: () => app.quit() },
  ]);
}

function showOverlays() {
  overlaysHidden = false;
  shopDismissed = false;
  lobbyDismissed = false;
  if (win) win.showInactive();
  placeWindow();
  syncHudWindows();
}

function hideOverlays() {
  overlaysHidden = true;
  if (win) win.hide();
  if (badgeWin) badgeWin.hide();
  if (searchWin) searchWin.hide();
}

function toggleOverlays() {
  if (overlaysHidden || !win || !win.isVisible()) showOverlays();
  else hideOverlays();
}

function createTray() {
  tray = new Tray(appIcon());
  tray.setToolTip("TFT Overlay");
  tray.setContextMenu(trayMenu());
  tray.on("click", toggleOverlays);
}

function setClickThrough(value) {
  clickThrough = Boolean(value);
  if (win) win.setIgnoreMouseEvents(clickThrough, { forward: true });
  if (pinWin) pinWin.setIgnoreMouseEvents(clickThrough, { forward: true });
  if (shopWin) shopWin.setIgnoreMouseEvents(clickThrough, { forward: true });
  if (lobbyWin) lobbyWin.setIgnoreMouseEvents(clickThrough, { forward: true });
  sendState();
}

function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(fs.readFileSync(settingsPath(), "utf8")) || {};
  } catch {
    raw = {};
  }
  seeThrough = Boolean(raw.seeThrough);
  if (typeof raw.startWithWindows === "boolean") {
    startWithWindows = raw.startWithWindows && autostartAvailable();
  } else {
    // v1.0.0 registered a login item without saving it; keep that choice once.
    startWithWindows =
      autostartAvailable() && ownLaunchItems().some((item) => item.enabled);
    if (startWithWindows) saveSettings();
  }
}

function saveSettings() {
  fs.writeFileSync(settingsPath(), JSON.stringify({ seeThrough, startWithWindows }, null, 2));
}

function setSeeThrough(value) {
  seeThrough = Boolean(value);
  saveSettings();
  if (tray) tray.setContextMenu(trayMenu());
  sendState();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showOverlays);
}

app.whenReady().then(async () => {
  if (!app.hasSingleInstanceLock()) return;
  ensureUserDataSeeded();
  loadSettings();
  syncLoginItem();
  scanWorker = new ScreenWorker(screenWorkerPath(), { name: "scan" });
  augmentWorker = new ScreenWorker(screenWorkerPath(), { name: "augment" });
  scanWorker.start();
  augmentWorker.start();
  augmentWatch = new AugmentWatch({
    worker: augmentWorker,
    getBounds: augmentBounds,
    getCatalog: () => loadCached().catalog,
    onChange: pushAugments,
  });
  createWindow();
  createPinWindow();
  createBadgeWindow();
  createSearchWindow();
  createTray();

  ipcMain.handle("state:get", () => currentState());
  ipcMain.handle("state:refresh", async () => {
    await doRefresh("ui");
    return currentState();
  });
  ipcMain.handle("window:compact", (_event, value) => {
    compact = Boolean(value);
    placeWindow();
    sendState();
    return compact;
  });
  ipcMain.handle("window:clickthrough", (_event, value) => {
    setClickThrough(value);
    return clickThrough;
  });
  ipcMain.handle("window:seethrough", (_event, value) => {
    setSeeThrough(value);
    return seeThrough;
  });
  ipcMain.handle("window:hide", (event) => {
    if (pinWin && event.sender === pinWin.webContents) {
      pinWin.hide();
      return;
    }
    if (searchWin && event.sender === searchWin.webContents) {
      closeSearchWindow();
      return;
    }
    hideOverlays();
  });
  ipcMain.handle("search:open", () => {
    if (!searchWin || searchWin.isDestroyed()) return;
    placeSearchWindow();
    sendState();
    searchWin.show();
    searchWin.focus();
    searchWin.moveTop();
  });
  ipcMain.handle("search:close", () => {
    closeSearchWindow();
  });
  ipcMain.handle("pin:show", () => {
    if (pinWin && pinWin.isVisible()) pinWin.hide();
  });
  ipcMain.handle("clipboard:write", (_event, text) => {
    const value = String(text || "");
    if (!value) return false;
    clipboard.writeText(value);
    return clipboard.readText() === value;
  });

  globalShortcut.register("CommandOrControl+Shift+T", () => {
    if (pinWin && pinWin.isVisible()) pinWin.hide();
    toggleOverlays();
  });
  globalShortcut.register("CommandOrControl+Shift+Y", () => {
    setClickThrough(!clickThrough);
  });
  globalShortcut.register("CommandOrControl+Shift+P", () => {
    compact = !compact;
    placeWindow();
    sendState();
  });

  const cached = loadCached();
  if (!cached.meta || !cached.catalog || isStale(cached.meta)) {
    doRefresh("startup");
  }
  refreshTimer = setInterval(() => doRefresh("interval"), 30 * 60 * 1000);
  patchTimer = setInterval(async () => {
    try {
      const livePatch = await readLivePatch();
      const cached = loadCached();
      if (livePatch && cached.meta?.patch && livePatch !== cached.meta.patch) {
        await doRefresh("new-patch");
      }
    } catch {
      // keep the last good cache if the patch check fails
    }
  }, 10 * 60 * 1000);
  setInterval(tickTft, 2500);
  liveTimer = setInterval(tickLive, 2500);
  watchMetaFile();
  tickTft();
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  clearInterval(refreshTimer);
  clearInterval(watchTimer);
  clearInterval(patchTimer);
  clearInterval(liveTimer);
  if (augmentWatch) augmentWatch.stop();
  if (scanWorker) scanWorker.stop();
  if (augmentWorker) augmentWorker.stop();
});

app.on("window-all-closed", () => {
  app.quit();
});
