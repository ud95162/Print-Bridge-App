const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('bridge', {
  getConfig:    ()      => ipcRenderer.invoke('get-config'),
  saveConfig:   (cfg)   => ipcRenderer.invoke('save-config', cfg),
  getStatus:    ()      => ipcRenderer.invoke('get-status'),
  getPrinters:  ()      => ipcRenderer.invoke('get-printers'),
  getLog:       ()      => ipcRenderer.invoke('get-log'),
  reconnect:    ()      => ipcRenderer.invoke('reconnect'),
  openLogFile:  ()      => ipcRenderer.invoke('open-log-file'),
  onStatusChange: (cb)  => ipcRenderer.on('bridge-status', (_, data) => cb(data))
})
