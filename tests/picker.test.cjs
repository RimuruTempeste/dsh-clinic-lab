'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createPicker } = require('../plugin/lib/picker.cjs')
const KEYS = ['chief', 'present', 'past', 'allergy', 'exam', 'tests']
const rows = [
  { hwnd: 101, pid: 9, width: 800, height: 600, title: '病历客户端', app: 'clinic', exe: 'C:\\clinic.exe' },
  { hwnd: 102, pid: 10, width: 900, height: 700, title: '浏览器 - Edge', app: 'msedge', exe: 'C:\\msedge.exe' },
  { hwnd: 103, pid: 42, width: 500, height: 800, title: '门诊听记 · 仿真助手', app: 'electron', exe: 'C:\\electron.exe' },
  { hwnd: 104, pid: 43, width: 500, height: 800, title: '另一应用', app: 'electron', exe: 'C:\\electron.exe' },
  { hwnd: 105, pid: 44, width: 500, height: 800, title: '门诊听记 旧窗口', app: 'electron', exe: 'C:\\electron.exe' },
]

function make(opts = {}) {
  const calls = { remote: [], notify: [], release: 0, look: [], capture: [], warns: [] }
  const world = {
    fields: { chief: '', present: '', past: '', allergy: '', exam: '', tests: '', ...(opts.fields || {}) },
    points: Object.fromEntries(KEYS.map((k, i) => [k, [100 + i * 20, 200]])),
    blocked: false,
    notice: '',
    id: '',
    name: '张三',
  }
  let rowsNow = opts.rows === undefined ? rows : opts.rows
  const sim = { id: 'DEMO-001', name: '模拟甲', fields: Object.fromEntries(KEYS.map((k) => [k, ''])), blocked: false }
  const simScripts = []
  const web = {
    isDestroyed: () => false,
    getURL: () => 'file:///simulator/index.html',
    executeJavaScript: async (js) => {
      simScripts.push(js)
      const end = js.lastIndexOf(')}}catch')
      const start = js.lastIndexOf(')(', end)
      const args = JSON.parse(js.slice(start + 2, end))
      if (args.mode === 'observe')
        return { data: { id: sim.id, name: sim.name, fields: { ...sim.fields }, blocked: sim.blocked } }
      if (args.mode === 'edit') {
        if (sim.fields[args.key] !== args.before) return { error: '原文发生变化，停止操作' }
        sim.fields[args.key] = args.after
      }
      return { data: true }
    },
  }
  const picker = createPicker({
    openSimulator: async () => web,
    listWindows: async () => rowsNow,
    capture: opts.capture ?? (async (list) => {
      calls.capture.push(list)
      return list.map(() => ({ image: 'data:image/jpeg;base64,AA==', icon: '' }))
    }),
    look: async (target) => {
      calls.look.push(target)
      if (opts.look) return opts.look(target, world, calls)
      return {
        id: world.id, name: world.name, blocked: world.blocked, notice: world.notice,
        fields: { ...world.fields }, points: { ...world.points },
      }
    },
    remote: async (args) => {
      calls.remote.push(args)
      if (opts.remote) return opts.remote(args, world, calls)
      if (args.op === 'fill') {
        const key = KEYS.find((k) => world.points[k][0] === args.point[0] && world.points[k][1] === args.point[1])
        if (key) world.fields[key] = args.text
      }
      return { ok: true }
    },
    release: () => { calls.release++ },
    notify: (info) => calls.notify.push(info),
    ownPids: [42],
    logger: { warn: (...a) => calls.warns.push(a.join(' ')) },
    wait: async () => {},
  })
  return { picker, calls, world, web, sim, simScripts, setRows: (r) => { rowsNow = r } }
}

test('窗口列表是一张平铺卡片列表：过滤自身与听记窗口，带缩略图，不要求先选应用', async () => {
  const f = make()
  const list = await f.picker.select({ action: 'list' })
  assert.deepEqual(list.titles, ['病历客户端', '浏览器 - Edge', '另一应用'])
  assert.deepEqual(list.ids, ['101', '102', '104'])
  assert.equal(list.current, '')
  assert.equal(list.thumbs.length, 3)
  assert.match(list.thumbs[0].image, /^data:image\/jpeg;base64,/)
  assert.deepEqual(f.calls.capture[0], [
    { windowId: '101', title: '病历客户端' },
    { windowId: '102', title: '浏览器 - Edge' },
    { windowId: '104', title: '另一应用' },
  ])
  assert.equal(f.calls.look.length, 0)
})

test('缩略图失败不阻塞选择窗口，只是没有预览', async () => {
  const f = make({ capture: async () => { throw Error('capture failed') } })
  const list = await f.picker.select({ action: 'list' })
  assert.equal(list.titles.length, 3)
  assert.deepEqual(list.thumbs, [null, null, null])
  assert.match(f.calls.warns[0], /capture failed/)
})

test('没有可见窗口时提示先显示窗口', async () => {
  const f = make({ rows: [] })
  await assert.rejects(f.picker.select({ action: 'list' }), /没有可见的窗口/)
  assert.equal(f.calls.release, 1)
})

test('点选卡片直接查看该窗口画面并建立连接，不发“列应用”之类的请求', async () => {
  const f = make()
  await f.picker.select({ action: 'list' })
  const bound = await f.picker.select({ action: 'bind', index: 1 })
  assert.equal(f.calls.look.length, 1)
  assert.deepEqual(f.calls.look[0], { exe: 'C:\\msedge.exe', appName: 'msedge', hwnd: '102', title: '浏览器 - Edge' })
  assert.equal(bound.source, 'cua')
  assert.equal(bound.title, '浏览器 - Edge')
  assert.equal(bound.name, '张三')
  assert.equal(bound.id, '')
  assert.deepEqual(bound.fields, f.world.fields)
  assert.deepEqual(bound.points, f.world.points)
  assert.equal(bound.token, 2)
  assert.equal(f.calls.remote.length, 0)
  assert.equal(f.calls.release, 0)
  assert.equal(await f.picker.inspect(), bound)
  assert.equal(f.calls.look.length, 1)
  assert.deepEqual(f.calls.notify, [])
})

test('再次打开窗口列表会预选当前窗口；失效的卡片索引被拒绝', async () => {
  const f = make()
  await f.picker.select({ action: 'list' })
  await f.picker.select({ action: 'bind', index: 0 })
  const list = await f.picker.select({ action: 'list' })
  assert.equal(list.current, '101')
  await assert.rejects(f.picker.select({ action: 'bind', index: 9 }), /请先选择病历窗口/)
  await assert.rejects(f.picker.select({ action: 'unknown' }), /未知的病历操作/)
})

test('没有门诊号也能填写和撤销：按画面坐标操作并更新回读缓存', async () => {
  const f = make()
  await f.picker.select({ action: 'list' })
  const bound = await f.picker.select({ action: 'bind', index: 0 })
  const out = await f.picker.batch({ token: bound.token, visit: '', fields: { chief: '眼红 3 天' } })
  assert.equal(out.error, '')
  assert.deepEqual(out.written, ['chief'])
  assert.equal(out.undo, true)
  assert.deepEqual(f.calls.remote[0], {
    op: 'fill', target: { exe: 'C:\\clinic.exe', appName: 'clinic', hwnd: '101', title: '病历客户端' },
    point: [100, 200], field: '主诉', text: '眼红 3 天', clear: false, system: true,
  })
  assert.deepEqual(f.calls.notify.map((n) => n.key), ['chief'])
  let state = await f.picker.inspect()
  assert.equal(state.fields.chief, '眼红 3 天')
  assert.equal(state.undo, true)
  assert.equal(state.token, bound.token)
  assert.equal(state.source, 'cua')

  const undone = await f.picker.batch({ token: bound.token, visit: '', undo: true })
  assert.equal(undone.error, '')
  assert.deepEqual(undone.written, ['chief'])
  assert.equal(undone.undo, false)
  state = await f.picker.inspect()
  assert.equal(state.fields.chief, '')
  assert.equal(state.undo, false)
  assert.equal(f.calls.release, 0)
  assert.equal(f.calls.remote.length, 2)
})

test('旧 token 或没有选中窗口时拒绝填写', async () => {
  const fresh = make()
  await assert.rejects(fresh.picker.batch({ token: 1, visit: '', fields: {} }), /目标已变化/)
  const f = make()
  await f.picker.select({ action: 'list' })
  const bound = await f.picker.select({ action: 'bind', index: 0 })
  await assert.rejects(f.picker.batch({ token: bound.token + 1, visit: '', fields: { chief: 'x' } }), /目标已变化/)
  assert.equal(f.calls.remote.length, 0)
})

test('填写中断时保留已写栏的缓存并释放连接', async () => {
  const f = make({
    remote: (args, world) => {
      if (args.point[0] === 100) world.fields.chief = 'A'
      return { ok: true }
    },
  })
  await f.picker.select({ action: 'list' })
  const bound = await f.picker.select({ action: 'bind', index: 0 })
  const out = await f.picker.batch({ token: bound.token, visit: '', fields: { chief: 'A', present: 'B' } })
  assert.match(out.error, /回读不一致/)
  assert.deepEqual(out.written, ['chief'])
  assert.equal(out.undo, true)
  assert.equal(f.calls.release, 1)
  const state = await f.picker.inspect()
  assert.equal(state.fields.chief, 'A')
  assert.equal(state.undo, true)
})

test('重新查看画面只更新同一连接的缓存，不写入', async () => {
  const f = make()
  await f.picker.select({ action: 'list' })
  await assert.rejects(f.picker.select({ action: 'refresh' }), /请先选择外部窗口/)
  const bound = await f.picker.select({ action: 'bind', index: 0 })
  f.world.fields.past = '追加的原文'
  f.world.name = '李四'
  const fresh = await f.picker.select({ action: 'refresh' })
  assert.equal(f.calls.look.length, 2)
  assert.equal(fresh.token, bound.token)
  assert.equal(fresh.name, '李四')
  assert.equal(fresh.fields.past, '追加的原文')
  assert.equal(f.calls.remote.length, 0)
})

test('取消选窗口不会断开已选窗口的连接；断开窗口会释放连接并使旧 token 失效', async () => {
  const f = make()
  f.picker.cancelSelection()
  assert.equal(f.calls.release, 1)
  await f.picker.select({ action: 'list' })
  const bound = await f.picker.select({ action: 'bind', index: 0 })
  f.picker.cancelSelection()
  assert.equal(f.calls.release, 1)
  const off = await f.picker.select({ action: 'detach' })
  assert.equal(off.source, 'none')
  assert.equal(off.id, '')
  assert.deepEqual(off.fields, {})
  assert.equal(f.calls.release, 2)
  assert.ok(off.token > bound.token)
  assert.equal((await f.picker.inspect()).source, 'none')
  await assert.rejects(f.picker.batch({ token: bound.token, visit: '', fields: { chief: 'x' } }), /目标已变化/)
})

test('内置模拟病历仍可在离线模式下打开、识别和填写', async () => {
  const f = make()
  const bound = await f.picker.select({ action: 'simulator' })
  assert.equal(bound.source, 'dom')
  assert.equal(bound.title, '内置模拟病历')
  assert.equal(bound.id, 'DEMO-001')
  assert.equal(bound.name, '模拟甲')
  assert.ok(bound.token > 0)
  assert.equal(f.calls.remote.length, 0)
  assert.equal(f.calls.look.length, 0)
  assert.ok(f.simScripts.some((js) => js.includes('"mode":"observe"')))
  f.sim.fields.present = '已有原文'
  const out = await f.picker.batch({ token: bound.token, visit: 'DEMO-001', fields: { chief: '眼红', present: '其它' } })
  assert.equal(out.error, '')
  assert.deepEqual(out.written, ['chief'])
  assert.deepEqual(out.skipped, ['present'])
  assert.equal(f.sim.fields.chief, '眼红')
  assert.equal(f.sim.fields.present, '已有原文')
})
