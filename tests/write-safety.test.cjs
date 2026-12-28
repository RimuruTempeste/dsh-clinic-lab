'use strict'

// Owner F：验收 5/6 + 契约 §1.3/§4 礼让中断/撤销保护。
// 两条驱动路径都测：
//  1) createDriver(null, remote) 的 legacy 兼容路径（假 remote，不启动 Electron）；
//  2) createWriter(web, notify) 现代仿真页路径：用 node:vm + 极简假 DOM 执行真实 pageWriter，
//     覆盖“已有值 skipped / 人工修改整批拒绝原句 / Esc 切片停止”。
// D 的纯整理函数（speech.extract）一并断言 uncertain/家属标记。
const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const controls = require('../plugin/lib/controls.cjs')
const { extract } = require('../plugin/lib/speech.cjs')

const SIX_KEYS = ['chief', 'present', 'past', 'allergy', 'exam', 'tests']

function fakeRemote(initialFields = {}, hooks = {}) {
  const remote = async (mode, args) => {
    remote.calls.push({ mode, args })
    if (mode === 'inspect') {
      const fields = Object.fromEntries(SIX_KEYS.map((k) => [k, remote.state.fields[k] ?? '']))
      return { id: 'DEMO-001', name: '模拟甲', blocked: false, fields }
    }
    if (mode === 'edit') {
      if (hooks.editImpl) return hooks.editImpl(args, remote)
      remote.state.fields[args.key] = args.after
      return true
    }
    return true
  }
  remote.calls = []
  remote.state = { id: 'DEMO-001', fields: { ...initialFields } }
  return remote
}

test('legacy 驱动：已有内容的栏跳过不覆盖（skipped），只写空栏', async () => {
  const remote = fakeRemote({ chief: '工作站已有主诉' })
  const driver = controls.createDriver(null, remote, () => {})
  const result = await driver.batch({
    visit: 'DEMO-001',
    fields: { chief: '新的主诉内容', present: '现病史内容' },
  })
  assert.deepEqual(result.skipped, ['chief'], '已有值栏应进入 skipped')
  assert.deepEqual(result.written, ['present'])
  assert.ok(!remote.calls.some((c) => c.mode === 'edit' && c.args.key === 'chief'), '已有内容栏不得发起写入')
  assert.equal(remote.state.fields.chief, '工作站已有主诉', '已有内容必须原样保留')
})

test('legacy 驱动：开始前 cancel 立即结束，不再发起写入', async () => {
  const remote = fakeRemote({})
  const driver = controls.createDriver(null, remote, () => {})
  const p = driver.batch({ visit: 'DEMO-001', fields: { chief: '甲', present: '乙', past: '丙' } })
  driver.cancel()
  const result = await p
  assert.ok(result.error || result.written.length === 0, '取消后不应有成功写入：' + JSON.stringify(result))
  assert.equal(remote.calls.filter((c) => c.mode === 'edit').length, 0)
})

/* ---------- 现代 createWriter + vm 假 DOM ---------- */

function makeFakeWeb() {
  const sandbox = {}
  vm.createContext(sandbox)
  sandbox.HTMLTextAreaElement = class HTMLTextAreaElement {}
  sandbox.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type
      this.detail = init?.detail
    }
  }
  sandbox.PointerEvent = class PointerEvent {
    constructor(type, init) {
      this.type = type
      Object.assign(this, init)
    }
  }
  sandbox.MouseEvent = class MouseEvent {
    constructor(type, init) {
      this.type = type
      Object.assign(this, init)
    }
  }
  sandbox.setTimeout = setTimeout
  sandbox.clearTimeout = clearTimeout
  sandbox.window = { matchMedia: () => ({ matches: false }), dispatchEvent: () => true, devicePixelRatio: 1 }

  const execCommands = []
  const makeBox = () => {
    const el = new sandbox.HTMLTextAreaElement()
    el.value = ''
    el.disabled = false
    el.readOnly = false
    el.isConnected = true
    el.placeholder = ''
    el._sel = [0, 0]
    el.classList = { add() {}, remove() {}, toggle() {}, contains() { return false } }
    el.getClientRects = () => [{}]
    el.scrollIntoView = () => {}
    el.focus = () => {
      sandbox.document.activeElement = el
    }
    el.select = () => {}
    el.setSelectionRange = (a, b) => {
      el._sel = [a, b]
    }
    el.getBoundingClientRect = () => ({ left: 120, top: 120, width: 160, height: 44 })
    el.dispatchEvent = () => true
    el.animate = () => {}
    return el
  }
  const boxes = Object.fromEntries(SIX_KEYS.map((k) => [k, makeBox()]))
  const visitId = { textContent: 'DEMO-001' }
  const patient = { value: 'DEMO-001' }
  const name = { textContent: '模拟甲' }
  const writeStatus = { textContent: '' }
  sandbox.document = {
    activeElement: null,
    getElementById: (id) => boxes[id] || (id === 'visitId' ? visitId : id === 'patient' ? patient : id === 'name' ? name : id === 'writeStatus' ? writeStatus : null),
    querySelector: () => null,
    execCommand: (cmd, _ui, val) => {
      execCommands.push({ cmd, val })
      const el = sandbox.document.activeElement
      if (!el) return false
      if (cmd === 'insertText') {
        el.value += val
        return true
      }
      if (cmd === 'delete') {
        const [a, b] = el._sel
        el.value = el.value.slice(0, a) + el.value.slice(b)
        return true
      }
      return false
    },
  }

  const payloadModes = []
  const web = {
    isDestroyed: () => false,
    getURL: () => 'file:///E:/clinic/simulator/index.html',
    sendInputEvent() {},
    execCommands,
    payloadModes,
    boxes,
    async executeJavaScript(js) {
      const result = vm.runInNewContext(js, sandbox)
      // 记录 pageWriter 模式（从序列化 payload 中提取，供测试断言调用顺序）。
      const m = js.match(/"mode":"([a-zA-Z]+)"/)
      if (m) payloadModes.push(m[1])
      return result
    },
  }
  return { web, boxes, sandbox }
}

test('现代写入：已有值栏 skipped 不覆盖，空栏逐字写入并回读', async () => {
  const { web, boxes } = makeFakeWeb()
  boxes.chief.value = '工作站已有主诉'
  const driver = controls.createWriter(web, () => {}, { wait: async () => {}, rng: () => 0.5 })
  const result = await driver.batch({
    visit: 'DEMO-001',
    fields: { chief: '新主诉', present: '现病史内容' },
  })
  assert.deepEqual(result.skipped, ['chief'], JSON.stringify(result))
  assert.deepEqual(result.written, ['present'], JSON.stringify(result))
  assert.equal(boxes.chief.value, '工作站已有主诉')
  assert.equal(boxes.present.value, '现病史内容')
  assert.ok(!web.payloadModes.includes('clearPrefix'))
})

test('现代写入：人工改过已写栏后整批拒绝，返回契约人话原句且不清空', async () => {
  const { web, boxes } = makeFakeWeb()
  const driver = controls.createWriter(web, () => {}, { wait: async () => {}, rng: () => 0.5 })
  const first = await driver.batch({ visit: 'DEMO-001', fields: { chief: '助手写入的主诉' } })
  assert.deepEqual(first.written, ['chief'], JSON.stringify(first))

  boxes.chief.value = '医生手动修改后的主诉'
  const undo = await driver.batch({ visit: 'DEMO-001', undo: true })
  assert.ok(undo.error, '撤销应被拒绝')
  assert.match(
    undo.error,
    /写入后内容有改动[，,].*已保护人工修改[，,].*不能整批撤销/,
    '应对齐契约原句，实际：' + undo.error,
  )
  assert.equal(boxes.chief.value, '医生手动修改后的主诉', '人工修改必须保留')
  assert.ok(!web.execCommands.some((c) => c.cmd === 'delete'), '整批拒绝时不得执行删除/清空')
})

test('现代写入：开始前 stop 立即停止，不产生写入', async () => {
  const { web } = makeFakeWeb()
  const driver = controls.createWriter(web, () => {}, { wait: async () => {}, rng: () => 0.5 })
  const p = driver.batch({ visit: 'DEMO-001', fields: { chief: '甲', present: '乙', past: '丙' } })
  driver.stop()
  const result = await p
  assert.equal(result.stopped, true)
  assert.deepEqual(result.written, [])
  assert.ok(!web.payloadModes.includes('insert'))
})

test('现代写入：块间 stop 后当前栏收尾，不继续写后续栏', async () => {
  const { web } = makeFakeWeb()
  let driver
  const origExec = web.executeJavaScript.bind(web)
  web.executeJavaScript = async (js) => {
    const m = js.match(/"mode":"insert"/)
    const keyM = js.match(/"key":"([a-z]+)"/)
    if (m && keyM && keyM[1] === 'chief' && driver) driver.stop()
    return origExec(js)
  }
  driver = controls.createWriter(web, () => {}, { wait: async () => {}, rng: () => 0.5 })
  const result = await driver.batch({
    visit: 'DEMO-001',
    fields: { chief: '主诉内容', present: '现病史', past: '既往史' },
  })
  assert.ok(result.stopped || result.error, '停止后应带 stopped/error 返回')
  const insertedKeys = []
  for (const mode of web.payloadModes) if (mode === 'insert') insertedKeys.push(mode)
  assert.ok(web.payloadModes.filter((m) => m === 'insert').length <= 1, 'stop 后不得继续插入后续栏')
  assert.ok(!web.payloadModes.includes('clearPrefix'))
})

test('Esc 200ms 内可见停止：真实计时器下 stop 到 batch 结算 <200ms', async () => {
  const { web } = makeFakeWeb()
  // 不注入 wait，使用 controls 默认 50ms 切片等待。
  const driver = controls.createWriter(web, () => {}, { rng: () => 0.5 })
  const p = driver.batch({ visit: 'DEMO-001', fields: { chief: '甲'.repeat(40), present: '乙'.repeat(40) } })
  await new Promise((r) => setTimeout(r, 30))
  const t0 = Date.now()
  driver.stop()
  const result = await p
  const elapsed = Date.now() - t0
  assert.ok(result.stopped || result.error, '应返回停止状态')
  assert.ok(elapsed < 200, `stop 后 ${elapsed}ms 才结算，超过契约 200ms`)
})

test('家属转述不自动写入：家属发言只进待核对，来源不得挂到六栏', () => {
  const r = extract('家属：我右眼痛了三天。')
  assert.equal(r.fields.chief, '', '家属转述不得自动进入主诉')
  assert.ok((r.pending || []).some((p) => p.kind === '家属' || /家属/.test(p.reason || '')), '家属发言应进入 pending 并带家属标记')
  const familySources = Object.values(r.sources || {}).flat().filter((s) => s.role === '家属')
  assert.equal(familySources.length, 0, '六栏来源中不得出现家属发言')
})

test('未区分说话人来源的栏必须带 uncertain 标记（契约 §1.3，D 待落地）', () => {
  const r = extract('右眼痛三天。')
  const written = Object.entries(r.fields || {}).filter(([, v]) => v && String(v).trim())
  assert.ok(written.length > 0, '样例应能整理出至少一栏，否则本测试无意义（管线是否回归？）')
  for (const [key, value] of written) {
    const roles = (r.sources?.[key] || []).map((s) => s.role)
    if (!roles.includes('未区分')) continue
    const marked =
      r.uncertain?.[key] === true ||
      r.draft?.uncertain?.[key] === true ||
      (r.pending || []).some((p) => p.kind === '未区分' || /未区分|还没分清|说话人/.test(p.reason || ''))
    assert.ok(marked, `栏 ${key} 含“未区分”来源（${value}），必须在 uncertain 映射或 pending 中标记，默认不写入并标黄（契约 §1.3）`)
  }
})
