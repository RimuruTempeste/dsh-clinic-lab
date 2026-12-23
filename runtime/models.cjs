// Align model revisions and digests with DSH's local SenseVoice provider.
const fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto'),
  { spawnSync } = require('node:child_process')
const assets = require('./models.json')
function matches(file, asset) {
  return (
    fs.existsSync(file) &&
    fs.statSync(file).size === asset.bytes &&
    createHash('sha256').update(fs.readFileSync(file)).digest('hex') === asset.sha256
  )
}
function install(root, items = assets) {
  const dir = path.join(root, 'models')
  fs.mkdirSync(dir, { recursive: true })
  for (const a of items) {
    const file = path.join(dir, a.name)
    if (matches(file, a)) continue
    console.log('准备本地语音模型', a.name)
    for (const site of ['https://huggingface.co', 'https://hf-mirror.com']) {
      const proc = spawnSync(
        'curl',
        [
          '-fLsS',
          '--connect-timeout',
          '12',
          '--max-time',
          '360',
          '--retry',
          '1',
          '-o',
          file + '.part',
          a.url.replace('https://huggingface.co', site),
        ],
        { stdio: 'inherit' },
      )
      if (proc.status === 0 && matches(file + '.part', a)) {
        fs.renameSync(file + '.part', file)
        break
      }
      fs.rmSync(file + '.part', { force: true })
    }
    if (!matches(file, a)) throw new Error('模型下载或完整性校验失败，请重新运行语音安装。')
    console.log(a.name, '校验通过')
  }
}
module.exports = { install, matches }
if (require.main === module) install(process.argv[2] || __dirname)
