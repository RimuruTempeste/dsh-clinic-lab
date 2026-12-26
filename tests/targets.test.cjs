'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createTargets } = require('../plugin/lib/targets.cjs')
const { parseTree, runProgram } = require('../plugin/lib/cua.cjs')

test('Windows 格式、空值、相邻标签、别名、只读、伪造焦点与非白名单字段', () => {
  const s = parseTree([
    '- [42/1] Text "门诊号"',
    '- [42/2] Edit valueWritable=true "门诊号" = "TEST-7654" automationId="107" patterns=["Value"]',
    '- [42/3] Text "主 诉："',
    '- [42/4] Edit focused valueWritable=true = "" automationId="111" patterns=["Value", "Text"]',
    '- [42/5] Edit valueWritable=true "查体" = "文字 focused valueWritable=true"',
    '- [42/6] Edit valueWritable=false "过敏史" = ""',
    '- [42/7] Edit valueWritable=true "诊断" = ""',
    '- [42/8] Edit disabled valueWritable=true "现病史" = ""',
    '- [42/9] Edit valueWritable=true "辅助检查" = "模拟"',
  ].join('\n'))
  assert.equal(s.id, 'TEST-7654')
  assert.equal(s.focused, 1)
  assert.deepEqual(s.fields, { chief: '', exam: '文字 focused valueWritable=true', tests: '模拟' })
  assert.throws(() => parseTree('- [1] Edit valueWritable=true "主诉" = ""'), /门诊号/)
  assert.throws(() => parseTree('- Text "门诊号：TEST-11"\n- Text "门诊号：TEST-12"'), /门诊号/)
})

function fakeWindow(release = () => {}) {
  const fields = { chief: '', past: '保留原文', exam: '' }
  const log = []
  let focused = '', title = '模拟表 - Edge', visit = 'T-101'
  const win = {
    getAccessibilityTree() {
      const edit = (k, label) => '- [1/' + k + '] Edit ' + (focused === k ? 'focused ' : '') +
        'valueWritable=true "' + label + '" = ' + JSON.stringify(fields[k])
      return ['- [1/1] Text "门诊号"', '- [1/2] Text "' + visit + '"',
        edit('chief', '主诉'), edit('past', '既往史'), edit('exam', '体格检查')].join('\n')
    },
    click(id) {
      focused = id.split('/')[1]
      log.push('click ' + focused)
      return { dispatched: true }
    },
    typeText(text) {
      fields[focused] += text
      log.push('type ' + focused)
      return { dispatched: true }
    },
    selectText(id, text) {
      assert.equal(id, '1/' + focused)
      assert.equal(fields[focused], text)
      return { dispatched: true }
    },
    pressKey(key) {
      assert.equal(key, 'backspace')
      fields[focused] = ''
      return { dispatched: true }
    },
  }
  const cua = {
    getCapabilities: () => ({}),
    listApps: () => [{ id: 'browser', isRunning: true, displayName: 'Edge' }],
    getApp: () => ({
      getWindows: () => [{ windowId: 'web1', title, isOnScreen: true }],
      getWindow: () => win,
      activate: () => ({ dispatched: true }),
    }),
  }
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  const service = {
    async run(code) {
      const messages = []
      await new AsyncFunction('cua', 'inspect', code)(cua, (v) => messages.push(v))
      return messages.join('\n')
    },
  }
  const targets = createTargets({
    remote: (params) => runProgram(params, new AbortController().signal, () => service),
    release, notify() {}, openSimulator: () => assert.fail('不能使用内置 DOM'),
  })
  const connect = async () => {
    assert.deepEqual(await targets.select({ action: 'apps' }), ['Edge'])
    assert.deepEqual(await targets.select({ action: 'windows', index: 0 }), { titles: [title], systemInput: false })
    return targets.select({ action: 'bind', index: 0 })
  }
  return { targets, connect, fields, log, switchPage() { title = '其他页面' }, switchPatient() { visit = 'T-999' } }
}
test('DSH 选择→只读识别→键鼠写入→保留已有原文→回读→撤销，不依赖模拟器', async () => {
  const { targets, connect, fields, log } = fakeWindow()
  assert.equal((await targets.inspect()).source, 'none')
  const { token, id: visit } = await connect()
  assert.deepEqual(log, [])
  const r = await targets.batch({ token, visit, fields: { chief: '眼干', past: '跳过', exam: '测试' } })
  assert.equal(r.error, '')
  assert.deepEqual(r.written, ['chief', 'exam'])
  assert.deepEqual(r.skipped, ['past'])
  assert.deepEqual(log, ['click chief', 'type chief', 'click exam', 'type exam'])
  assert.equal((await targets.inspect()).undo, true)
  fields.exam = '医生手改'
  assert.match((await targets.batch({ token, visit, undo: true })).error, /保护/)
  assert.equal(fields.chief, '眼干')
  fields.exam = '测试'
  assert.equal((await targets.batch({ token, visit, undo: true })).error, '')
  assert.deepEqual(fields, { chief: '', past: '保留原文', exam: '' })
  await targets.select({ action: 'detach' })
  await assert.rejects(targets.batch({ token, visit, fields: { chief: '禁止' } }), /目标/)
})
test('同一病历成功填写和撤销复用连接，断开或换人失败释放连接', async () => {
  let releases = 0
  const f = fakeWindow(() => releases++)
  const { token, id: visit } = await f.connect()
  const baseline = releases
  const q = { token, visit, fields: { chief: '模拟' } }
  assert.equal((await f.targets.batch(q)).error, '')
  assert.equal((await f.targets.batch({ token, visit, undo: true })).error, '')
  assert.equal(releases, baseline)
  f.switchPatient()
  assert.match((await f.targets.batch(q)).error, /门诊号/)
  assert.equal(releases, baseline + 1)
  await f.targets.select({ action: 'detach' })
  assert.equal(releases, baseline + 2)
})
test('外部窗口切页、换人、换绑定均不沿用原来的确认', async () => {
  for (const action of ['switchPatient', 'switchPage']) {
    const f = fakeWindow()
    const { token, id: visit } = await f.connect()
    f[action]()
    const result = await f.targets.batch({ token, visit, fields: { chief: '测试' } })
    assert.match(result.error, /门诊号|已切换/)
    assert.deepEqual(f.log, [])
    await f.connect()
    await assert.rejects(f.targets.batch({ token, visit, fields: { chief: '测试' } }), /目标/)
  }
})
test('在生成 DSH 程序之前拒绝未知字段、覆盖、控制字符', async () => {
  const p = { op: 'edit', target: { appId: '1', windowId: '2', title: '模拟' },
    visit: 'T-1', key: 'chief', before: '', after: '文本' }
  for (const invalid of [{ key: 'diagnosis' }, { before: '原文' }, { after: '\t' }])
    await assert.rejects(runProgram({ ...p, ...invalid }, null, () => assert.fail()), /核对/)
})

test('Edge 精简表只把单独的空控件标记识别为空，保留实际文字', () => {
  const edit = (v, selection) => '- [42/2] Edit valueWritable=true selectionWritable=true "主诉" = ' +
    JSON.stringify(v) + ' automationId="chiefComplaint" selection=' + selection + ' patterns=["ScrollItem", "Value", "Text"]'
  const tree = (v, selection) => '- [42/1] Edit valueWritable=true "门诊号" = "demo001"\n' + edit(v, selection)
  for (const sel of ['[0,0]', 'unavailable']) {
    assert.equal(parseTree(tree('\uFFFC', sel)).fields.chief, '')
    for (const original of ['已有 原文', '文字\uFFFC', ' ', '\uFFFC\uFFFC'])
      assert.equal(parseTree(tree(original, sel)).fields.chief, original)
  }
  assert.equal(parseTree(tree('\uFFFC', '[0,1]')).fields.chief, '\uFFFC')
  assert.throws(() => parseTree(tree('', '[0,0]').replace('demo001', '')), /门诊号为空/)
})

test('Electron 空 textarea 的 UIA Value 是 aria-label，不误报已有原文', () => {
  const edit = (label, id, value, selection = 'unavailable') =>
    '  - [42/7] Edit valueWritable=true selectionWritable=true "' + label + '" = ' +
    JSON.stringify(value) + ' automationId="' + id + '" selection=' + selection +
    ' patterns=["ScrollItem", "Value", "Text"]'
  const tree = (overrides = {}, selection = 'unavailable') => [
    '- [42/1] Document "眼科门诊医生工作站 · 仿真"',
    '  - [42/2] Text "门诊号"',
    '  - [42/3] Text "DEMO-001"',
    edit('主诉', 'chief', overrides.chief ?? '主诉', selection),
    edit('现病史', 'present', overrides.present ?? '现病史', selection),
    edit('既往史', 'past', overrides.past ?? '既往史', selection),
    edit('过敏史', 'allergy', overrides.allergy ?? '过敏史', selection),
    edit('体格检查', 'exam', overrides.exam ?? '体格检查', selection),
    edit('辅助检查结果', 'tests', overrides.tests ?? '辅助检查结果', selection),
    edit('诊断', 'diagnosis', overrides.diagnosis ?? '诊断', selection),
    edit('处置', 'plan', overrides.plan ?? '处置', selection),
  ].join('\n')
  const s = parseTree(tree())
  assert.equal(s.id, 'DEMO-001')
  assert.deepEqual(s.fields, {
    chief: '', present: '', past: '', allergy: '', exam: '', tests: '',
  })
  assert.deepEqual(Object.keys(s.edits).sort(), ['allergy', 'chief', 'exam', 'past', 'present', 'tests'])
  assert.equal(parseTree(tree({}, '[0,0]')).fields.chief, '')
  assert.equal(parseTree(tree({ chief: '眼干' })).fields.chief, '眼干')
  assert.equal(parseTree(tree({ chief: '主诉 3 天' })).fields.chief, '主诉 3 天')
  assert.equal(parseTree(tree({ chief: '文字\uFFFC' })).fields.chief, '文字\uFFFC')
  const readOnly = tree().replace('Edit valueWritable=true selectionWritable=true "主诉" = "主诉"',
    'Edit valueWritable=false selectionWritable=true "主诉" = "主诉"')
  assert.equal(parseTree(readOnly).edits.chief, null)
  assert.equal(Object.hasOwn(parseTree(readOnly).fields, 'chief'), false)
})

test('Win32 精简版的多行编辑框按名称和编号核对，不允许整页、禁用或只读 Document', () => {
  const tree = [
    '- [42/1] Window "门诊病历 - Windows 客户端" patterns=["Transform", "Window"]',
    '  - [42/2] Edit valueWritable=true "门诊号" = "demo001" automationId="107"',
    '  - [42/3] Document valueWritable=unknown selectionWritable=true "主诉" = "" automationId="111" selection=[0,0] patterns=["Text"]',
    '  - [42/4] Document valueWritable=unknown selectionWritable=true "现病史" = "原文" automationId="112" patterns=["Text"]',
    '  - [42/5] Document valueWritable=false selectionWritable=true "既往史" = "" automationId="113" patterns=["Text"]',
    '  - [42/6] Document disabled valueWritable=unknown selectionWritable=true "过敏史" = "" automationId="114" patterns=["Text"]',
    '  - [42/7] Document valueWritable=unknown selectionWritable=true "体格检查" = "" automationId="117" patterns=["Text"]',
  ].join('\n')
  assert.deepEqual(parseTree(tree).fields, { chief: '', present: '原文' })
  assert.throws(() => parseTree(tree.replace('Windows 客户端', '浏览器')), /输入框/)
  assert.throws(() => parseTree(tree.replace('demo001', '')), /门诊号为空/)
})

test('重新识别只更新同一门诊号的快照，保留撤销历史，不写入', async () => {
  const f = fakeWindow()
  const { token, id: visit } = await f.connect()
  f.fields.past = ''
  const refreshed = await f.targets.select({ action: 'refresh' })
  assert.equal(refreshed.token, token)
  assert.equal(refreshed.fields.past, '')
  assert.deepEqual(f.log, [])
  const batch = await f.targets.batch({ token, visit, fields: { chief: '示例' } })
  assert.equal(batch.error, '')
  assert.equal((await f.targets.select({ action: 'refresh' })).undo, true)
  f.switchPatient()
  await assert.rejects(f.targets.select({ action: 'refresh' }), /门诊号/)
})

test('Edge 同页标签数量变化不影响识别，切到其他标题仍拒绝', async () => {
  const { operate } = require('../plugin/lib/cua.cjs')
  const title = (n) => '门诊病历 和另外 ' + n + ' 个页面 - 个人 - Microsoft\u200b Edge'
  const target = { appId: 'edge', title: title(3), windowId: '1' }
  const app = {
    getWindows: () => [{ windowId: '1', title: title(2), isOnScreen: true }],
    getWindow: () => ({ getAccessibilityTree: () => '- Text "门诊号：TEST001"\n- [1] Edit valueWritable=true "主诉" = ""' }),
  }
  const cua = { getCapabilities: () => ({}), listApps: () => [{id:'edge',isRunning:true}], getApp: () => app }
  assert.equal((await operate(cua, { op: 'inspect', target })).id, 'TEST001')
  target.title = '其他页'
  await assert.rejects(operate(cua, { op: 'inspect', target }), /已切换/)
})

test('仅接受精简客户端专用焦点指示，冲突时停止', () => {
  const tree = [
    '- [42/1] Window "门诊病历 - Windows 客户端"',
    '  - [42/2] Edit valueWritable=true "门诊号" = "demo001" automationId="107"',
    '  - [42/3] Document valueWritable=unknown selectionWritable=true "主诉" = "" automationId="111" patterns=["Text"]',
    '  - [42/4] Text "正在输入：主诉" automationId="590"',
  ].join('\n')
  assert.equal(parseTree(tree).edits.chief.focus, true)
  assert.equal(parseTree(tree.replace('590', '591')).focused, 0)
  assert.throws(() => parseTree(tree.replace('Edit value', 'Edit focused value')), /冲突/)
  assert.throws(() => parseTree(tree.replace('正在输入：主诉', '正在输入：现病史')), /冲突/)
})

test('Edge 前台窗口和控件同时聚焦时只计算控件，其他焦点仍有冲突', () => {
  const tree = '- [42/1] Window focused "门诊病历"\n  - Text "门诊号：demo001"\n  - [42/2] Edit valueWritable=true "主诉" = ""'
  assert.equal(parseTree(tree).focused, 0)
  const active = tree.replace('Edit value', 'Edit focused value')
  assert.equal(parseTree(active).focused, 1)
  assert.ok(parseTree(active).edits.chief.focus)
  for (const role of ['Edit', 'Window', 'Button']) {
    assert.equal(parseTree(active + '\n  - [42/3] ' + role + ' focused "其他"').focused, 2)
  }
})

test('更换应用授权超时后旧窗口不能继续写入，草稿可独立保存', async () => {
  let refuse = false
  const targets = createTargets({
    release() {}, notify() {},
    async remote({ op }) {
      if (op === 'apps') return [{ name: '门诊病历-焦点版', id: 'app' }]
      if (op === 'windows' && refuse) throw Error('Request timed out')
      if (op === 'windows') return [{ windowId: '1', title: '门诊病历 - Windows 客户端' }]
      if (op === 'inspect') return { id: 'demo001', fields: { chief: '' } }
      assert.fail('不可写入旧窗口')
    }
  })
  const choose = async () => {
    await targets.select({ action: 'apps' })
    await targets.select({ action: 'windows', index: 0 })
  }
  await choose()
  const old = await targets.select({ action: 'bind', index: 0 })
  assert.equal(old.name, '门诊病历-焦点版')
  assert.equal((await targets.select({ action: 'refresh' })).name, old.name)
  refuse = true
  await assert.rejects(choose(), /timed out/)
  assert.equal((await targets.inspect()).source, 'none')
  await assert.rejects(targets.batch({ token: old.token, visit: old.id, fields: { chief: '测试' } }), /目标/)
})

test('选择窗口时附带按顺序对齐的缩略图，捕获失败不阻塞选择', async () => {
  const asked = []
  let fail = false
  const targets = createTargets({
    release() {}, notify() {}, openSimulator: () => assert.fail('不能使用内置 DOM'),
    async capture(windows) {
      asked.push(windows.map((w) => w.windowId))
      if (fail) throw Error('capture failed')
      return [{ image: 'data:image/jpeg;base64,AAA', icon: '' }, null]
    },
    async remote({ op }) {
      if (op === 'apps') return [{ name: '浏览器', id: 'app' }]
      if (op === 'windows')
        return [
          { windowId: '101', title: '病历甲', systemInput: true },
          { windowId: '202', title: '病历乙', systemInput: true },
        ]
      assert.fail('尚未绑定，不应读写病历')
    },
  })
  await targets.select({ action: 'apps' })
  assert.deepEqual(await targets.select({ action: 'windows', index: 0 }), {
    titles: ['病历甲', '病历乙'],
    systemInput: true,
    thumbs: [{ image: 'data:image/jpeg;base64,AAA', icon: '' }, null],
  })
  assert.deepEqual(asked, [['101', '202']])
  fail = true
  assert.deepEqual(await targets.select({ action: 'windows', index: 0 }), {
    titles: ['病历甲', '病历乙'],
    systemInput: true,
    thumbs: [null, null],
  })
  await targets.select({ action: 'detach' })
})
