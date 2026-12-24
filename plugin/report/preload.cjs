'use strict'
const { contextBridge, ipcRenderer } = require('electron')
const call = (key, value) => ipcRenderer.invoke('clinic-report', key, value)
contextBridge.exposeInMainWorld('clinicReport', {
  ready: () => ipcRenderer.send('clinic-report-ready'),
  onData: (fn) => ipcRenderer.on('clinic-report-data', (_event, data) => fn(data)),
  export: (format) => call('export', format),
  permissions: () => call('permissions'),
  enablePermissions: () => call('enablePermissions'),
  targets: () => call('targets'),
  plan: (target, report) => call('plan', { target, report }),
  execute: (plan) => call('execute', plan),
})
