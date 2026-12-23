'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { operate, buildCode, viaHarness } = require('../plugin/lib/cua.cjs')
const { createDriver } = require('../plugin/lib/controls.cjs')
const params = { pid: 35, visit: 'DEMO-001', name: '主诉', before: '', after: '双眼视物模糊。', os: 'win32' }
function fixture({
  mac = false,
  duplicate = false,
  visit = 'DEMO-001',
  changed = false,
  ignore = false,
  modal = false,
} = {}) {
  let value = changed ? '已有原文' : '',
    calls = 0
  const win = {
    getAccessibilityTree() {
      const text = mac ? '- AXStaticText = "' + visit + '"' : '- [1/2] Text "' + visit + '"'
      const control = mac
        ? '- [17] AXTextArea valueWritable=true selectionWritable=true "主诉" ' +
          (value ? '= ' : 'value=') +
          JSON.stringify(value)
        : '- [1/3] Edit valueWritable=true "主诉" = ' + JSON.stringify(value) + ' patterns=["Value","Text"]'
      return [text, control, duplicate ? control : '', modal ? '- AXSheet' : ''].join('\n')
    },
    setValue(key, v) {
      calls++
      assert.equal(key, mac ? '17' : '1/3')
      if (!ignore) value = v
    },
  }
  const app = {
    getWindows: () => [{ title: '眼科门诊医生工作站 · 仿真', windowId: 'demo', isOnScreen: true }],
    getWindow: () => win,
  }
  return {
    listApps: () => [{ pid: 35, id: 'app', displayName: 'Electron' }],
    getApp: (id) => {
      assert.equal(id, mac ? '35' : 'app')
      return app
    },
    calls: () => calls,
    text: () => value,
  }
}
for (const os of ['darwin', 'win32'])
  test('模拟辅助功能树填写并回读 ' + os, async () => {
    const f = fixture({ mac: os === 'darwin' })
    await operate(f, { ...params, os })
    assert.equal(f.text(), params.after)
    await operate(f, { ...params, os, before: params.after, after: '' })
    assert.equal(f.text(), '')
  })
test('重复字段、患者不匹配、弹框、已有文字均拒绝操作', async () => {
  for (const options of [{ duplicate: true }, { visit: 'DEMO-002' }, { changed: true }, { modal: true }]) {
    const f = fixture(options)
    await assert.rejects(operate(f, params))
    assert.equal(f.calls(), 0)
  }
})
test('控件未实际接收文本时不会误报成功', async () => {
  await assert.rejects(operate(fixture({ ignore: true }), params), /回读/)
})
test('固定程序只把转写当文本', async () => {
  const f = fixture(),
    after = '"\\\n); inspect("别执行") //',
    messages = []
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  await new AsyncFunction('cua', 'inspect', buildCode({ ...params, after }))(f, (v) => messages.push(v))
  assert.equal(f.text(), after)
  assert.deepEqual(messages, ['CLINIC_OK'])
})
test('DSH 系统缺少权限时不发工具调用', async () => {
  const ctx = {
    get: (key) =>
      ({
        tools: { get: () => true },
        cuaAccess: {
          systemStatus: () => ({ platform: 'darwin', accessibility: false, screenRecording: false }),
        },
      })[key],
  }
  await assert.rejects(viaHarness(ctx, {}, params, new AbortController().signal), /权限/)
})
test('插件不允许未声明的自动填入字段、错误的门诊号', async () => {
  let count = 0
  const d = createDriver(
    {
      isDestroyed: () => false,
      getURL: () => '/simulator/index.html',
      executeJavaScript: async () => ({ data: { id: params.visit, fields: {} } }),
    },
    () => {
      count++
    },
    () => {},
  )
  const result = await d.batch({ visit: params.visit, mode: 'cua', fields: { diagnosis: '拒绝自动填写' } })
  assert.match(result.error, /仅能写入/)
  assert.equal(count, 0)
  await assert.rejects(d.batch({ visit: 'REAL', mode: 'dom', fields: {} }), /门诊号/)
})
test('DSH 只注册本地启动命令，误把文字写在命令后面时拒绝执行', async () => {
  const plugin = await import('../index.js')
  let command
  plugin.apply({ commands: { register: (v) => (command = v) }, effect: () => {} })
  assert.equal(command.name, 'clinic')
  assert.equal((await command.handler({ agent: {}, rawInput: '无关内容' })).kind, 'error')
})
test('查书口令不写成主诉，撤销口令只用于呈现确认', () => {
  const { extract } = require('../plugin/lib/speech.cjs')
  const { requestOf } = require('../plugin/lib/requests.cjs')
  const t = { role: '医生', text: '帮我查一下参考书里关于眼痛的描述。' }
  assert.deepEqual(requestOf(t), { action: 'search', query: '眼痛' })
  assert.equal(extract(t.text).fields.chief, '')
  assert.equal(requestOf({ role: '患者', text: '助手撤销上次填写' }), null)
  assert.deepEqual(requestOf({ role: '医生', text: '助手，撤销刚才的填写。' }), { action: 'undo' })
})
test('独立电脑操作始终隔离桌面会话，不能从浮窗向会话写入工具事件', async () => {
  const ctx = {
    get(k) {
      if (k === 'tools')
        return {
          get: () => true,
          execute() {
            assert.fail('不能执行会话工具')
          },
        }
      if (k === 'cuaAccess') return { systemStatus: () => ({ platform: 'windows', sessionLocked: false }) }
    },
  }
  let runs = 0
  const provider = () => ({
    run: async (code) => {
      runs++
      assert.ok(code.includes('DEMO-001'))
      return 'CLINIC_OK'
    },
  })
  const agent = {
    runMaintenance() {
      assert.fail('不能使用对话执行工具')
    },
  }
  const sig = new AbortController().signal
  assert.equal(await viaHarness(ctx, agent, params, sig, provider), true)
  await assert.rejects(viaHarness(ctx, agent, params, sig), /独立服务/)
  assert.equal(runs, 1)
})
