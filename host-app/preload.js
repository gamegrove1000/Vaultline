const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vaultHost', {
  getState: () => ipcRenderer.invoke('get-host-state'),
  login: (email) => ipcRenderer.invoke('login-host', { email }),
  pair: (code) => ipcRenderer.invoke('pair-host', { code }),
  logout: () => ipcRenderer.invoke('logout-host'),
  chooseFolder: () => ipcRenderer.invoke('choose-storage-folder'),
  syncNow: (pendingItems) => ipcRenderer.invoke('run-host-sync', pendingItems),
  importFromFolder: () => ipcRenderer.invoke('import-from-folder'),
  onImportProgress: (cb) => ipcRenderer.on('import-progress', (_e, data) => cb(data)),
});
