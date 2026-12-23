'use strict'
const { runtime, portable } = require('./paths.cjs'),
  fs = require('node:fs'),
  path = require('node:path'),
  { spawnSync } = require('node:child_process')
if (!portable) {
  fs.mkdirSync(runtime, { recursive: true })
  for (const file of ['package.json', 'package-lock.json'])
    fs.copyFileSync(path.join(__dirname, file), path.join(runtime, file))
  function run(app, args) {
    const r = spawnSync(app, args, {
      cwd: runtime,
      stdio: 'inherit',
      shell: process.platform === 'win32' && app === 'npm',
    })
    if (r.status !== 0) throw new Error('运行环境安装失败，请检查 Node.js、npm 和网络')
  }
  run('npm', ['ci', '--no-fund', '--no-audit'])
  run(process.execPath, ['-e', 'require("electron")'])
}
require('./models.cjs').install(runtime)
try {
  require('./models.cjs').install(runtime, [require('./speaker.json')])
} catch {
  console.warn('可选说话人模型未准备好，仍可使用转写。')
}
console.log('门诊听记已就绪')
