const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('clinic', {
  async call(key, arg) {
    const result = await ipcRenderer.invoke('clinic', key, arg)
    if (result.error) throw Error(result.error)
    return result.data
  },
  progress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p)),
})
