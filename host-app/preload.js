const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vaultHost', {
  getState: () => ipcRenderer.invoke('get-host-state'),
  login: (email, password) => ipcRenderer.invoke('login-host', { email, password }),
  pair: (code) => ipcRenderer.invoke('pair-host', { code }),
  logout: () => ipcRenderer.invoke('logout-host'),
  chooseFolder: () => ipcRenderer.invoke('choose-storage-folder'),
  openFolder: () => ipcRenderer.invoke('open-storage-folder'),
  syncNow: (pendingItems) => ipcRenderer.invoke('run-host-sync', pendingItems),
  triggerSyncNow: (payload) => ipcRenderer.invoke('trigger-sync-now', payload),
  pauseTransfer: () => ipcRenderer.invoke('pause-transfer'),
  resumeTransfer: () => ipcRenderer.invoke('resume-transfer'),
  cancelTransfer: () => ipcRenderer.invoke('cancel-transfer'),
  retryTransferItem: (itemId) => ipcRenderer.invoke('retry-transfer-item', itemId),
  getTransferStatus: () => ipcRenderer.invoke('get-transfer-status'),
  updateSettings: (partial) => ipcRenderer.invoke('update-host-settings', partial),
  reportNetworkState: (state) => ipcRenderer.invoke('report-network-state', state),
  onTransferStatus: (cb) => ipcRenderer.on('transfer-status', (_e, data) => cb(data)),
  importFromFolder: () => ipcRenderer.invoke('import-from-folder'),
  onImportProgress: (cb) => ipcRenderer.on('import-progress', (_e, data) => cb(data)),
  generateFamilyCode: (payload) => ipcRenderer.invoke('generate-family-code', payload),
});
