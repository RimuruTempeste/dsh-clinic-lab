// 内置模拟病历窗口的轻量变更通知：医生在仿真窗口里输入、切换患者、重置或关闭弹窗后，
// 通知浮窗重新读取一次病历，替代浮窗原先每 480ms 轮询仿真窗口的做法。
// 同时上报键鼠活动信号，供浮窗在自动写入时礼让医生的手，不发送按键内容。
const { contextBridge, ipcRenderer } = require('electron')

let timer
let activityTimer
function notify() {
  clearTimeout(timer)
  timer = setTimeout(() => ipcRenderer.send('clinic-sim-changed'), 40)
}
function activity(event) {
  // 合成事件不触发礼让；主进程自己的模拟点击由 markSynthetic 排除。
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

contextBridge.exposeInMainWorld('clinicSim', {
  onWriteStatus: (fn) => ipcRenderer.on('sim-status', (_e, text) => fn(String(text || ''))),
})

window.addEventListener('DOMContentLoaded', () => {
  for (const type of ['input', 'change', 'click', 'keydown']) document.addEventListener(type, notify, true)
  notify()
})