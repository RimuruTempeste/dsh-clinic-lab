'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createVisualDriver } = require('../plugin/lib/visual-driver.cjs')
const KEYS = ['chief', 'present', 'past', 'allergy', 'exam', 'tests']
const target = { exe: 'C:\\clinic.exe', appName: 'clinic', hwnd: '111', title: '门诊病历' }
const noWait = async () => {}
const keyOf = (world, point) =>
  KEYS.find((k) => world.points[k] && world.points[k][0] === point[0] && world.points[k][1] === point[1])

function make({ fields = {}, points, blocked = false, notice = '', onRemote, onLook, wait = noWait } = {}) {
  const world = {
    fields: { chief: '', present: '', past: '', allergy: '', exam: '', tests: '', ...fields },
    points: points || Object.fromEntries(KEYS.map((k, i) => [k, [400, 100 + i * 100]])),
    blocked,
    notice,
    id: '',
    name: '张三',
  }
  const calls = { remote: [], notify: [], look: 0 }
  const snap = () => ({
    id: world.id, name: world.name, blocked: world.blocked, notice: world.notice,
    fields: { ...world.fields }, points: { ...world.points },
  })
  let driver
  driver = createVisualDriver({
    target,
    notify: (n) => calls.notify.push(n),
    look: async () => { calls.look++; return onLook ? onLook(snap(), world, calls) : snap() },
    remote: async (args) => {
      calls.remote.push(args)
      if (onRemote) return onRemote(args, world, calls)
      if (args.op === 'fill') {
        const key = keyOf(world, args.point)
        if (key) world.fields[key] = args.text
      }
      return { ok: true }
    },
    wait,
  })
  return { driver, world, calls }
}

test('查看窗口返回当前各栏、坐标、姓名与是否可撤销', async () => {
  const f = make({ fields: { past: '已有' }, blocked: true, notice: '有弹框' })
  f.world.id = 'A-01'
  const state = await f.driver.inspect()
  assert.deepEqual(state, {
    id: 'A-01', name: '张三', fields: f.world.fields, points: f.world.points,
    blocked: true, notice: '有弹框', undo: false,
  })
})

test('按固定顺序填写空栏、跳过已有原文，视觉回读容错标点后记入撤销', async () => {
  const f = make({
    fields: { past: '已有' },
    onRemote: (args, world) => {
      assert.equal(args.op, 'fill')
      const key = keyOf(world, args.point)
      if (key === 'chief') world.fields.chief = '眼红3天'
      if (key === 'exam') world.fields.exam = '结膜充血'
      return { ok: true }
    },
  })
  const result = await f.driver.batch({ fields: { exam: '结膜充血', chief: '眼红，3 天', past: '新内容' } })
  assert.equal(result.error, '')
  assert.deepEqual(result.written, ['chief', 'exam'])
  assert.deepEqual(result.skipped, ['past'])
  assert.equal(result.undo, true)
  assert.equal(result.snapshot.fields.chief, '眼红3天')
  assert.deepEqual(f.calls.remote, [
    { op: 'fill', target, point: f.world.points.chief, field: '主诉', text: '眼红，3 天', clear: false, system: true },
    { op: 'fill', target, point: f.world.points.exam, field: '体格检查', text: '结膜充血', clear: false, system: true },
  ])
  assert.equal(f.world.fields.past, '已有')
  assert.deepEqual(f.calls.notify.map((n) => n.key), ['chief', 'exam'])
  assert.equal((await f.driver.inspect()).undo, true)
})

test('一栏回读不一致后停止，已写入的栏仍可单独撤销', async () => {
  const f = make({
    onRemote: (args, world) => {
      if (keyOf(world, args.point) === 'chief') world.fields.chief = args.text
      return { ok: true }
    },
  })
  const first = await f.driver.batch({ fields: { chief: 'A', present: 'B' } })
  assert.equal(first.undo, true)
  assert.equal(first.snapshot, null)
  assert.deepEqual(first.written, ['chief'])
  assert.match(first.error, /回读不一致.*现病史/)
  assert.equal(f.calls.remote.length, 2)

  const undo = await f.driver.batch({ undo: true })
  assert.equal(undo.error, '')
  assert.deepEqual(undo.written, ['chief'])
  assert.equal(undo.undo, false)
  assert.equal(f.world.fields.chief, '')
  assert.equal(f.calls.remote.length, 3)
  assert.deepEqual(
    { ...f.calls.remote[2], point: undefined },
    { op: 'fill', target, point: undefined, field: '主诉', text: '', clear: true, system: true },
  )
})

test('文字填错栏：别的栏被改动时立即停止，并指名被误改栏与目标栏', async () => {
  const f = make({
    onRemote: (args, world) => {
      // 视觉点偏了：本该填既往史，文字却进了现病史末尾（真实事故的复现）。
      if (args.field === '既往史') world.fields.present += args.text
      return { ok: true }
    },
  })
  const result = await f.driver.batch({ fields: { past: '体健。' } })
  assert.match(result.error, /回读发现「现病史」也被改动/)
  assert.match(result.error, /已停止/)
  assert.match(result.error, /「现病史」与「既往史」/)
  assert.deepEqual(result.written, [])
  assert.equal(result.undo, false)
  assert.equal(result.snapshot, null)
  assert.equal(f.world.fields.past, '')
  assert.equal(f.world.fields.present, '体健。')
  assert.equal(f.calls.remote.length, 1)
  assert.equal(f.calls.remote[0].field, '既往史')
})

test('误改栏即使目标栏本身回读一致也会被拦下（只改其他栏的情况）', async () => {
  const f = make({
    onRemote: (args, world) => {
      if (args.field === '既往史') world.fields.allergy = '否认药物过敏史。'
      return { ok: true }
    },
  })
  const result = await f.driver.batch({ fields: { past: '体健。' } })
  assert.match(result.error, /回读发现「过敏史」也被改动/)
  assert.match(result.error, /「过敏史」与「既往史」/)
  assert.deepEqual(result.written, [])
  assert.equal(f.calls.look, 3) // 初看、写后回读、等待 500ms 再回读一次
})

test('回读遇到一次慢重绘会重试，仍然不一致才停止且不记录为已写', async () => {
  let hideOnce = true
  const f = make({
    onLook: (snap) => {
      if (hideOnce) { hideOnce = false; return { ...snap, fields: { ...snap.fields, chief: '' } } }
      return snap
    },
    onRemote: (args, world) => { world.fields[keyOf(world, args.point)] = args.text; return { ok: true } },
  })
  const ok = await f.driver.batch({ fields: { chief: '眼红' } })
  assert.equal(ok.error, '')
  assert.deepEqual(ok.written, ['chief'])

  const ignored = make({ onRemote: () => ({ ok: true }) })
  const bad = await ignored.driver.batch({ fields: { chief: '眼红' } })
  assert.match(bad.error, /回读不一致/)
  assert.deepEqual(bad.written, [])
  assert.equal(bad.undo, false)
  assert.equal(bad.snapshot, null)
  assert.equal(ignored.calls.remote.length, 1)
})

test('撤销前核对原文：人工改过就拒绝，不改动窗口', async () => {
  const f = make()
  const ok = await f.driver.batch({ fields: { chief: '眼红', exam: '结膜充血' } })
  assert.equal(ok.error, '')
  assert.equal(f.calls.remote.length, 2)
  f.world.fields.chief = '人工修改'
  const blocked = await f.driver.batch({ undo: true })
  assert.match(blocked.error, /已被修改，已保护人工编辑/)
  assert.deepEqual(blocked.written, [])
  assert.equal(blocked.undo, true)
  assert.equal(f.calls.remote.length, 2)
  assert.equal(f.world.fields.exam, '结膜充血')

  f.world.fields.chief = '眼红'
  const undone = await f.driver.batch({ undo: true })
  assert.equal(undone.error, '')
  assert.deepEqual(undone.written, ['exam', 'chief'])
  assert.equal(undone.undo, false)
  assert.equal(f.world.fields.exam, '')
  assert.equal(f.world.fields.chief, '')
  assert.ok(f.calls.remote.slice(2).every((c) => c.clear === true && c.text === '' && c.system === true))
  assert.match((await f.driver.batch({ undo: true })).error, /没有可撤销的记录/)
})

test('弹框、非法字段、空文本、换行、控制字符和缺失输入栏都在输入前拒绝', async () => {
  const cases = [
    [{ blocked: true, notice: '有弹框，请先处理' }, { chief: '眼红' }, /有弹框，请先处理/],
    [{}, { unknown: 'x' }, /仅能写入已勾选/],
    [{}, null, /仅能写入已勾选/],
    [{}, [], /仅能写入已勾选/],
    [{}, { chief: '   ' }, /请核对字段文本/],
    [{}, { chief: 5 }, /请核对字段文本/],
    [{}, { chief: '第一行\n第二行' }, /含换行/],
    [{}, { chief: 'a\u0001b' }, /请核对字段文本/],
    [{}, { chief: 'a'.repeat(3001) }, /请核对字段文本/],
    [{ fields: { chief: undefined } }, { chief: '眼红' }, /未找到「主诉」输入栏|没有可填写/],
    [{ points: { chief: undefined } }, { chief: '眼红' }, /未能定位「主诉」输入框/],
    [{ fields: { chief: '已有' } }, { chief: '新' }, /没有可填写的空栏/],
    [{ points: { chief: undefined } }, { chief: '眼红' }, /未能定位「主诉」输入框/],
  ]
  for (const [opts, fields, pattern] of cases) {
    const f = make(opts)
    if (opts.points && opts.points.chief === undefined) {
      f.world.points = { ...f.world.points }
      delete f.world.points.chief
    }
    const result = await f.driver.batch({ fields })
    assert.match(result.error, pattern, JSON.stringify(fields))
    assert.equal(f.calls.remote.length, 0, JSON.stringify(fields))
    assert.equal(result.snapshot, null)
  }
})

test('有弹框或没有可用空栏时正常返回跳过与错误信息', async () => {
  const f = make({ blocked: true, notice: '' })
  const blocked = await f.driver.batch({ fields: { chief: '眼红' } })
  assert.match(blocked.error, /弹窗/)
  assert.equal(f.calls.remote.length, 0)
  const empty = make({ fields: { chief: '原文', present: '已有' } })
  const skipped = await empty.driver.batch({ fields: { chief: '新', present: '新' } })
  assert.deepEqual(skipped.skipped, ['chief', 'present'])
  assert.match(skipped.error, /没有可填写的空栏/)
})

test('填写后出现弹框会停止并提示核对最后一栏', async () => {
  const f = make({
    onRemote: (args, world) => { world.fields[keyOf(world, args.point)] = args.text; world.blocked = true; world.notice = '保存弹框'; return { ok: true } },
  })
  const result = await f.driver.batch({ fields: { chief: '眼红' } })
  assert.match(result.error, /保存弹框/)
  assert.deepEqual(result.written, [])
  assert.equal(result.undo, false)
})

test('填写过程中取消：尚未发出的栏不点，保留已写入记录的撤销信息', async () => {
  let count = 0
  let driver
  const f = make({
    wait: async () => { if (++count === 2) driver.cancel() },
  })
  driver = f.driver
  const result = await driver.batch({ fields: { chief: '眼红', present: '痒' } })
  assert.match(result.error, /已停止/)
  assert.deepEqual(result.written, ['chief'])
  assert.equal(f.calls.remote.length, 1)
  assert.equal(result.undo, true)
  assert.equal((await driver.inspect()).undo, true)
})

test('清空记录后不能撤销，且清空只在空闲时生效', async () => {
  const f = make()
  await f.driver.batch({ fields: { chief: '眼红' } })
  f.driver.clear()
  assert.equal((await f.driver.inspect()).undo, false)
  const result = await f.driver.batch({ undo: true })
  assert.match(result.error, /没有可撤销的记录/)
  assert.equal(f.calls.remote.length, 1)
})

test('分批填写后撤销只撤回最后一批，之前的记录仍可撤销', async () => {
  const f = make()
  assert.equal((await f.driver.batch({ fields: { chief: '眼红' } })).error, '')
  assert.equal((await f.driver.batch({ fields: { present: '痒' } })).error, '')
  const undo2 = await f.driver.batch({ undo: true })
  assert.equal(undo2.error, '')
  assert.deepEqual(undo2.written, ['present'])
  assert.equal(undo2.undo, true)
  assert.equal(f.world.fields.present, '')
  assert.equal(f.world.fields.chief, '眼红')
  const undo1 = await f.driver.batch({ undo: true })
  assert.equal(undo1.error, '')
  assert.deepEqual(undo1.written, ['chief'])
  assert.equal(undo1.undo, false)
  assert.equal(f.world.fields.chief, '')
})
