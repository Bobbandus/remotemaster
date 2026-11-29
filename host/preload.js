const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  getConfig: () => ipcRenderer.invoke('cfg:get'),
  setConfig: (patch) => ipcRenderer.invoke('cfg:set', patch),
  login: (a) => ipcRenderer.invoke('account:login', a),
  logout: () => ipcRenderer.invoke('account:logout'),
  addDevice: (d) => ipcRenderer.invoke('device:add', d),
  removeDevice: (id) => ipcRenderer.invoke('device:remove', id),
  getAutostart: () => ipcRenderer.invoke('autostart:get'),
  setAutostart: (on) => ipcRenderer.invoke('autostart:set', on),
  screenSource: () => ipcRenderer.invoke('screen:source'),
  input: (raw) => ipcRenderer.send('input', raw),
  streaming: (on) => ipcRenderer.send('stream:active', !!on),
  getUpdate: () => ipcRenderer.invoke('update:get'),
  onUpdate: (fn) => ipcRenderer.on('update', (_e, s) => fn(s)),
  installUpdate: () => ipcRenderer.send('update:install')
});
