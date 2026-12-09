'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopUpdates', {
  getVersion: () => ipcRenderer.invoke('app:version'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  checkApp: () => ipcRenderer.invoke('app:check'),
  downloadApp: (result) => ipcRenderer.invoke('dialog:update-app', result),
  checkAdapter: () => ipcRenderer.invoke('adapter:check'),
  installAdapter: (adapter) => ipcRenderer.invoke('adapter:install', adapter),
  currentAdapter: () => ipcRenderer.invoke('adapter:current'),
  openExternal: (url) => ipcRenderer.invoke('shell:open', url),
});
