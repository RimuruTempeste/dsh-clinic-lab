'use strict'
// Serialized into the isolated DSH profile. Do not capture Node or renderer state.
function parseTree(tree) {
  const normalize = (s) => (s || '').normalize('NFKC').replace(/[\s:*：]/g, '')
  const aliases = {
    chief: ['主诉', '主诉症状', 'chiefComplaint'],
    present: ['现病史', '现病经过', 'presentIllness'],
    past: ['既往史', '既往病史', 'pastHistory'],
    allergy: ['过敏史', '药物过敏史', 'allergyHistory'],
    exam: ['体格检查', '查体', '体检', 'physicalExam'],
    tests: ['辅助检查结果', '辅助检查', '辅助检查报告', 'auxiliaryExam'],
    visit: ['门诊号', '门诊编号', '就诊号', '就诊编号', 'outpatientNo'],
  }
  const match = (s) => Object.keys(aliases).find((k) => aliases[k].includes(normalize(s)))
  // UIA exposes the compact Win32 form's multiline EDITs as text-only Documents.
  // Never generalize the unknown-writability exception to whole pages or rich editors.
  const nativeForm = /^\s*- (?:\[[^\]]+\] )?Window "门诊病历 - Windows 客户端"/.test(tree)
  const nativeIds = { chief: '111', present: '112', past: '113', allergy: '114', exam: '115', tests: '116' }
  const edits = {}, visits = [], nativeKeys = new Set()
  let previous = '', focused = 0, reportedFocus = ''
  for (const line of tree.split('\n')) {
    const node = line.match(/^\s*- (?:\[([^\]]+)\] )?(\w+)\b(.*)$/)
    if (!node) continue
    const [, id, role, props] = node
    if (/^(Dialog|AXSheet|AXDialog|AlertDialog)$/.test(role) || /\b(?:modal=true|AXDialog)\b/.test(props.split('"')[0]))
      throw Error('请先关闭病历弹窗。')
    // Parse strings before matching flags: arbitrary patient text cannot declare focus or a label.
    const values = []
    const meta = props.replace(/"(?:[^"\\]|\\.)*"/g, (s) => {
      values.push(JSON.parse(s))
      return '#' + (values.length - 1)
    })
    const attr = (re) => values[meta.match(re)?.[1]]
    const name = values[meta.split(/ = | value=| patterns=| bounds=/)[0].match(/(?:^|\s)#(\d+)/)?.[1]] || ''
    const value = attr(/(?: = | value=)#(\d+)/)
    const focus = /\bfocused(?:=true)?(?=\s|$)/.test(meta)
    // DSH marks the foreground top-level Window as well as its focused control.
    const rootWindow = role === 'Window' && line.startsWith('- ') && tree.startsWith(line)
    if (focus && !rootWindow) focused++
    if (/^(Text|StaticText|AXStaticText)$/.test(role)) {
      const text = (name || value || '').trim()
      // The compact client publishes GetFocus() on its dedicated status label.
      // Accept only a direct child of its native Window, never text in an editor.
      if (nativeForm && role === 'Text' && /^  - /.test(line) && attr(/\bautomationId=#(\d+)/) === '590' &&
          text.startsWith('正在输入：')) {
        if (reportedFocus) throw Error('客户端焦点状态不唯一。')
        reportedFocus = match(text.slice('正在输入：'.length)) || 'unknown'
        previous = ''
        continue
      }
      const inline = text.match(/^(?:门诊号|门诊编号|就诊号|就诊编号)\s*[:：]?\s*([A-Za-z0-9][\w./-]*)$/)
      if (inline) visits.push(inline[1])
      else if (previous === 'visit' && text) visits.push(text)
      previous = match(text)
      continue
    }
    const automationId = attr(/\bautomationId=#(\d+)/)
    const nativeBox = nativeForm && role === 'Document' && automationId &&
      nativeIds[match(name)] === automationId && /\bselectionWritable=true\b/.test(meta) &&
      /\bvalueWritable=(?:true|unknown)\b/.test(meta) && /\bpatterns=\["Text"\]/.test(props)
    if (nativeBox || /^(Edit|AXTextArea|AXTextField|TextBox)$/.test(role)) {
      const hints = [name, attr(/\bdescription=#(\d+)/), automationId,
        attr(/\bplaceholder=#(\d+)/), attr(/\bhelpText=#(\d+)/)]
      const matches = new Set(hints.map(match).filter(Boolean))
      if (matches.size > 1) throw Error('输入框标签冲突，已停止识别。')
      const key = match(name) || (!name && ([...matches][0] || previous))
      // Chromium UIA can report a single object-replacement character for a
      // blank input. Never strip embedded markers or treat richer documents as empty.
      const emptyEdit = role === 'Edit' && value === '\uFFFC' && /\bvalueWritable=true\b/.test(meta) &&
        /\bpatterns=\[[^\]]*"Value"/.test(props) && /\bselection=(?:\[0,\s*0\]|unavailable\b)/.test(meta)
      // Electron/Chromium also exposes a blank textarea's aria-label as its
      // Value ("主诉" = "主诉"). Only an editable, Value-pattern Edit whose
      // entire value equals its accessible name is treated as empty; real
      // content that merely contains the label stays untouched.
      const labelValue = role === 'Edit' && name !== '' && value === name &&
        /\bvalueWritable=true\b/.test(meta) && /\bpatterns=\[[^\]]*"Value"/.test(props)
      const text = emptyEdit || labelValue ? '' : value?.replace(/\r\n/g, '\n')
      if (nativeBox) nativeKeys.add(key)
      if (key === 'visit') visits.push(text?.trim() || '')
      else if (key) {
        if (Object.hasOwn(edits, key)) throw Error('存在同名病历栏，请只保留一份病历。')
        edits[key] = id && typeof text === 'string' && (nativeBox || /\bvalueWritable=true\b/.test(meta)) &&
          !/\b(?:disabled|password|protected|readOnly=true)\b/i.test(meta)
          ? { id, value: text, focus }
          : null
      }
    }
    previous = ''
  }
  if (visits.length === 1 && !visits[0]) throw Error('门诊号为空。请在模拟表先填 demo001，然后重新识别病历。')
  if (visits.length !== 1 || !/^[A-Za-z0-9][\w./-]{0,63}$/.test(visits[0]))
    throw Error('未识别到唯一门诊号。请显示门诊号标签及编号，空白测试表请先填模拟编号。')
  if (reportedFocus) {
    const current = edits[reportedFocus]
    if (!current || !nativeKeys.has(reportedFocus) || (focused && !current.focus))
      throw Error('客户端焦点状态冲突，请重新定位。')
    if (!focused) {
      current.focus = true
      focused = 1
    }
  }
  const fields = {}
  for (const [key, edit] of Object.entries(edits)) if (edit) fields[key] = edit.value
  if (!Object.keys(fields).length) throw Error('没有可核对的病历输入框。请检查字段标签和辅助功能支持。')
  return { id: visits[0], fields, edits, focused }
}

async function operate(cua, params, parse = parseTree) {
  const { op, target, visit, key, before, after } = params
  const cap = await cua.getCapabilities()
  if (cap.sessionLocked) throw Error('请先解锁桌面。')
  const apps = (await cua.listApps()).filter((a) => a.isRunning)
  if (op === 'apps') return apps.map(({ id, displayName }) => ({ id, name: displayName }))
  const matches = apps.filter((a) => a.id === target.appId)
  if (matches.length !== 1) throw Error('目标应用已关闭或不唯一，请重新选择。')
  const app = await cua.getApp(matches[0].id)
  const windows = async () => (await app.getWindows()).filter((w) =>
    w.isOnScreen && w.title && !w.title.startsWith('门诊听记 · 仿真助手'))
  if (op === 'windows') return (await windows()).map(({ windowId, title }) => ({
    windowId, title, systemInput: cap.systemInput === true,
  }))
  // Edge adds a changing tab count to the caption. Keep the page and profile names exact.
  const stableTitle = (title) => title.replace(/ 和另外 \d+ 个页面(?= - .*Microsoft\u200b? Edge$)/, '')
  const verifyWindow = async () => {
    const found = (await app.getWindows()).filter((w) => w.windowId === target.windowId)
    if (found.length !== 1) throw Error('目标窗口已关闭，请重新选择病历。')
    if (!found[0].isOnScreen) throw Error('目标窗口已隐藏或最小化，请恢复窗口并重新识别。')
    if (stableTitle(found[0].title) !== stableTitle(target.title))
      throw Error('网页或窗口标题已切换，请回到原来的病历页后重新识别。')
  }
  await verifyWindow()
  const win = await app.getWindow(target.windowId)
  async function read() {
    await verifyWindow()
    const tree = await win.getAccessibilityTree({ maxElements: 5000, maxDepth: 65, details: true, showDiff: false })
    if (/^\s*(?:- )?\[(?:tree truncated|truncated|Child list incomplete|One child could not be read)/im.test(tree))
      throw Error('控件树不完整，请收起无关区域再识别。')
    const state = parse(tree)
    if (visit && state.id !== visit) throw Error('门诊号发生变化，已停止。')
    return state
  }
  const state = await read()
  // The isolated profile can change between connections. Select a supported
  // route before dispatch, never retry a refused or uncertain action.
  const system = target.system === true && cap.systemInput === true
  if (op === 'inspect') return { id: state.id, fields: state.fields, clickMode: system ? 'system' : 'window' }
  if (op !== 'edit' || !visit || !Object.hasOwn(state.edits, key)) throw Error('病历栏不可用。')
  const field = (s, expected, focus = false) => {
    const e = s.edits[key]
    if (!e || e.value !== expected) throw Error('病历原文已变化或回读不一致，请人工核对。')
    if (focus && (!e.focus || s.focused !== 1)) throw Error('输入焦点不唯一或已转移，已停止。')
    return e
  }
  field(state, before)
  const check = (result) => {
    if (!result?.dispatched) throw Error('DSH 未能执行操作，请检查前台窗口和键鼠授权。')
  }
  const input = system ? { useSystemInput: true } : {}
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const original = state.edits[key]
  const manual = { needsFocus: original.id }
  let focusedState
  if (params.focusId) {
    // User handoff: read only until this exact control has unique focus.
    const deadline = Date.now() + 10000
    for (;;) {
      const snapshot = await read()
      const candidate = field(snapshot, before)
      if (candidate.id !== params.focusId || snapshot.focused > 1) throw Error('控件或焦点发生变化，已停止。')
      if (candidate.focus) { focusedState = snapshot; break }
      if (Date.now() >= deadline) throw Error('等待输入框焦点超时，未输入本栏。请保持病历可见后重试。')
      await wait(350)
    }
  } else {
    if (params.activate) {
      try {
        check(await app.activate())
      } catch (err) {
        if (/FOREGROUND_DENIED/.test(String(err))) return manual
        throw err
      }
    }
    const ready = field(params.activate ? await read() : state, before)
    check(await win.click(ready.id, input))
    for (let attempt = 0; ; attempt++) {
      const snapshot = await read()
      const candidate = field(snapshot, before)
      if (cap.platform === 'windows' && ready.id !== candidate.id) throw Error('点击后输入框发生了变化。')
      if (candidate.focus || snapshot.focused > 1) { focusedState = snapshot; break }
      if (attempt === 3) {
        if (cap.platform === 'windows' && snapshot.focused === 0) return { needsFocus: ready.id }
        throw Error('输入焦点已转移，未写入。请核对目标输入框。')
      }
      await wait(120)
    }
  }
  const current = field(focusedState, before, true)
  if (after === '') {
    // Never use Ctrl+A or Ctrl+Z in an unknown application.
    check(await win.selectText(current.id, before))
    field(await read(), before, true)
    check(await win.pressKey('backspace', [], input))
  } else {
    check(await win.typeText(after))
  }
  // Input dispatch can precede the target's UIA update. Poll reads only.
  for (let attempt = 0; ; attempt++) {
    const next = await read()
    const e = next.edits[key]
    if (e?.value === after) return true
    if (attempt >= 3 || !e || !e.focus || next.focused !== 1 || (e.value !== before && !after.startsWith(e.value)))
      throw Error('输入后回读不一致，已停止。请核对最后一栏，勿重复输入。')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function buildCode(params) {
  return 'await (async()=>{try{const result=await (' + operate.toString() + ')(cua,' +
    JSON.stringify(params) + ',(' + parseTree.toString() +
    '));inspect("CLINIC_RESULT_"+encodeURIComponent(JSON.stringify(result)))}' +
    'catch(e){inspect("CLINIC_ERROR_"+encodeURIComponent(String(e.message||e).slice(0,200)))}})()'
}
async function runProgram(params, signal, connection) {
  const { op, target, visit, key, before, after } = params
  if (!['apps', 'windows', 'inspect', 'edit'].includes(op)) throw Error('未知的电脑操作。')
  if (op !== 'apps' && (typeof target?.appId !== 'string' || !target.appId))
    throw Error('请重新选择应用。')
  if (['inspect', 'edit'].includes(op) && (!target.windowId || !target.title))
    throw Error('请重新选择病历窗口。')
  if (op === 'edit' && (!Object.hasOwn(require('./controls.cjs').labels, key) ||
      !/^[A-Za-z0-9][\w./-]{0,63}$/.test(visit || '') || Boolean(before) === Boolean(after) ||
      [before, after].some((s) => typeof s !== 'string' || s.length > 3000 || /[\x00-\x1f]/.test(s))))
    throw Error('请核对病历字段和门诊号。')
  if (!connection) throw Error('无法确认 DSH 独立服务。')
  const text = await connection().run(buildCode(params), '门诊听记 · ' + ({
    apps: '列出运行中的应用', windows: '列出所选应用的窗口',
    inspect: '识别所选病历的门诊号与字段', edit: '核对门诊号、点击输入并回读一个病历栏',
  })[params.op], signal)
  const m = text.match(/CLINIC_(RESULT|ERROR)_([%a-zA-Z0-9.!~*'()_-]+)/)
  if (!m) throw Error('DSH 未返回完整结果，请核对目标。')
  if (m[1] === 'ERROR') throw Error(decodeURIComponent(m[2]))
  try {
    return JSON.parse(decodeURIComponent(m[2]))
  } catch {
    throw Error('DSH 返回的控件信息不完整，请关闭无关窗口再试。')
  }
}
async function viaHarness(ctx, agent, params, signal, connection) {
  if (agent && !ctx.get('tools')?.get('cua_run_code', agent))
    throw Error('请在 DSH 标准模式启用自动电脑操作，再重新打开 /clinic。')
  const status = await ctx.get('cuaAccess')?.systemStatus()
  if (!status) throw Error('无法确认 DSH 电脑操作权限。')
  if (status.platform === 'darwin' && (!status.accessibility || !status.screenRecording))
    throw Error('DSH 缺少辅助功能或屏幕录制权限。')
  if (status.sessionLocked) throw Error('请先解锁 Windows 桌面。')
  return runProgram(params, signal, connection)
}
module.exports = { parseTree, operate, buildCode, runProgram, viaHarness }
