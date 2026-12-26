'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { env } = require('../runtime/paths.cjs')
module.exports = () => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'clinic-lab-test-'))
  const base = process.platform === 'darwin' ? path.join(root, 'Library', 'Application Support') : root
  const home = path.join(base, 'ClinicLab')
  fs.mkdirSync(home, { recursive: true })
  return { home, env: { ...env(), HOME: root, LOCALAPPDATA: root, XDG_DATA_HOME: root } }
}
