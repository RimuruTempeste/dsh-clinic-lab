'use strict'

// computer use 写入沿用修改前（上一版）的逻辑：
// 视觉定位 → 点击（当前 DSH 用归一化坐标）→ 需要清空时 Ctrl+A / Backspace →
// 整段 typeText → 重新截图识别回读；不做分段、不读无障碍树、不含耗时上报。
const test = require('node:test')
const assert = require('node:assert/strict')
const { operate } = require('../plugin/lib/cua-screen.cjs')
const { createVisualDriver } = require('../plugin/lib/visual-driver.cjs')

const EXE = 'E:\\全栈\\眼科病例2.0\\门诊病历.exe'
const target = { exe: EXE, appName: '门诊病历', hwnd: '2689748', title: '门诊病历 - Windows 客户端' }
const LABELS = { 主诉: '111', 现病史: '112', 既往史: '113', 过敏史: '114', 体格检查: '115', 辅助检查结果: '116' }

function treeText(values = {}) {
  const lines = ['Window "门诊病历 - Windows 客户端" automationId="4196126" bounds=[518,150,1168,982]']
  let n = 0
  for (const [label, id] of Object.entries(LABELS)) {
    n++
    const value = values[id] ?? ''
    lines.push(
      `  - [42/${n}] Document valueWritable=unknown selectionWritable=true "${label}" = ${JSON.stringify(value)} automationId="${id}" selection=[0,0] patterns=["Text"] bounds=[685,${366 + n * 40},574,23]`,
    )
  }
  return lines.join('\n')
}

function fakeClinicCua({ coordinateSpace = 'screenshot-pixels', initial = {}, selectTextThrows = false } = {}) {
  const calls = { click: [], pressKey: [], typeText: [], selectText: [], observe: [] }
  const win = {
    getAccessibilityTree: async (options) => {
      calls.observe.push(options)
      return treeText(initial)
    },
    click: async (point, options) => {
      calls.click.push([point, options])
      return { dispatched: true }
    },
    pressKey: async (key, modifiers, options) => {
      calls.pressKey.push([key, modifiers, options])
      return { dispatched: true }
    },
    selectText: async (elementId, text, options) => {
      calls.selectText.push([elementId, text, options])
      if (selectTextThrows) throw Error('selectText unsupported')
      return { dispatched: true }
    },
    typeText: async (text) => {
      calls.typeText.push(text)
      return { dispatched: true }
    },
  }
  const app = {
    getWindows: async () => [{ windowId: '2689748', title: target.title, isOnScreen: true, bounds: { x: 518, y: 150, width: 650, height: 982 } }],
    getWindow: async () => win,
  }
  const capabilities = { platform: 'windows', sessionLocked: false, systemInput: true }
  if (coordinateSpace) capabilities.coordinateSpace = coordinateSpace
  const cua = {
    getCapabilities: async () => capabilities,
    listApps: async () => [{ id: EXE, displayName: '门诊病历', isRunning: true }],
    getApp: async () => app,
  }
  return { cua, calls }
}

test('operate：当前 DSH（coordinateSpace=screenshot-pixels）用归一化点击，清空用 selectText+退格，整段输入，不用分段/树回读/耗时', async () => {
  const f = fakeClinicCua({ initial: { 111: '旧内容' } })
  const result = await operate(f.cua, {
    op: 'fill', target, field: '主诉', point: [500, 230],
    text: '右眼视物模糊伴眼红流泪三天', clear: true, system: true,
  })
  assert.deepEqual(result, { ok: true })
  // [500,230] 落在该栏 bounds 之外，坐标保护应改点控件中心 (698,272)，绝不点错栏。
  assert.deepEqual(f.calls.click, [[[698, 272], { normalized: true, useSystemInput: true }]])
  assert.deepEqual(f.calls.selectText, [['42/1', '旧内容', { selectionType: 'text' }]])
  assert.deepEqual(f.calls.pressKey.map((k) => k[0]), ['backspace'])
  assert.deepEqual(f.calls.typeText, ['右眼视物模糊伴眼红流泪三天'], '整栏一次输入，不再分段')
  // 只读取一次窗口控件树用于坐标保护，不用于回读。
  assert.equal(f.calls.observe.length, 1)
  assert.deepEqual(f.calls.observe[0], { details: true, maxElements: 400, maxDepth: 12 })
})

test('operate：selectText 不可用时退回 Ctrl+A / Backspace 清空', async () => {
  const f = fakeClinicCua({ initial: { 111: '旧内容' }, selectTextThrows: true })
  const result = await operate(f.cua, {
    op: 'fill', target, field: '主诉', point: [500, 230], text: '眼红三天。', clear: true, system: true,
  })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(f.calls.pressKey.map((k) => k[0]), ['a', 'backspace'])
  assert.deepEqual(f.calls.typeText, ['眼红三天。'])
})

test('operate：旧版 DSH 没有 coordinateSpace 时仍用 relative 点击；只填不清空时不按全选/退格', async () => {
  const old = fakeClinicCua({ coordinateSpace: null })
  const r = await operate(old.cua, {
    op: 'fill', target, field: '主诉', point: [500, 230], text: '眼红三天。', system: true,
  })
  assert.deepEqual(r, { ok: true })
  assert.deepEqual(old.calls.click, [[[698, 272], { relative: true, useSystemInput: true }]])
  assert.equal(old.calls.pressKey.length, 0)
  assert.deepEqual(old.calls.typeText, ['眼红三天。'])
})

test('operate：拒绝超长文本/非法点位，且不点击窗口', async () => {
  for (const bad of [
    { text: 'a'.repeat(3001), point: [500, 230] },
    { text: '正常', point: [500, 230, 1] },
    { text: '正常', point: [1001, 230] },
  ]) {
    const f = fakeClinicCua()
    await assert.rejects(
      operate(f.cua, { op: 'fill', target, field: '主诉', point: bad.point, text: bad.text }),
      /请核对字段文本|输入框位置无效/,
    )
    assert.equal(f.calls.click.length, 0)
  }
})

function makeDriver({ fields = {}, onRemote, lookOverride } = {}) {
  const world = {
    fields: { chief: '', present: '', past: '', allergy: '', exam: '', tests: '', ...fields },
    points: { chief: [400, 100], present: [400, 200], past: [400, 300], allergy: [400, 400], exam: [400, 500], tests: [400, 600] },
    blocked: false, notice: '', id: '', name: '',
  }
  const keyByPoint = new Map(Object.entries(world.points).map(([k, p]) => [p.join(','), k]))
  const calls = { remote: [], look: 0 }
  const snap = () => ({
    id: world.id, name: world.name, blocked: world.blocked, notice: world.notice,
    fields: { ...world.fields }, points: { ...world.points },
  })
  const driver = createVisualDriver({
    target,
    wait: async () => {},
    logger: {},
    notify: () => {},
    look: async () => {
      calls.look++
      return lookOverride ? lookOverride(snap(), world, calls) : snap()
    },
    remote: async (request) => {
      calls.remote.push(request)
      if (onRemote) return onRemote(request, world, calls, snap)
      const key = keyByPoint.get(request.point?.join(','))
      if (request.op === 'fill' && key) {
        if (request.clear) world.fields[key] = ''
        if (request.text) world.fields[key] = request.text
      }
      return { ok: true }
    },
  })
  return { driver, world, calls }
}

test('visual-driver：逐栏整段输入并重新截图回读（每栏一次 look），超长的栏也不分段', async () => {
  const f = makeDriver()
  const portrait =
    '患者三天前无明显诱因出现右眼红痛伴畏光流泪，无视力下降，无恶心呕吐，曾自行点左氧氟沙星滴眼液两次，效果欠佳。'
  const result = await f.driver.batch({ fields: { chief: portrait, present: '左眼红三天，伴畏光。' } })
  assert.equal(result.error, '')
  assert.deepEqual(result.written, ['chief', 'present'])
  assert.equal(f.calls.remote.length, 2)
  for (const req of f.calls.remote) {
    assert.equal(req.op, 'fill')
    assert.equal(typeof req.text, 'string')
    assert.equal('chunks' in req, false, '不应带分段字段')
    assert.equal('readback' in req, false, '不应要求树回读')
    assert.equal('append' in req, false)
  }
  assert.equal(f.calls.remote[0].text, portrait)
  assert.equal(f.calls.remote[0].clear, false)
  // 初看（batch 开头 inspect）+ 两栏各一次截图回读；不靠无障碍树。
  assert.equal(f.calls.look, 3)
  assert.equal(result.snapshot.fields.chief, portrait)
})

test('visual-driver：回读发现其它栏被改动时立即停并指名', async () => {
  const f = makeDriver({
    onRemote: (request, world) => {
      const keyByPoint = new Map(Object.entries(world.points).map(([k, p]) => [p.join(','), k]))
      const key = keyByPoint.get(request.point.join(','))
      if (key) world.fields[key] = request.text
      if (request.field === '既往史') world.fields.present = '被误写的内容'
      return { ok: true }
    },
  })
  const result = await f.driver.batch({ fields: { past: '体健。' } })
  assert.match(result.error, /回读发现「现病史」也被改动/)
  assert.match(result.error, /「现病史」与「既往史」/)
  assert.deepEqual(result.written, [])
  assert.equal(f.calls.remote.length, 1)
})

test('visual-driver：回读不一致重试一次，仍不一致就停且不计成功', async () => {
  const stale = makeDriver({
    onRemote: () => ({ ok: true }),
    lookOverride: (snapshot) => ({ ...snapshot, fields: { ...snapshot.fields, chief: '' } }),
  })
  const failed = await stale.driver.batch({ fields: { chief: '眼红三天。' } })
  assert.match(failed.error, /回读不一致/)
  assert.deepEqual(failed.written, [])
  assert.equal(failed.undo, false)
  assert.equal(stale.calls.look, 3, '初看 + 写后回读 + 500ms 后重试回读')
})

test('visual-driver 整批撤销：逐栏清空并重新截图回读为空；人工改过任一栏拒绝撤销', async () => {
  const f = makeDriver()
  const first = await f.driver.batch({ fields: { chief: '眼红三天。', exam: '结膜充血。' } })
  assert.equal(first.error, '')
  const beforeUndo = f.calls.remote.length
  f.world.fields.chief = '人工改过'
  const refused = await f.driver.batch({ undo: true })
  assert.match(refused.error, /已被修改，已保护人工编辑/)
  assert.equal(f.calls.remote.length, beforeUndo)
  assert.equal(f.world.fields.exam, '结膜充血。')
  f.world.fields.chief = '眼红三天。'
  const undone = await f.driver.batch({ undo: true })
  assert.equal(undone.error, '')
  assert.deepEqual(undone.written, ['exam', 'chief'])
  assert.equal(f.world.fields.chief, '')
  assert.equal(f.world.fields.exam, '')
  assert.equal(undone.undo, false)
  const undoRequests = f.calls.remote.slice(beforeUndo)
  assert.equal(undoRequests.length, 2)
  for (const req of undoRequests) {
    assert.equal(req.clear, true)
    assert.equal(req.text, '')
    assert.equal('chunks' in req, false)
  }
})

test('picker 写入前先把外部窗口置前；置前失败不盲点任何键鼠', async () => {
  const { createPicker } = require('../plugin/lib/picker.cjs')
  const world = { 111: '', 112: '', 113: '', 114: '', 115: '', 116: '' }
  const order = []
  const remote = async (req) => {
    order.push('remote:' + req.op)
    const key = req.field === '主诉' ? '111' : req.field === '现病史' ? '112' : null
    if (req.op === 'fill' && key) world[key] = req.text
    return { ok: true }
  }
  const look = async () => ({
    id: '8062710', name: '门诊病历',
    fields: { chief: world[111], present: world[112], past: '', allergy: '', exam: '', tests: '' },
    points: { chief: [500, 500], present: [500, 520], past: [500, 540], allergy: [500, 560], exam: [500, 580], tests: [500, 600] },
    blocked: false, notice: '',
  })
  const win = { hwnd: '8062710', exe: EXE, app: '门诊病历', title: target.title }
  let foregroundOk = true
  const picker = createPicker({
    remote, look, notify: () => {}, logger: {}, openSimulator: async () => null,
    autoTarget: async () => ({ ok: true, window: win, exePath: EXE }),
    foreground: async (t) => { order.push('foreground:' + t.hwnd); return { ok: foregroundOk } },
    release: () => {},
  })
  const snap = await picker.select({ action: 'auto' })
  assert.equal(snap.source, 'cua')
  order.length = 0
  const res = await picker.batch({ token: snap.token, fields: { chief: '眼红三天。' }, paced: false })
  assert.equal(res.error, '')
  assert.deepEqual(order, ['foreground:8062710', 'remote:fill'])
  order.length = 0
  foregroundOk = false
  await assert.rejects(() => picker.batch({ token: snap.token, fields: { present: '流泪半天。' }, paced: false }), /切到前台/)
  assert.deepEqual(order, ['foreground:8062710'], '置前失败时不得发出任何点击/输入')
})