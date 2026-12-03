const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('voicedrop', {
  platform: process.platform,
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return file?.path || '';
    }
  },
  getInitialState: () => ipcRenderer.invoke('app:getInitialState'),
  saveSettings: (payload) => ipcRenderer.invoke('settings:save', payload),
  testApiKey: (payload) => ipcRenderer.invoke('settings:testKey', payload),
  fetchLlmModels: (region, forceRefresh) =>
    ipcRenderer.invoke('settings:fetchLlmModels', { region, forceRefresh }),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('window:setAlwaysOnTop', flag),
  savePerson: (person) => ipcRenderer.invoke('people:save', person),
  deletePerson: (id) => ipcRenderer.invoke('people:delete', id),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  transcribeBatch: (payload) => ipcRenderer.invoke('files:transcribeBatch', payload),
  saveTxt: (payload) => ipcRenderer.invoke('files:saveTxt', payload),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  regenerateBrief: (id) => ipcRenderer.invoke('history:regenerateBrief', id),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  readClipboard: () => ipcRenderer.invoke('clipboard:read'),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:showInFolder', filePath),
  pickWatchFolder: () => ipcRenderer.invoke('watch:pickFolder'),
  openWatchFolder: () => ipcRenderer.invoke('watch:openFolder'),
  toggleWatchFolder: (enabled) => ipcRenderer.invoke('watch:toggle', enabled),

  onExternalFiles: (callback) => {
    const handler = (_event, files) => callback(files);
    ipcRenderer.on('files:external', handler);
    return () => ipcRenderer.removeListener('files:external', handler);
  },
  onTranscribeProgress: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('transcribe:progress', handler);
    return () => ipcRenderer.removeListener('transcribe:progress', handler);
  },
});
