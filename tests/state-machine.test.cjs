'use strict'

// Owner F：验收 1/2/5/9 + 契约 §1/§3 行为契约。
// app.js 是经典脚本（非可导入模块），本文件采用“静态结构断言 + 关键纯函数抽取执行 + 轻量可见性解析”，
// 对尚未落地的 B（浮窗状态机）/A（结构）接口给出清晰失败，不做无意义的字符串存在性充数：
// 能跑逻辑的（chosen 规则、按钮计数、处理函数无确认弹窗）都实际执行/解析。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const html = read('plugin/panel/index.html')
const app = read('plugin/panel/app.js')

const ALLOWED_STATES = ['idle', 'listening', 'organizing', 'ready', 'writing', 'written', 'error']

test('§1.1 #shell[data-state] 仅允许 7 个状态枚举且七态齐备（B 待落地）', () => {
  const found = new Set()
  for (const m of html.matchAll(/data-state\s*=\s*["']([a-z]+)["']/g)) found.add(m[1])
  for (const m of app.matchAll(/data-state\s*[=:]\s*["'`]([a-z]+)["'`]/g)) found.add(m[1])
  for (const m of app.matchAll(/setState\(\s*["'`]([a-z]+)["'`]/g)) found.add(m[1])
  for (const m of app.matchAll(/(?:state|mode)\s*=\s*["'`](idle|listening|organizing|ready|writing|written|error)["'`]/g))
    found.add(m[1])
  assert.ok(
    found.size >= 7,
    '未在 index.html/app.js 发现完整七态状态机（data-state/setState）。当前仅发现：' +
      [...found].join(',') + '。Owner B 待落地契约 §1.1。',
  )
  for (const s of found) {
    assert.ok(ALLOWED_STATES.includes(s), '出现契约外状态枚举：' + s)
  }
  for (const s of ALLOWED_STATES) assert.ok(found.has(s), '缺少状态：' + s)
})

// 从源码中抽取 function chosen(...) {...} 或 const chosen = (...) => {...} 的完整函数体。
function extractFunction(src, name) {
  const re = new RegExp(
    '(?:function\\s+' + name + '\\s*\\(|(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|[\\w$]+)\\s*=>)',
  )
  const m = re.exec(src)
  if (!m) return null
  const brace = src.indexOf('{', m.index)
  if (brace < 0) return null
  let depth = 0
  for (let j = brace; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, j + 1)
    }
  }
  return null
}

test('§1.3 chosen() 实际执行：空草稿/拿不准/忽略/已有值均不选，自信空栏才选（B 待落地）', () => {
  const fnSrc = extractFunction(app, 'chosen')
  assert.ok(fnSrc, 'app.js 中未找到 chosen()（Owner B 待落地契约 §1.3）')
  assert.match(fnSrc, /uncertain/i, 'chosen() 尚未纳入 uncertain 排除规则')
  assert.match(fnSrc, /ignored/, 'chosen() 尚未纳入 ignored（忽略）排除规则')
  // chosen 依赖同作用域的 isUncertain/pendingKeyMap，一并抽取后在 vm 函数中执行真实代码。
  const deps = ['pendingKeyMap', 'isUncertain']
    .map((n) => extractFunction(app, n))
    .filter(Boolean)
    .join('\n')

  const run = (fixture) => {
    const factory = new Function(
      'state', 'draft', 'info', 'controls', 'ignored', 'excluded', 'tentative', 'confirmed', '$',
      deps + '\n' + fnSrc + '\n;return chosen()',
    )
    return factory(
      fixture.state, fixture.draft, fixture.info, fixture.controls || {},
      fixture.ignored || new Set(), fixture.excluded || new Set(),
      fixture.tentative || new Set(), fixture.confirmed || new Set(), () => ({}),
    )
  }
  const base = () => ({
    state: { fields: {} },
    draft: { fields: { chief: '右眼痛三天。' }, uncertain: {}, pending: [], sources: {} },
    info: { labels: { chief: '主诉', present: '现病史' } },
    controls: {},
    ignored: new Set(),
    excluded: new Set(),
    tentative: new Set(),
    confirmed: new Set(),
  })

  // 1) 自信且为空的栏应被选中
  const ok = run(base())
  assert.ok(ok && Object.keys(ok).includes('chief'), '草稿非空、无标记、工作站为空时应选中 chief，实际：' + JSON.stringify(ok))

  // 2) draft.uncertain 标黄栏不选
  const u1 = base()
  u1.draft.uncertain.chief = true
  assert.deepEqual(run(u1), {}, 'draft.uncertain.chief=true 的栏不得写入')

  // 3) 渲染层 tentative 标黄集合中的栏不选
  const u2 = base()
  u2.tentative.add('chief')
  assert.deepEqual(run(u2), {}, 'tentative 标黄栏不得写入')

  // 4) 家属待核对 pending 关联栏不选
  const fam = base()
  fam.draft.pending = [{ kind: '家属', keys: ['chief'], reason: '家属转述待核对' }]
  assert.deepEqual(run(fam), {}, '家属转述关联栏在确认前不得写入')

  // 5) 医生点过“忽略”（含旧 excluded 同步集合）的栏不选
  const ig = base()
  ig.ignored.add('chief')
  assert.deepEqual(run(ig), {}, 'ignored 栏本次不得写入')
  const ex = base()
  ex.excluded.add('chief')
  assert.deepEqual(run(ex), {}, 'excluded 栏本次不得写入')

  // 6) 工作站已有内容的栏不选（不覆盖）
  const exist = base()
  exist.state.fields.chief = '工作站原有内容'
  assert.deepEqual(run(exist), {}, 'state.fields 已有值的栏必须跳过')

  // 7) 空草稿不选
  const empty = base()
  empty.draft.fields = {}
  assert.deepEqual(run(empty), {}, '空草稿不得产生写入选择')
})

test('§1.2 启动不自动开窗/绑定病历窗口：只保留一个手动「绑定病历窗口」入口，内置模拟病历只允许手动选择', () => {
  assert.equal(
    /prewarmClinicTarget|action\s*:\s*['"]auto['"]/.test(app),
    false,
    '启动/导入时不得自动查找、启动或绑定病历窗口（改为更多… → 绑定病历窗口）',
  )
  assert.match(app, /bind\('moreWindow'[\s\S]{0,120}selectTarget\('list'\)/, '更多… 缺少手动「绑定病历窗口」入口')
  assert.equal(/moreUnbind|解绑病历窗口|解绑当前窗口/.test(app), false, '不再提供多余的解绑入口')
  assert.equal((app.match(/bind\('target'/g) || []).length, 0, '只保留一个绑定入口，不能重复绑定 #target')
  assert.match(app, /selectTarget\('simulator'\)/, '内置模拟病历只能在绑定弹窗或行内提示里手动选择')
})

test('§1.2 Esc 处理入口：先关抽屉/二级页，writing 停止、listening 结束问诊、organizing 取消（B 待落地）', () => {
  const idx = app.indexOf('Escape')
  assert.ok(idx >= 0, 'app.js 缺少 document keydown Escape 处理入口')
  const window = app.slice(Math.max(0, idx - 300), idx + 1600)
  for (const token of ['moreDrawer', 'secondary', 'stop', 'listening', 'organizing']) {
    assert.ok(
      window.includes(token),
      `Esc 处理片段缺少 ${token} 分支（契约 §1.2：弹窗/抽屉先关；writing→stop；listening→结束问诊；organizing→取消）`,
    )
  }
})

// 极简可见性解析：统计主区初始可见 <button>（排除 hidden 继承与抽屉/二级页/弹窗/小窗）。
function visibleMainButtons(src) {
  const noComments = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/gi, '')
  const voidTags = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr'])
  const excludeIds = new Set(['moreDrawer', 'secondary', 'modal', 'mini'])
  const stack = []
  const buttons = []
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)(\/?)>/g
  let m
  while ((m = tagRe.exec(noComments))) {
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) { stack.length = i; break }
      }
      continue
    }
    const attrs = {}
    const attrRe = /([\w-:]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g
    let am
    while ((am = attrRe.exec(m[3] || ''))) attrs[am[1].toLowerCase()] = am[3] ?? am[4] ?? am[5] ?? ''
    const hidden = attrs.hidden !== undefined || stack.some((f) => f.hidden)
    const excluded = excludeIds.has(attrs.id) || tag === 'dialog' || tag === 'script' || tag === 'style' || stack.some((f) => f.excluded)
    if (tag === 'button' && !hidden && !excluded) buttons.push(attrs.id || '(无id)')
    if (!voidTags.has(tag) && m[4] !== '/') stack.push({ tag, hidden, excluded })
  }
  return buttons
}

test('§3.1 首屏工作区可见 button ≤ 6，底栏初始仅 3 个主操作（A 待落地）', () => {
  // 顶栏窗口图标（帮助/设置/固定/收起/结束）属于窗口镀铬，不计入工作区主操作；
  // 抽屉、二级页、弹窗、小窗、hidden 兼容节点由解析器排除。
  const workflowHtml = html.replace(/<header[\s\S]*?<\/header>/i, '')
  const buttons = visibleMainButtons(workflowHtml)
  assert.ok(buttons.length <= 6, '工作区初始可见按钮 ' + buttons.length + ' 个（' + buttons.join(',') + '），契约目标 ≤6')
  assert.deepEqual(
    buttons,
    ['undo', 'record', 'more'],
    '底栏初始应只有 #undo/#record/#more 三个按钮（#record 随状态改文案）',
  )
  assert.match(html, /id="record"/, '缺少 #record 主按钮（开始问诊/结束问诊/写入病历）')
  assert.match(html, /id="more"/, '缺少 #more「更多…」入口')
  assert.match(html, /id="undo"/, '缺少 #undo 撤销入口')
})

test('验收 1 写入无二次确认弹窗：writeChart 直接 batch，不得先 confirmAction（B 待落地）', () => {
  const fnSrc = extractFunction(app, 'writeChart')
  assert.ok(fnSrc, '未找到 writeChart() 写入处理函数')
  const batchAt = fnSrc.search(/call\(\s*['"]batch['"]/)
  assert.ok(batchAt >= 0, 'writeChart 未调用 batch')
  const beforeBatch = fnSrc.slice(0, batchAt)
  assert.ok(
    !/confirmAction\s*\(/.test(beforeBatch) && !/\bmodal\s*\(/.test(beforeBatch),
    '写入前仍有二次确认弹窗（契约 §1.2：无二次确认，异常例外）',
  )
  // 主按钮 #record 在 ready 态承担“写入病历”，其点击分发必须走到 writeChart。
  assert.match(app, /writeChart\s*\(/, '缺少 writeChart 调用接线')
})

test('§1.2 Ctrl+Enter 可直接写入（键盘主路径）', () => {
  assert.match(
    app,
    /ctrlKey[\s\S]{0,120}?(?:Enter|'Enter'|"Enter")|(?:Enter|'Enter'|"Enter")[\s\S]{0,120}?ctrlKey/i,
    '未发现 Ctrl+Enter 写入快捷键绑定',
  )
})

test('§1.2 written 态 toast「已写入 N 栏 · 撤销」保持 10 秒（B 待落地）', () => {
  assert.match(app, /showToast\s*\([\s\S]{0,300}?撤销[\s\S]{0,300}?10000|10000[\s\S]{0,300}?撤销/, '写入成功后未发现 10 秒撤销 toast 接线')
})

test('§3.1/§9 更多…抽屉与问诊原文二级页锚点齐备，旧能力有迁移入口（A 待落地）', () => {
  const required = [
    // 抽屉
    'moreDrawer', 'moreNotes', 'moreBooks', 'moreUpload', 'moreDemo', 'moreNew', 'moreWindow',
    'moreSettings', 'moreHelp', 'moreUndo', 'moreClose',
    // 二级页
    'secondary', 'secondaryBack', 'secondaryTitle', 'notes', 'books',
    // 旧能力保留的内部 ID（契约 §3.1）
    'edit', 'proofread', 'statement', 'corrections', 'turns', 'script', 'addLine', 'ai', 'extract',
    'voiceNote', 'lookup', 'query', 'hits', 'library',
    // 兼容隐藏节点
    'count', 'summary', 'review', 'pending', 'warnings', 'suggested', 'status', 'request',
    'mismatch', 'mini', 'expand', 'audioFile', 'modal', 'detail', 'choices', 'dismiss', 'toast', 'toastText', 'toastAction',
  ]
  const missing = required.filter((id) => !new RegExp('id="' + id + '"').test(html))
  assert.deepEqual(missing, [], 'index.html 缺少契约锚点：' + missing.join(', '))
})
