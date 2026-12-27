const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlay", {
  getState: () => ipcRenderer.invoke("state:get"),
  refresh: () => ipcRenderer.invoke("state:refresh"),
  setCompact: (value) => ipcRenderer.invoke("window:compact", value),
  setClickThrough: (value) => ipcRenderer.invoke("window:clickthrough", value),
  setSeeThrough: (value) => ipcRenderer.invoke("window:seethrough", value),
  hide: () => ipcRenderer.invoke("window:hide"),
  openSearch: () => ipcRenderer.invoke("search:open"),
  closeSearch: () => ipcRenderer.invoke("search:close"),
  showPin: () => ipcRenderer.invoke("pin:show"),
  copyText: (text) => ipcRenderer.invoke("clipboard:write", text),
  onState: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on("state:update", listener);
    return () => ipcRenderer.removeListener("state:update", listener);
  },
  onLive: (handler) => {
    const listener = (_event, live) => handler(live);
    ipcRenderer.on("live:update", listener);
    return () => ipcRenderer.removeListener("live:update", listener);
  },
});
