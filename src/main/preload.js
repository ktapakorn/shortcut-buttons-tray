const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('shortcuts', {
  getState: () => ipcRenderer.invoke('state:get'),
  saveActions: actions => ipcRenderer.invoke('actions:save', actions),
  run: id => ipcRenderer.invoke('action:run', id),
  swapSlots: (fromSlot, toSlot) => ipcRenderer.invoke('slots:swap', fromSlot, toSlot),
  setLocked: locked => ipcRenderer.invoke('panel:lock', locked),
  setArranging: arranging => ipcRenderer.invoke('panel:arrange', arranging),
  setVisible: visible => ipcRenderer.invoke('panel:visible', visible),
  setLayout: layout => ipcRenderer.invoke('panel:layout', layout),
  setStartWithWindows: enabled => ipcRenderer.invoke('startup:set', enabled),
  submitPrompt: text => ipcRenderer.invoke('prompt:submit', text),
  cancelPrompt: () => ipcRenderer.invoke('prompt:cancel'),
  dismissPrompt: () => ipcRenderer.invoke('prompt:dismiss'),
  choosePacked: id => ipcRenderer.invoke('prompt:choose', id),
  respondNote: payload => ipcRenderer.invoke('prompt:noteRespond', payload),
  submitLogin: input => ipcRenderer.invoke('prompt:login', input),
  loginPacked: input => ipcRenderer.invoke('packed:login', input),
  setPackedBranch: branch => ipcRenderer.invoke('packed:branch', branch),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onState: callback => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('state', listener)
    return () => ipcRenderer.removeListener('state', listener)
  },
  onPromptReset: callback => {
    const listener = (_event, meta) => callback(meta)
    ipcRenderer.on('prompt:reset', listener)
    return () => ipcRenderer.removeListener('prompt:reset', listener)
  },
  onPromptView: callback => {
    const listener = (_event, view) => callback(view)
    ipcRenderer.on('prompt:view', listener)
    return () => ipcRenderer.removeListener('prompt:view', listener)
  },
})
