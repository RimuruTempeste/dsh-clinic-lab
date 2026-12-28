const { contextBridge, ipcRenderer } = require('electron')

// 任何真实键鼠动作都会通知主进程，供写入时礼让判断；不记录按键内容。
let activityTimer
function activity(event) {
  // 页面脚本派发的合成事件不算医生亲自操作；主进程自己的模拟点击由 markSynthetic 排除。
  if (event && event.isTrusted === false) return
  if (activityTimer) return
  activityTimer = setTimeout(() => {
    activityTimer = null
    ipcRenderer.send('clinic-user-activity')
  }, 16)
}
for (const type of ['pointerdown', 'mousedown', 'keydown', 'wheel', 'touchstart']) {
  window.addEventListener(type, activity, { capture: true, passive: true })
}

contextBridge.exposeInMainWorld('clinic', {
  async call(key, arg) {
    const result = await ipcRenderer.invoke('clinic', key, arg)
    if (result.error) throw Error(result.error)
    return result.data
  },
  progress: (fn) => ipcRenderer.on('progress', (_e, p) => fn(p)),
  simChanged: (fn) => ipcRenderer.on('sim-changed', () => fn()),
})