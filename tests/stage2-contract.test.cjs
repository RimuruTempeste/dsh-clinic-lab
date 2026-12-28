'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const html = read('plugin/panel/index.html')
const app = read('plugin/panel/app.js')
const style = read('plugin/panel/style.css')

test('导入入口与顶栏胶囊：首屏仍是文字入口 span（不新增 button），入口文案和旁注符合要求', () => {
  assert.match(html, /<span id="importLink"[^>]*role="button"[^>]*>导入录音<\/span>/)
  assert.match(html, /选一段录音，整理后写入门诊病历/)
  assert.match(html, /id="importRow"/)
  assert.match(html, /id="targetPill"[^>]*>未绑定病历<\/span>/)
  assert.match(html, /<button id="importCancel"[^>]*hidden>取消<\/button>/)
  assert.match(html, /id="targetNotice"/)
  assert.match(html, /id="targetNoticeRetry"[^>]*hidden>再看一眼门诊病历<\/button>/)
  // 抽屉里只保留一个手动「绑定病历窗口」入口，不再有「写入窗口」和多余的「解绑病历窗口」
  assert.match(html, /<button id="target"[^>]*>绑定病历窗口<\/button>/)
  assert.equal(html.includes('>写入窗口<'), false)
  assert.equal(html.includes('解绑病历窗口'), false, '多余的解绑入口应移除')
  assert.equal(html.includes('unbindWindow'), false)
  assert.equal(html.includes('更多… → 解绑') || app.includes('更多… → 解绑'), false)
  assert.match(html, /<div class="more-row" id="moreUpload">[\s\S]*?<button id="upload"[^>]*>导入录音<\/button>/)
})

test('音频接受格式扩展、脚本顺序与 CSP 保持不变', () => {
  assert.match(
    html,
    /id="audioFile" accept="audio\/\*,\.m4a,\.aac,\.mp3,\.wav,\.flac,\.ogg,\.webm"/,
  )
  const audioAt = html.indexOf('<script defer src="audio-import.js">')
  const appAt = html.indexOf('<script defer src="app.js">')
  assert.ok(audioAt > 0 && appAt > audioAt, 'audio-import.js 必须在 app.js 之前加载')
  assert.ok(
    html.includes(
      `content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self'; media-src blob:; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'"`,
    ),
  )
  assert.match(style, /\.target-pill\s*\{/)
  assert.match(style, /\.import-row\s*\{/)
  assert.match(style, /\.import-link\s*\{/)
})

test('导入自动管线：选文件即启动、OfflineAudioContext 解码、混单声道、VAD 切片、并行池、自动角色与串行整理', () => {
  assert.match(app, /new OfflineAudioContext\(1,\s*1,\s*16000\)/)
  assert.match(app, /decodeAudioData/)
  assert.match(app, /mixToMono\(channels\)/)
  assert.match(app, /createVadScanner\(\{ sampleRate: C\.SAMPLE_RATE \}\)/)
  assert.match(app, /concurrencyFor\(/)
  assert.match(app, /cleanTranscriptText\(/)
  assert.match(app, /yieldToUi\(\)/)
  assert.match(app, /group = true/)
  assert.match(app, /call\('roles',\s*\{ turns: segmentsForReview\(\) \}\)/)
  assert.match(app, /startImportSummarize\(job, epoch\)/)
  assert.match(app, /finishImport\(job,\s*\{ cancelled: false \}\)/)
  assert.match(app, /decodeFailureCopy\(\)/)
  assert.match(app, /formatProgress/)
  assert.match(app, /cancelImport/)
  assert.match(app, /bind\('importCancel', cancelImport\)/)
  // 启动时不自动开窗/自动绑定：导入时也不得预热或自动调用 target auto。
  assert.equal(/prewarmClinicTarget|action: 'auto'/.test(app), false)
  assert.match(app, /importJob \|\| selecting \|\| busy \|\| working\(\) \|\| sm\.state === 'writing'/)
  // 旧导入的 100MiB/60 分钟限制、只取左声道和点开始/识别入口已移除。
  assert.equal(/100 \* 1024|audio\.duration > 3600|getChannelData\(0\)/.test(app), false)
  assert.equal(/replaceIfNeeded\('导入录音'/.test(app), false)
})

test('阶段二目标与失败话术：非 DSH 行内原因、重试按钮、目标胶囊、设置页程序路径', () => {
  assert.match(app, /要用电脑操作填写门诊病历，请从 DSH 打开门诊听记/)
  assert.match(app, /再看一眼门诊病历/)
  assert.match(app, /写入：门诊病历/)
  assert.match(app, /写入：内置模拟病历/)
  assert.match(app, /未绑定病历/)
  assert.match(app, /action: 'refresh'/)
  assert.equal(/moreUnbind|解绑当前窗口/.test(app), false, '只保留一个绑定入口，不再有解绑按钮/链接')
  assert.equal(/bind\('target'/.test(app), false, '绑定按钮统一由 #moreWindow 绑定，避免两个绑定入口')
  assert.match(app, /ws\.needsLook \|\| ws\.lookError/)
  assert.match(app, /targetExePath/)
  assert.match(app, /门诊病历程序路径/)
  assert.match(app, /留空时会自动查找上一级目录的门诊病历\.exe/)
  // 不弹 modal：目标失败走行内 notice / banner。
  assert.equal(/modal\([^)]*(再看一眼|门诊病历没|打不开)/.test(app), false)
})

test('敏感改动候选保留原样并只标黄对应来源栏（autoProofread static contract）', () => {
  const start = app.indexOf('async function autoProofread')
  const end = app.indexOf('function togglePause', start)
  const body = app.slice(start, end)
  assert.ok(start > 0 && end > start)
  assert.match(body, /const riskyIds = new Set\(\)/)
  assert.match(body, /if \(item\.flags\?\.length\)/)
  assert.match(body, /draft\.uncertain\[key\] = true/)
  assert.match(body, /recomputeFlags\(\)/)
  assert.match(body, /renderCards\(\)/)
  // 有风险的改动候选不能落入应用分支。
  const riskyBlock = body.slice(body.indexOf('if (item.flags?.length)'), body.indexOf('const t = turns.find'))
  assert.equal(/t\.text\s*=/.test(riskyBlock), false)
})

test('阶段二设置页字段不引入全局禁用词（仅检查新增可见字符串）', () => {
  const banned = /Agent|AI|助手|结构化|抽取|字段|校验|回填|快照|偏移|链路|降级|引擎|契约|会话|归档|审核|病例库|模型|置信度|prompt|token/i
  for (const text of ['门诊病历程序路径', '留空自动查找上一级目录的门诊病历.exe', '留空时会自动查找上一级目录的门诊病历.exe。']) {
    assert.ok(app.includes(text), text)
    assert.equal(banned.test(text), false, text)
  }
})