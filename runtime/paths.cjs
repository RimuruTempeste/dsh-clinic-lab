'use strict'
const path = require('node:path'),
  os = require('node:os'),
  fs = require('node:fs')
const base =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support')
    : process.platform === 'win32'
      ? process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
      : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
const home = path.join(base, 'ClinicLab')
const mac = process.platform === 'darwin'
const bundled = path.resolve(__dirname, mac ? '../mac-runtime' : '../win-runtime')
const exe = mac
  ? 'Electron.app/Contents/MacOS/Electron'
  : process.platform === 'win32'
    ? 'electron.exe'
    : 'electron'
const packaged = mac
  ? path.join(bundled, 'electron-' + process.arch, exe)
  : path.join(bundled, 'node_modules/electron/dist', exe)
const portable = (mac || process.platform === 'win32') && fs.existsSync(packaged)
const runtime = portable ? bundled : path.join(home, 'runtime')
const electron = portable ? packaged : path.join(runtime, 'node_modules/electron/dist', exe)
const entry = path.resolve(__dirname, '../plugin/desktop.cjs')
function env() {
  const allow =
    /^(HOME|PATH|LANG|LC_.+|USER|LOGNAME|TMP|TEMP|TMPDIR|SYSTEMROOT|WINDIR|APPDATA|LOCALAPPDATA|USERPROFILE|PUBLIC|PROGRAMFILES.*|COMSPEC|PATHEXT|HOMEDRIVE|HOMEPATH|USERNAME|USERDOMAIN|SystemDrive|CommonProgramFiles.*|XDG_.+|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|CLINICLAB_PDFTOTEXT)$/i
  const result = Object.fromEntries(Object.entries(process.env).filter(([k]) => allow.test(k)))
  if (process.platform === 'darwin')
    result.PATH = '/opt/homebrew/bin:/usr/local/bin:' + (result.PATH || '/usr/bin:/bin')
  return result
}
module.exports = { home, runtime, portable, electron, entry, env, ready: () => fs.existsSync(electron) }
