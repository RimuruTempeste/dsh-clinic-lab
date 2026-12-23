'use strict'
// This function is serialized as a fixed, scoped DSH Computer Use program.
// There is no renderer-provided code, selector, or arbitrary application name.
async function operate(cua, params) {
  const { pid, visit, name, before, after, os } = params
  const apps = await cua.listApps()
  const found = apps.filter((a) =>
    os === 'darwin'
      ? Number(a.pid) === pid
      : /^(?:electron(?:\.exe)?|门诊听记|ClinicLab)$/i.test(a.displayName),
  )
  if (found.length !== 1) throw Error('未找到唯一的仿真客户端，请关闭其他 Electron 测试实例后重试。')
  const app = await cua.getApp(os === 'darwin' ? String(pid) : found[0].identity || found[0].id)
  const wins = (await app.getWindows()).filter((w) => w.title === '眼科门诊医生工作站 · 仿真' && w.isOnScreen)
  if (wins.length !== 1) throw Error('请保持唯一的仿真工作站窗口可见。')
  const win = await app.getWindow(wins[0].windowId)
  async function read() {
    const tree = await win.getAccessibilityTree({ maxElements: 1200, maxDepth: 35 })
    const lines = tree.split('\n')
    const visitIds = [
      ...new Set(
        lines
          .filter((s) => /^\s*- (?:\[[^\]]+\] )?(Text|AXStaticText|StaticText)\b/.test(s))
          .flatMap((s) => s.match(/DEMO-\d{3}/g) || []),
      ),
    ]
    if (
      visitIds.length !== 1 ||
      visitIds[0] !== visit ||
      /^\s*- (?:\[[^\]]+\] )?(?:Dialog|AXSheet)\b/m.test(tree)
    )
      throw Error('无法唯一核对门诊号或窗口有弹框。')
    const fields = []
    for (const line of lines) {
      const m = line.match(/^\s*- \[([^\]]+)\] (?:Edit|AXTextArea|AXTextField)\b/)
      if (!m || !line.includes('valueWritable=true') || /\bdisabled\b/.test(line)) continue
      const title = line.match(/ ("(?:[^"\\]|\\.)*") (?:= |value=)/)
      const desc = line.match(/description=("(?:[^"\\]|\\.)*")/)
      if (![title, desc].some((prop) => prop && JSON.parse(prop[1]) === name)) continue
      const value = line.match(/(?: = | value=)("(?:[^"\\]|\\.)*")/)
      if (value) fields.push({ id: m[1], value: JSON.parse(value[1]).replace(/\r\n/g, '\n') })
    }
    if (fields.length !== 1) throw Error('无法唯一识别可写的「' + name + '」控件。')
    return fields[0]
  }
  const field = await read()
  if (field.value !== before) throw Error('控件内容发生变化，已停止。')
  if (after !== null) {
    await win.setValue(field.id, after)
    if ((await read()).value !== after) throw Error('辅助功能回读不一致，请人工核对。')
  }
  return true
}
function buildCode(params) {
  return (
    'await (async () => {try { await (' +
    operate.toString() +
    ')(cua, ' +
    JSON.stringify(params) +
    '); inspect("CLINIC_OK") } catch (err) {inspect("CLINIC_FAIL_"+encodeURIComponent(String(err.message||err)))}})()'
  )
}
async function viaHarness(ctx, agent, params, signal, connection) {
  if (!ctx.get('tools')?.get('cua_run_code', agent))
    throw Error('请在 DSH 标准模式启用自动电脑操作，再重新打开 /clinic。')
  const status = await ctx.get('cuaAccess')?.systemStatus()
  if (status?.platform === 'darwin' && (!status.accessibility || !status.screenRecording))
    throw Error('DSH 缺少辅助功能或屏幕录制权限。可在助手设置中改用仿真前端。')
  if (status?.platform === 'windows' && status.sessionLocked) throw Error('请先解锁 Windows 桌面。')
  const code = buildCode(params)
  if (!connection || !status) throw Error('无法确认 DSH 独立服务或系统权限。')
  const text = await connection().run(code, '在仿真工作站核对门诊号和' + params.name + '，填写后回读', signal)
  if (!text.includes('CLINIC_OK')) {
    const why = text.match(/CLINIC_FAIL_([%a-zA-Z0-9._~-]+)/)
    throw Error(why ? decodeURIComponent(why[1]) : 'DSH 控件核对未完成，请查看 DSH 授权或改用前端模式。')
  }
  return true
}
module.exports = { buildCode, viaHarness, operate }
