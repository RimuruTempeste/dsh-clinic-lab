'use strict'
// 契约 §3.2：所有主进程调用都经 window.clinic.call；缺失时优雅降级，不崩页面。
const clinicApi = typeof window !== 'undefined' ? window.clinic : null
const $ = (id) => document.getElementById(id)
const has = (id) => !!$(id)
const call = (key, arg) => {
  if (clinicApi && typeof clinicApi.call === 'function') return clinicApi.call(key, arg)
  return Promise.reject(Error('当前窗口暂不支持该操作，请在门诊听记浮窗中使用。'))
}
const icon = {
  mic: 'M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M9 22h6',
  pin: 'M9 3h6l-1 8 4 3v1H6v-1l4-3z M12 15v7 M7 3h10',
  up: 'M12 15V3m-5 5 5-5 5 5 M4 15v5h16v-5',
  help: 'M9.5 9a2.7 2.7 0 1 1 4.7 1.8c-1 .8-1.8 1.3-1.8 2.7 M12 17.5h.01 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4 M7 5v4h4V5z M13 15v4h4v-4z',
  close: 'M5 5l14 14 M19 5 5 19',
  fold: 'M4 12h16',
  stop: 'M6 6h12v12H6z',
  screen: 'M4 5h16v11H4z M9 20h6 M12 16v4',
  check: 'M5 12l4.5 4.5L19 7',
}
function decorate(el, key, text) {
  if (text !== undefined) el.textContent = text
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
    p = document.createElementNS(svg.namespaceURI, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('fill', 'none')
  p.setAttribute('d', icon[key])
  svg.append(p)
  el.prepend(svg)
}
for (const el of document.querySelectorAll('[data-icon]')) decorate(el, el.dataset.icon)
const make = (tag, text, cls) => {
  const e = document.createElement(tag)
  if (text !== undefined) e.textContent = text
  if (cls) e.className = cls
  return e
}
function button(title, action, cls = 'link') {
  const b = make('button', title, cls)
  b.onclick = () => guard(action)
  return b
}
function line(...els) {
  const r = make('div', undefined, 'row')
  r.append(...els)
  return r
}
function status(text, error = false) {
  const el = $('status')
  if (el) {
    el.textContent = cleanMainText(text)
    el.classList.toggle('error', !!error)
  }
  // 主界面底栏状态点旁的文案（契约 §3.1 #stateText）。
  const st = $('stateText')
  if (st && text && sm.state !== 'writing') st.textContent = STATE_META[sm.state]?.text || ''
}
async function guard(f) {
  try {
    await f()
  } catch (e) {
    const message = humanError(e)
    // 主流程错误进横幅，其余只落兼容状态行，避免弹窗。
    if (sm.state === 'writing' || sm.state === 'organizing') showBanner(message, [{ text: '知道了', onClick: hideBanner }], true)
    else status(message, true)
  }
}
const bind = (id, fn) => {
  const el = $(id)
  if (el) el.onclick = () => guard(fn)
  return el
}
function bindEvent(id, type, fn, options) {
  const el = $(id)
  if (el) el.addEventListener(type, fn, options)
  return el
}
function setText(id, text) {
  const el = $(id)
  if (el) el.textContent = text
}
function setHidden(id, hidden) {
  const el = $(id)
  if (el) el.hidden = !!hidden
}
// 主界面可见文案清洗：只用于 banner/toast/状态行/卡片证据等主面板出口，
// 不用于问诊原文、设置、参考书等二级页（那里保留完整技术叫法）。
// 左侧必须是契约 §5 禁用词本身（正则字面量，静态文案扫描会跳过正则）；
// 右侧替换词只允许医生口吻，且自身不得包含任何禁用词。顺序：先长短语，后单字词。
const MAIN_WORD_REPLACE = [
  [/\bAgent\b/gi, '智能工具'],
  [/\bAI\s*提取\b/g, '整理草稿'],
  [/\bAI\b/g, '智能'],
  [/结构化/g, '整理好的'],
  [/抽取/g, '整理'],
  [/字段/g, '栏目'],
  [/校验/g, '核对'],
  [/回填/g, '填入'],
  [/快照/g, '当时记录'],
  [/偏移/g, '位置变化'],
  [/链路/g, '流程'],
  [/降级/g, '备用方式'],
  [/引擎/g, '听写方式'],
  [/契约/g, '约定'],
  [/会话/g, '当前窗口'],
  [/归档/g, '保存'],
  [/审核/g, '核对'],
  [/病例库/g, '病历资料'],
  [/模型/g, '整理服务'],
  [/置信度/g, '把握程度'],
  [/\bprompt\b/gi, '提示词'],
  [/\btoken\b/gi, '操作凭证'],
  [/助手/g, '门诊听记'],
  [/说话人/g, '说话的人'],
  [/文字纠错/g, '文字核对'],
  [/纠错/g, '核对'],
  [/重新识别/g, '重新听写'],
  [/识别/g, '听写'],
  [/选择窗口/g, '选择填写位置'],
  [/开始录音/g, '开始问诊'],
  [/载入示例/g, '载入演示'],
  [/病历上预览/g, '在病历上查看'],
  [/生成草稿/g, '整理草稿'],
  [/确认填写/g, '确认写入'],
  [/撤销填写/g, '撤销写入'],
]
function cleanMainText(value) {
  let out = String(value ?? '')
  for (const [re, to] of MAIN_WORD_REPLACE) out = out.replace(re, to)
  return out
}
// 技术错误统一转换成人话，不把堆栈/错误码直接糊给医生（契约 §5）。
function humanError(e) {
  const raw = String(e?.message || e || '').trim()
  if (!raw) return '刚才没有完成，请再试一次。'
  if (/解锁|Windows 桌面/i.test(raw)) return '请先解锁 Windows 桌面，再试一次。'
  if (/这段录音打不开|录音打不开|decode|EncodingError|Unable to decode/i.test(raw))
    return '这段录音打不开，可以换成 m4a、mp3 或 wav 再试'
  if (/只读预览|切回编辑/i.test(raw)) return '先把门诊病历切回编辑，再写入。'
  if (/FOREGROUND_REQUIRED|切到前台|到最前面|置前/i.test(raw))
    return '请点一下门诊病历窗口，让它到最前面再试。'
  if (/DSH 打开|cua_run_code|电脑操作/i.test(raw))
    return '要用电脑操作填写门诊病历，请从 DSH 打开门诊听记'
  if (/超时|timed out/i.test(raw)) return '这一步等得太久，已停下。可以再试一次，或先查看原文。'
  if (/权限|permission|mic/i.test(raw)) return '还没有获得麦克风权限。可以在系统设置里允许，或先用文字输入。'
  if (/未配置|不可用|未就绪|没有可用|未设置/i.test(raw)) return '语音还没准备好，可以先输入文字，或点「去准备」。'
  if (/目标已变化|患者已经切换|门诊号|患者不一致/i.test(raw)) return '工作站的患者或病历有变化，请点「新接诊」后再写入。'
  if (/回读不一致|原文发生变化|焦点/i.test(raw)) return '写入时病历内容有变化，已停下；已写入的栏可以撤销。'
  if (/已被修改|人工编辑|保护人工/i.test(raw)) return '写入后内容有改动，已保护人工修改，不能整批撤销。'
  if (/弹窗|dialog/i.test(raw)) return '病历上有弹窗，请先关闭后再继续。'
  if (/网络|fetch|network|ENOTFOUND|ECONN/i.test(raw)) return '网络或语音服务没有连上，请检查后再试。'
  // 主进程返回的中文业务提示本身可直接展示；英文技术前缀剥掉。
  return raw.replace(/^Error:\s*/, '').slice(0, 160)
}
// 行内横幅（#stateBanner）：支持一个主操作 + 额外操作，全部 textContent 构建。
let bannerActions = []
function showBanner(message, actions = [], error = false) {
  const box = $('stateBanner')
  if (!box) {
    status(message, error)
    return
  }
  box.hidden = false
  box.classList.toggle('error', !!error)
  box.classList.toggle('is-yield', !!sm.yielding)
  const text = $('stateBannerText')
  if (text) text.textContent = cleanMainText(message)
  const actionRoot = $('stateBannerAction')?.parentElement || box
  // 清掉旧的额外操作（保留 #stateBannerAction 节点本身）。
  for (const node of [...actionRoot.querySelectorAll('[data-banner-extra]')]) node.remove()
  const primary = $('stateBannerAction')
  bannerActions = actions || []
  if (primary) {
    const first = bannerActions[0]
    primary.hidden = !first
    if (first) {
      primary.textContent = first.text
      primary.onclick = () => guard(first.onClick)
    }
  }
  for (const act of bannerActions.slice(1)) {
    const b = make('button', act.text, 'link banner-extra')
    b.dataset.bannerExtra = '1'
    b.onclick = () => guard(act.onClick)
    actionRoot.append(b)
  }
}
function hideBanner() {
  const box = $('stateBanner')
  if (box) box.hidden = true
  bannerActions = []
}
let toastTimer = 0
function showToast(message, actionText, onAction, duration = 10000) {
  const toast = $('toast')
  if (!toast) {
    status(message)
    return
  }
  $('toastText').textContent = cleanMainText(message)
  const action = $('toastAction')
  if (action) {
    action.hidden = !actionText
    if (actionText) {
      action.textContent = actionText
      action.onclick = () => {
        hideToast()
        guard(onAction)
      }
    }
  }
  toast.hidden = false
  clearTimeout(toastTimer)
  if (duration > 0) toastTimer = setTimeout(hideToast, duration)
}
function hideToast() {
  const toast = $('toast')
  if (toast) toast.hidden = true
  clearTimeout(toastTimer)
}
function modal(title, content, actions = []) {
  const d = $('modal')
  if (d.open) d.close()
  d.classList.remove('settings-modal', 'help-modal', 'bind-modal')
  d.querySelector('h3').textContent = title
  $('detail').replaceChildren(...content)
  $('choices').replaceChildren(...actions)
  d.showModal()
  d.scrollTop = 0
}
function close() {
  $('modal').close()
  settingsUi = null
}
bind('dismiss', close)
function confirmAction(title, message, yes, act) {
  modal(
    title,
    [make('p', message)],
    [
      button('取消', close, 'outline'),
      button(
        yes,
        async () => {
          close()
          await act()
        },
        'primary',
      ),
    ],
  )
}
function selector(options, value) {
  const el = make('select')
  for (const [v, t] of options) el.append(new Option(t, v))
  el.value = value
  return el
}
let currentTab = 'draft'
// 新结构下 #notes/#books 是 #secondary 内的 section；tab 只负责打开二级页/返回，
// 不再全局切换页面所有 section（A 的 index.html 已明确该行为废弃）。
function tab(id) {
  if (id === 'notes' || id === 'books') {
    openSecondary(id)
    return
  }
  closeSecondary()
}
for (const b of document.querySelectorAll('[data-tab]'))
  b.addEventListener('click', () => tab(b.dataset.tab))
// ===== 契约 §1 自动状态机：#shell[data-state] 仅 7 态，转换只走 setState =====
const STATE_META = {
  idle: { text: '待命' },
  listening: { text: '正在听' },
  organizing: { text: '整理中' },
  ready: { text: '待写入' },
  writing: { text: '正在写' },
  written: { text: '已写入' },
  error: { text: '出错' },
}
// 允许的主状态迁移（幂等守卫也在 setState 内）。
const TRANSITIONS = {
  boot: ['idle'],
  idle: ['listening', 'organizing', 'error', 'ready'],
  listening: ['organizing', 'idle', 'error'],
  organizing: ['ready', 'error', 'idle'],
  ready: ['writing', 'idle', 'error', 'organizing'],
  writing: ['written', 'ready', 'error'],
  written: ['ready', 'idle', 'writing'],
  error: ['idle', 'listening', 'organizing', 'ready', 'writing'],
}
const sm = {
  state: 'idle',
  paused: false, // 仅 listening 下暂停
  patientChanged: false, // 工作站切了患者且本次有内容
  draftVisit: '', // 本次草稿绑定的门诊号
  voiceIssue: false, // 语音未就绪行内提示，不改主状态
  yielding: false, // 写入中让位给医生，不改变 writing
  voice: null, // info.voice 真实栏目
  userStop: false, // 本次 writing 是否用户主动停止
  organizeEpoch: 0, // 取消过期整理
  writeSeq: 0,
  lastWrite: null, // {visit, token, count}
  writeProgress: { index: 0, total: 0, count: 0, message: '' },
  writeKey: '',
  boundAt: 0,
  targetError: '',
}
function setState(next, patch = {}, reason = '') {
  const from = sm.state
  if (next !== from) {
    const allowed = TRANSITIONS[from] || []
    if (!allowed.includes(next) && next !== 'idle') {
      // 兜底：非法迁移不抛错，记录后仍渲染，避免界面卡死。
      console.warn?.('非法状态迁移', from, '->', next, reason)
    }
    sm.state = next
  }
  Object.assign(sm, patch)
  // 兼容旧业务函数读取的顶层变量。
  busy = next === 'writing'
  active = next === 'listening'
  paused = !!sm.paused && next === 'listening'
  draftVisit = sm.draftVisit
  render()
  if (from !== next) {
    if (next === 'ready') schedulePreview()
    else if (from === 'ready') clearPreview()
  }
  return sm.state
}

// ===== 兼容旧业务函数的运行时变量（底层调用保持不变） =====
let info,
  state, // 工作站当前快照（inspect）
  bound, // 本次绑定快照
  draft,
  selecting = false,
  draftVisit = '',
  engine = 'local',
  group = false,
  turns = [],
  busy = false,
  locked = false,
  manual = new Set(),
  excluded = new Set(), // 旧勾选集合，与 ignored 同步
  ignored = new Set(), // 契约 §1.3 点「忽略」本次不写的栏
  confirmed = new Set(), // 在「看原话」中确认解除标黄的栏
  revision = 0
let active = false,
  paused = false,
  decoding = false,
  waiting = 0,
  seconds = 0,
  transcribing = false,
  playing = null,
  building = false
let nextId = 1,
  encounterEpoch = 0,
  extracting = false,
  fieldVersion = 0
let importJob = null,
  importSeq = 0,
  filePicking = false
function showTargetNotice(text, { retry = false, simulator = false } = {}) {
  sm.targetError = text || ''
  const box = $('targetNotice')
  if (!box) {
    if (text && sm.state === 'idle') showBanner(text, [], false)
    return
  }
  box.hidden = !text
  setText('targetNoticeText', text || '')
  setHidden('targetNoticeRetry', !retry)
  setHidden('targetNoticeSim', !simulator)
}
function hideTargetNotice() {
  sm.targetError = ''
  setHidden('targetNotice', true)
}
function targetErrorText(error) {
  const raw = String(error?.message || error || '').replace(/^Error:\s*/, '').trim()
  if (/只读预览|切回编辑/.test(raw)) return '先把门诊病历切回编辑，再写入。'
  if (/还没有找到|没有找到门诊病历/.test(raw)) return '还没有找到门诊病历程序，先用内置模拟病历。'
  if (/解锁|sessionLocked/i.test(raw)) return '请先解锁 Windows 桌面，再试一次。'
  if (/DSH|电脑操作|cua_run_code|标准模式|独立服务/i.test(raw))
    return '要用电脑操作填写门诊病历，请从 DSH 打开门诊听记'
  if (/超时|窗口|关闭|不可见|准备/.test(raw)) return raw.slice(0, 120)
  return '门诊病历还没准备好，请再试一次。'
}
const acceptedSources = new Map()
const tentative = new Set() // 拿不准且未确认的栏（渲染标黄）
let extractionError = ''
const controls = {},
  sourceText = () =>
    turns
      .map(
        (t) =>
          (t.role === '家属' && ['父亲', '母亲', '爸爸', '妈妈', '儿子', '女儿'].includes(t.label)
            ? t.label
            : t.role) +
          '：' +
          t.text,
      )
      .join('\n')
const working = () =>
  selecting || active || decoding || waiting > 0 || transcribing || building || extracting
const missing = (key) => state.source === 'cua' && !Object.hasOwn(state.fields, key)
function segmentsForReview() {
  return turns.map((t) => {
    t.id ??= nextId++
    t.label ??= t.role
    t.original ??= t.text
    return { id: t.id, label: t.label, role: t.role, text: t.text }
  })
}
const fieldValues = () => Object.fromEntries(Object.entries(controls).map(([key, v]) => [key, v.box.value]))
function clearReview() {
  const review = $('review')
  if (review) {
    review.hidden = true
    review.replaceChildren()
  }
}
// 契约 §1.3：草稿非空 && 不拿不准 && 未忽略 && 病历该栏为空。
// uncertain 来源：①来源含 role==='未区分'；②draft.pending 家属/核对/歧义/待确认/冲突；
// ③draft.uncertain[key]/lowConfidence 为 true（D 侧栏目，缺失时按 false 兼容）。
function pendingKeyMap() {
  const map = new Map()
  for (const p of draft?.pending || []) {
    const keys = new Set()
    if (Array.isArray(p.keys)) p.keys.forEach((k) => keys.add(k))
    else if (p.key) keys.add(p.key)
    if (!keys.size && Array.isArray(p.sources)) {
      const ids = new Set(p.sources.map((s) => s.id))
      for (const k of Object.keys(draft?.sources || {}))
        if ((draft.sources[k] || []).some((s) => ids.has(s.id))) keys.add(k)
    }
    const bad = p.kind === '家属' || /核对|歧义|待确认|冲突/.test(p.reason || '')
    if (bad) for (const k of keys) map.set(k, p)
  }
  return map
}
function isUncertain(key) {
  if (!draft) return false
  if (draft.uncertain?.[key] === true || draft.lowConfidence?.[key] === true) return true
  if ((draft.sources?.[key] || []).some((s) => s.role === '未区分')) return true
  if (pendingKeyMap().has(key)) return true
  return false
}
function recomputeFlags() {
  tentative.clear()
  if (!draft) return
  for (const key of Object.keys(info?.labels || {})) {
    const value = controls[key]?.box?.value ?? draft.fields?.[key] ?? ''
    if (!String(value).trim()) continue
    if (ignored.has(key) || confirmed.has(key)) continue
    if (isUncertain(key)) tentative.add(key)
  }
}
function chosen() {
  const out = {}
  if (!draft || !info) return out
  const wsFields = state?.fields || {}
  for (const key of Object.keys(info.labels)) {
    const value = (controls[key]?.box?.value ?? draft.fields?.[key] ?? '').trim()
    if (!value) continue
    if (ignored.has(key) || excluded.has(key)) continue
    if (tentative.has(key) && !confirmed.has(key)) continue
    if (isUncertain(key) && !confirmed.has(key)) continue
    if (wsFields[key]) continue // 病历该栏已有内容：跳过不覆盖
    out[key] = value
  }
  return out
}
function visitLocked() {
  return !!(sm.draftVisit && state?.source === 'dom' && state.id && sm.draftVisit !== state.id) || !!sm.patientChanged
}
function skippedExisting() {
  const wsFields = state?.fields || {}
  return Object.keys(info?.labels || {}).filter((k) => (wsFields[k] || '').trim())
}
// 兼容旧调用名：所有渲染统一走 render()（状态机单一渲染出口）。
function update() {
  render()
}
function render() {
  if (!info) return
  // 患者不一致（契约 §1.1 patientChanged / draftVisit）。
  locked = !!state && state.source === 'dom' && !!state.id && !!bound?.id && state.id !== bound.id
  if (state?.source === 'dom' && state.id && bound?.id && state.id !== bound.id && (turns.length || draft))
    sm.patientChanged = true
  if (!state) return
  const shell = $('shell')
  if (shell) {
    shell.dataset.state = sm.state
    shell.dataset.paused = sm.paused ? 'true' : 'false'
  }
  const meta = STATE_META[sm.state] || STATE_META.idle
  if (sm.state === 'writing' && sm.writeProgress.total) {
    const order = Object.keys(info?.labels || {})
    const byKey = order.indexOf(sm.writeKey)
    const cur =
      byKey >= 0
        ? byKey + 1
        : Math.min(sm.writeProgress.count || sm.writeProgress.index + 1, sm.writeProgress.total)
    setText('stateText', '正在写入 ' + cur + ' / ' + sm.writeProgress.total + ' 栏')
  } else {
    setText('stateText', meta.text)
  }
  const dot = $('stateDot')
  if (dot) dot.dataset.state = sm.state
  // 顶栏患者。
  const pid = $('pid')
  if (pid) {
    if (state.source === 'none') pid.textContent = '独立草稿'
    else if (state.source === 'dom')
      pid.textContent = bound?.id ? (bound.name ? bound.name + ' · ' : '') + bound.id : '内置模拟病历'
    else pid.textContent = [state.name, state.id, state.title].filter(Boolean).join(' · ') || '已选窗口'
    pid.title = state.title || '当前工作站'
  }
  const targetPill = $('targetPill')
  if (targetPill) {
    const targetLabel =
      state.source === 'cua' ? '写入：门诊病历' : state.source === 'dom' ? '写入：内置模拟病历' : '未绑定病历'
    targetPill.textContent = targetLabel
    targetPill.title =
      state.source === 'cua'
        ? '写入位置：门诊病历'
        : state.source === 'dom'
          ? '写入位置：内置模拟病历'
          : '还没有绑定病历窗口'
  }
  setHidden('importRow', !(sm.state === 'idle' && !importJob))
  const mismatchActive = sm.patientChanged || !!(sm.draftVisit && state.id && sm.draftVisit !== state.id)
  // 写完后顶栏也保留「新接诊」：下一位患者必须显式点它，底栏主按钮只做同一患者的「再次填入」。
  setHidden('newPatient', !((mismatchActive || sm.state === 'written') && sm.state !== 'writing'))
  // 患者不一致行内说明（#mismatch）。
  const mismatch = $('mismatch')
  if (mismatch) {
    const visitMismatch = sm.draftVisit && state.id && sm.draftVisit !== state.id
    const changed = sm.patientChanged && state.source === 'dom'
    if ((visitMismatch || changed) && sm.state !== 'writing') {
      mismatch.hidden = false
      mismatch.textContent = visitMismatch
        ? '当前工作站是 ' + state.id + '，本次问诊属于 ' + sm.draftVisit + '，不能写入。请点「新接诊」。'
        : '工作站已切换到 ' + state.id + '，请点「新接诊」清空本次并绑定新患者。'
    } else mismatch.hidden = true
  }
  // 语音未就绪：行内提示，不阻塞文字输入（契约 §1.1 voiceIssue）。
  // 节点为 index.html 静态结构（#voiceNoticeText + #voiceSetup），只改显隐与文案。
  const voiceNotice = $('voiceNotice')
  const voiceReadyNow = !!sm.voice?.ready
  sm.voiceIssue = !voiceReadyNow
  if (voiceNotice) {
    voiceNotice.hidden = voiceReadyNow || sm.state === 'listening'
    const voiceText = $('voiceNoticeText')
    if (voiceText) voiceText.textContent = '语音还没准备好'
    const setup = $('voiceSetup')
    if (setup) setup.hidden = false
  }
  // 草稿卡（六栏：主诉、现病史、既往史、过敏史、体格检查、辅助检查结果）。
  renderCards()
  // 底栏主按钮（契约 §1 主路径 3 步）。
  renderRecordButton()
  const undoBtn = $('undo')
  if (undoBtn) {
    undoBtn.disabled = !(sm.lastWrite && !busy && (sm.state === 'ready' || sm.state === 'written'))
    undoBtn.textContent = '撤销'
  }
  const pauseBtn = $('pause')
  if (pauseBtn) {
    pauseBtn.hidden = sm.state !== 'listening'
    pauseBtn.textContent = sm.paused ? '继续' : '暂停'
  }
  const importCancel = $('importCancel')
  if (importCancel) importCancel.hidden = !(importJob && !importJob.finished)
  // 字幕带。
  renderCaption()
  // 兼容隐藏节点 #count / #summary / #status。
  const total = Object.values(controls).filter((v) => v.box.value.trim()).length
  setText('count', total + '/6')
  const summary = $('summary')
  if (summary) {
    const pending = [...tentative].filter((k) => controls[k]?.box.value.trim()).length
    summary.textContent = cleanMainText(
      extractionError ||
        (pending
          ? pending + ' 栏拿不准，点卡片里的「看原话」核对后再写入。'
          : turns.length && !total && !extracting
            ? '还没有整理出可用内容，可以在问诊原文里核对，或直接输入文字。'
            : ''),
    )
    summary.hidden = !summary.textContent
  }
  setText('miniText', active ? (paused ? '已暂停' : '正在听') : busy ? '正在写入' : '门诊听记')
  setText('miniTime', $('time')?.textContent || clock(seconds))
  // 二级页/抽屉里的旧控件状态（存在才更新）。
  const setDisabled = (id, value) => {
    const el = $(id)
    if (el) el.disabled = value
  }
  setDisabled('edit', busy || working())
  setDisabled('addLine', busy || working())
  setDisabled('extract', busy || working())
  setDisabled('proofread', busy || working() || !turns.some((t) => t.text.trim()))
  setDisabled('ai', busy || working() || !turns.length)
  setDisabled('library', busy)
  const corrections = $('corrections')
  if (corrections) corrections.inert = busy || working()
  const fieldsRoot = $('fields')
  if (fieldsRoot) fieldsRoot.inert = busy
  const turnsRoot = $('turns')
  if (turnsRoot) turnsRoot.inert = busy
}
function renderRecordButton() {
  const btn = $('record')
  if (!btn) return
  btn.classList.toggle('hot', sm.state === 'listening' || sm.state === 'writing')
  btn.classList.remove('stop')
  let label = '开始问诊'
  let disabled = false
  let iconName = 'mic'
  switch (sm.state) {
    case 'idle':
      label = '开始问诊'
      break
    case 'listening':
      label = '结束问诊'
      iconName = 'stop'
      break
    case 'organizing':
      label = '整理中…'
      disabled = true
      break
    case 'ready': {
      const n = Object.keys(chosen()).length
      const blockedPatient = visitLocked()
      label = blockedPatient ? '先点新接诊' : n ? '写入病历' : '暂无可写入的栏'
      disabled = blockedPatient || n === 0
      iconName = 'check'
      break
    }
    case 'writing':
      label = sm.yielding ? '已让位 · 点此停止' : '停止写入'
      iconName = 'stop'
      break
    case 'written': {
      // 写完默认留在同一患者，可再次填入；换下一位走顶栏/抽屉的「新接诊」。
      const blockedPatient = visitLocked()
      label = blockedPatient ? '先点新接诊' : '再次填入'
      disabled = blockedPatient
      iconName = 'check'
      break
    }
    case 'error':
      label = '重新开始'
      iconName = 'mic'
      break
  }
  btn.disabled = disabled
  btn.dataset.state = sm.state
  decorate(btn, iconName, label)
}
function renderCaption() {
  const text = $('captionText')
  if (!text) return
  text.replaceChildren()
  if (importJob && !importJob.finished) {
    const C = window.ClinicAudioImport
    if (importJob.phase === 'decoding') {
      text.textContent = '正在准备录音…'
    } else if (C && importJob.totalSeconds > 0) {
      text.textContent = C.formatProgress(importJob.heardSeconds, importJob.totalSeconds)
    } else {
      text.textContent = '正在听写…'
    }
    const cancel = $('importCancel')
    if (cancel) cancel.hidden = false
    const summary = $('captionSummary')
    if (summary) summary.hidden = true
    return
  }
  if (sm.state === 'listening') {
    const recent = turns.filter((t) => t.text?.trim()).slice(-2)
    if (!recent.length) {
      text.textContent = sm.paused ? '已暂停，点「继续」恢复' : '正在听，停顿后会自动整理…'
    } else {
      for (const t of recent) {
        const line = make('span', undefined, 'caption-line')
        line.style.display = 'block'
        const role = captionRole(t.role)
        if (role) line.append(make('b', role + '：'))
        line.append(make('span', t.text))
        text.append(line)
      }
    }
  } else if (sm.state === 'organizing') {
    text.textContent = '正在整理本次问诊…'
  } else if (sm.state === 'ready' || sm.state === 'writing' || sm.state === 'written') {
    text.textContent = '本次问诊 ' + clock(seconds) + '，可点右侧查看原文。'
  } else if (sm.state === 'error') {
    text.textContent = '这次没有完成，可以重试或直接输入文字。'
  } else {
    text.textContent = '问诊时，这里会显示最近两句话'
  }
  // #captionSummary 是静态 <button>：结束后作为「查看原文」入口。
  const summary = $('captionSummary')
  if (summary) {
    const show = sm.state === 'ready' || sm.state === 'writing' || sm.state === 'written'
    summary.hidden = !show
    if (show) summary.textContent = '本次问诊 ' + clock(seconds) + ' · 查看原文'
  }
}
function captionRole(role) {
  // 主界面字幕带不出现“发言者”等词；未区分时不加前缀。
  return role === '未区分' ? '' : role || ''
}
// 六张 .card[data-key] 由 index.html 静态提供（Owner A），这里只做绑定，绝不动态创建。
function ensureCard(key) {
  const root = $('fields')
  if (!root) return null
  const card = root.querySelector('.card[data-key="' + key + '"]')
  if (!card) return null
  const box = card.querySelector('textarea') || $('draft-' + key)
  const evidence = card.querySelector('details.evidence')
  const evidenceBody = card.querySelector('.evidence-body')
  const uncertainBar = card.querySelector('.uncertain-bar')
  const existingTag = card.querySelector('.existing-tag')
  const original = uncertainBar?.querySelector('[data-action="original"]')
  const ignore = uncertainBar?.querySelector('[data-action="ignore"]')
  return { card, box, evidence, evidenceBody, uncertainBar, existingTag, original, ignore }
}
function renderFields() {
  if (!$('fields') || !info) return
  for (const [key] of Object.entries(info.labels)) {
    const ref = ensureCard(key)
    if (!ref) continue
    controls[key] = ref
    const { card, box, evidence } = ref
    if (box && !box._bound) {
      box._bound = true
      box.addEventListener('input', () => {
        fieldVersion++
        manual.add(key)
        acceptedSources.delete(key)
        clearReview()
        changed()
      })
    }
    if (evidence && !evidence._bound) {
      evidence._bound = true
      evidence.addEventListener('toggle', () => {
        if (evidence.open) renderEvidence(key)
      })
    }
    if (!card._delegated) {
      card._delegated = true
      card.addEventListener('click', (e) => {
        const actionEl = e.target.closest?.('[data-action]')
        if (!actionEl || !card.contains(actionEl)) return
        if (actionEl.dataset.action === 'confirm') confirmKey(key)
        if (actionEl.dataset.action === 'original') openEvidence(key)
        if (actionEl.dataset.action === 'ignore') ignoreKey(key)
      })
      // 静态按钮原生支持 Enter/Space；只给 span[role=button] 补键盘。
      card.addEventListener('keydown', (e) => {
        const actionEl = e.target.closest?.('[data-action]')
        if (!actionEl || actionEl.tagName === 'BUTTON') return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          if (actionEl.dataset.action === 'confirm') confirmKey(key)
          if (actionEl.dataset.action === 'original') openEvidence(key)
          if (actionEl.dataset.action === 'ignore') ignoreKey(key)
        }
      })
    }
  }
  renderCards()
}
function renderCards() {
  if (!info || !$('fields')) return
  for (const [key, label] of Object.entries(info.labels)) {
    const ref = controls[key] || ensureCard(key)
    controls[key] = ref
    const { card, box, evidence, evidenceBody, uncertainBar, existingTag } = ref
    const wsValue = state?.fields?.[key] || ''
    const draftValue = draft?.fields?.[key] || ''
    if (box && document.activeElement !== box && !manual.has(key)) box.value = draftValue
    const filled = !!(box?.value || '').trim()
    card.classList.toggle('filled', filled)
    card.classList.toggle('existing', !!wsValue.trim())
    if (existingTag) existingTag.hidden = !wsValue.trim()
    const uncertain = tentative.has(key) && filled && !confirmed.has(key) && !ignored.has(key)
    card.classList.toggle('is-uncertain', uncertain)
    if (uncertainBar) uncertainBar.hidden = !uncertain
    const writingThis = sm.state === 'writing' && sm.writeKey === key
    card.classList.toggle('is-writing', writingThis)
    box?.classList.toggle('clinic-writing', writingThis)
    if (evidence?.open && evidenceBody) renderEvidence(key)
  }
}
function renderEvidence(key) {
  const ref = controls[key]
  if (!ref?.evidenceBody) return
  const sources = acceptedSources.get(key) || draft?.sources?.[key] || []
  const nodes = sourceNodes(sources)
  if (tentative.has(key) && !confirmed.has(key)) {
    const confirm = make('span', '确认无误', 'evidence-confirm')
    confirm.setAttribute('role', 'button')
    confirm.tabIndex = 0
    const doConfirm = () => confirmKey(key)
    confirm.addEventListener('click', doConfirm)
    confirm.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        doConfirm()
      }
    })
    nodes.unshift(make('p', '这一栏还没分清是谁说的，请对照原话确认。', 'sub'), confirm)
  }
  if (!sources.length && !nodes.length) nodes.push(make('p', '暂无原话依据，可在「问诊原文」里核对或直接输入。', 'sub'))
  ref.evidenceBody.replaceChildren(...nodes)
}
function openEvidence(key) {
  const ref = controls[key]
  if (!ref) return
  if (ref.evidence) {
    ref.evidence.open = true
    renderEvidence(key)
  }
  ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}
function confirmKey(key) {
  confirmed.add(key)
  tentative.delete(key)
  excluded.delete(key)
  recomputeFlags()
  renderCards()
  render()
  status('已核对' + info.labels[key] + '，可以写入。')
}
function ignoreKey(key) {
  ignored.add(key)
  excluded.add(key)
  tentative.delete(key)
  renderCards()
  render()
  status('这一栏本次不写入。')
}
let previewTimer
function changed() {
  if (!sm.draftVisit && bound?.id && (turns.length || manual.size || draft?.fields)) {
    sm.draftVisit = bound.id
    draftVisit = bound.id
  }
  update()
  // 待写入时自动在仿真病历上做浅绿占位预览，医生改草稿也会跟着刷新；不需要任何点击。
  if (sm.state === 'ready') schedulePreview()
}
function schedulePreview() {
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => {
    refreshPreview().catch(() => {})
  }, 120)
}
async function refreshPreview() {
  if (!clinicApi || sm.state !== 'ready' || busy || locked || !state || state.source !== 'dom' || state.blocked)
    return
  const visit = sm.draftVisit || state.id
  if (!visit || visit !== state.id) return
  try {
    await call('preview', { token: state.token, visit, fields: chosen() })
  } catch {
    /* 预览失败不拦写入，写入前主进程还会再次核对 */
  }
}
async function clearPreview() {
  clearTimeout(previewTimer)
  if (!clinicApi || !state || state.source !== 'dom' || state.blocked) return
  try {
    await call('preview', { token: state.token, visit: state.id, fields: {} })
  } catch {
    /* 清预览失败不影响主流程 */
  }
}
async function refreshGhost() {
  await refreshPreview()
}
if ($('ghost'))
  $('ghost').onchange = () => {
    guard(refreshGhost)
    status($('ghost').checked ? '绿色文字仅为预览，尚未写入。' : '已关闭预览。')
  }
async function observe() {
  if (!clinicApi) return state
  const next = await call('inspect')
  const prevId = state?.id
  state = next
  if (!bound || next.token !== bound.token) {
    bound = next
    if ($('ghost')) $('ghost').checked = false
    if (next.source === 'none') status('病历已断开，本次内容保留在浮窗。')
  }
  if (next.source === 'dom' && prevId && next.id !== prevId && (turns.length || draft)) {
    // 工作站切换患者：只亮顶栏「新接诊」，不自动清空、不弹确认（契约 §1.1）。
    encounterEpoch++
    clearReview?.()
    clearCorrections?.()
  }
  if (next.source === 'dom' && next.id !== bound?.id && active) await stopRecording()
  sm.patientChanged = !!(
    next.source === 'dom' &&
    bound?.id &&
    next.id &&
    next.id !== bound.id &&
    (turns.length || draft)
  )
  if (sm.draftVisit) draftVisit = sm.draftVisit
  changed()
  return next
}
async function summarize(keepCorrections = false) {
  if (!keepCorrections) clearCorrections()
  const token = ++revision
  clearReview()
  extractionError = ''
  setHidden('pending', true)
  extracting = true
  update()
  const transcript = sourceText()
  // 原句删除、角色修正或内容变化后，旧确认不能继续用于预览或填写。
  for (const [k, sources] of acceptedSources) {
    if (
      sources.every((s) => turns.some((t) => t.id === s.id && t.role === s.role && t.text === s.originalText))
    )
      continue
    acceptedSources.delete(k)
    if (sources.some((s) => s.role === '未区分')) {
      manual.delete(k)
      controls[k].box.value = ''
    } else excluded.add(k)
  }
  let data
  try {
    data = await call('extract', segmentsForReview())
    if (token !== revision) return
    // 检查栏只接受医生明确口述；来源未分清时先清空并挂到待核对，其余栏保留文本但标黄。
    for (const [key, refs] of Object.entries(data.sources)) {
      if (!refs.some((s) => s.role === '未区分')) continue
      if (!['exam', 'tests'].includes(key)) continue
      data.pending.push({
        reason: info.labels[key] + '还没分清谁说的，请核对原话：' + data.fields[key],
        sources: refs,
      })
      data.fields[key] = ''
      data.sources[key] = []
    }
  } catch (error) {
    if (token === revision) {
      extractionError = '草稿提取失败，原文已保留。' + error.message
      for (const [k, v] of Object.entries(controls)) if (!manual.has(k)) v.box.value = ''
      draft = null
      changed()
    }
    throw error
  } finally {
    if (token === revision) {
      extracting = false
      update()
    }
  }
  if (token !== revision) return
  draft = data
  recomputeFlags()
  if (!sm.draftVisit && state?.id) {
    sm.draftVisit = state.id
    draftVisit = state.id
  }
  renderPending()
  const req = data.request,
    bar = $('request')
  if (bar) {
    bar.hidden = !req
    bar.replaceChildren()
  }
  if (req && bar) {
    const actions = {
      search: [
        '检索「' + req.query + '」',
        async () => {
          tab('books')
          $('query').value = req.query
          await search()
        },
      ],
      undo: [
        '核对撤销',
        () => {
          if ($('undo').disabled) throw Error('请结束录音并确认本次有可撤销的填写。')
          $('undo').click()
        },
      ],
      end: [
        '结束问诊，查看草稿',
        async () => {
          if (active) await stopRecording()
          tab('draft')
        },
      ],
      review: [
        '重新整理草稿',
        async () => {
          await summarize()
          tab('draft')
          bar.hidden = true
        },
      ],
    }
    const [title, act] = actions[req.action]
    bar.append(
      button(title, async () => {
        await act()
        bar.hidden = true
      }),
      button('忽略', () => (bar.hidden = true)),
    )
  }
  for (const [key, v] of Object.entries(controls)) if (!manual.has(key)) v.box.value = draft.fields[key] || ''
  const prompts = {
    '尚未明确过敏史。': '建议补问「有没有药物或其他过敏史？」',
    '尚未明确既往史。': '建议补问「以前得过什么病、做过手术吗？」',
    '尚未明确主诉。': '建议补问「今天主要哪里不舒服？」',
    '症状持续时间未明确。': '建议补问「这种情况持续多久了？」',
    '未明确左眼、右眼还是双眼。': '建议补问「左眼、右眼还是双眼？」',
  }
  const notes = turns.length ? draft.warnings.map((w) => prompts[w] || w) : []
  if (turns.length && !Object.values(draft.fields).some(Boolean) && !manual.size)
    notes.unshift('暂无可直接填写的内容。请核对角色和原话，或手动补录。')
  if (turns.length && manual.size) notes.push('请对照最新原话核对已确认和手改的内容。')
  const warningsEl = $('warnings')
  if (warningsEl) {
    warningsEl.textContent = cleanMainText(
      !turns.length
        ? '问诊后，这里会提示遗漏和矛盾。'
        : notes.length
          ? notes.join('\n')
          : '请核对时长、眼别与数字，确认后再写入。',
    )
    warningsEl.parentElement?.classList.toggle('neutral', !notes.length)
  }
  changed()
  const q = draft.fields.chief || transcript.slice(0, 80)
  const suggested = $('suggested')
  if (suggested) {
    suggested.replaceChildren()
    if (q) {
      try {
        const hits = await call('search', q)
        if (token === revision && hits[0]) suggested.append(hit(hits[0], true))
      } catch {
        /* 参考书建议失败不影响草稿与主流程 */
      }
    }
  }
}
// 前后两段逐字对比：未改动部分两侧完全一致，配合等宽等内边距的两栏保证换行位置对齐。
function diffSides(before, after) {
  before = String(before ?? '')
  after = String(after ?? '')
  let start = 0,
    end = 0
  const limit = Math.min(before.length, after.length)
  while (start < limit && before[start] === after[start]) start++
  while (end < limit - start && before.at(-1 - end) === after.at(-1 - end)) end++
  const bMid = before.slice(start, before.length - end)
  const aMid = after.slice(start, after.length - end)
  const left = [],
    right = []
  const push = (list, op, text) => {
    if (!text) return
    const last = list.at(-1)
    if (last && last.op === op) last.text += text
    else list.push({ op, text })
  }
  push(left, 'same', before.slice(0, start))
  push(right, 'same', after.slice(0, start))
  if (bMid && aMid && bMid.length * aMid.length <= 160000) {
    const n = bMid.length,
      m = aMid.length
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        dp[i][j] = bMid[i] === aMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0,
      j = 0
    while (i < n || j < m) {
      if (i < n && j < m && bMid[i] === aMid[j]) {
        push(left, 'same', bMid[i])
        push(right, 'same', aMid[j])
        i++
        j++
      } else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
        push(left, 'del', bMid[i])
        i++
      } else {
        push(right, 'ins', aMid[j])
        j++
      }
    }
  } else {
    push(left, 'del', bMid)
    push(right, 'ins', aMid)
  }
  if (end) {
    push(left, 'same', before.slice(before.length - end))
    push(right, 'same', after.slice(after.length - end))
  }
  return { left, right }
}
function comparePair(before, after, beforeLabel = '修改前', afterLabel = '现在') {
  const { left, right } = diffSides(before, after)
  const grid = make('div', undefined, 'compare-grid')
  for (const [side, label, segs] of [
    ['before', beforeLabel, left],
    ['after', afterLabel, right],
  ]) {
    const col = make('div', undefined, 'compare-col ' + side)
    const box = make('div', undefined, 'compare-box')
    for (const seg of segs)
      box.append(seg.op === 'same' ? document.createTextNode(seg.text) : make(seg.op, seg.text))
    col.append(make('div', label, 'compare-label'), box)
    grid.append(col)
  }
  return grid
}
function sourceNodes(sources) {
  const nodes = []
  for (const s of sources) {
    const index = turns.findIndex((t) => t.id === s.id)
    const turn = turns[index]
    // 卡片证据属于主面板：未区分不显示“发言者”，原始标记做清洗。
    const roleText = s.role === '未区分' ? '还没分清是谁' : s.role || '现场'
    const rawLabel = s.label ? String(s.label).replace(/发言者/g, '声音') : ''
    const label = rawLabel && rawLabel !== s.role ? roleText + '（原标记：' + rawLabel + '）' : roleText
    const item = make('div', undefined, 'source-item')
    const meta = make('div', undefined, 'source-meta')
    meta.append(make('span', (index < 0 ? '' : '第 ' + (index + 1) + ' 句 · ') + label, 'source-meta-label'))
    if (turn?.samples) meta.append(button('回听这句 ' + clock(turn.start), () => play(turn), 'outline'))
    item.append(meta)
    const after = turn?.text || s.quote || ''
    if (turn && turn.original !== undefined && turn.original !== after)
      item.append(comparePair(turn.original, after, '修改前', '现在'))
    else item.append(make('blockquote', s.quote || after))
    nodes.push(item)
  }
  return nodes
}
function acceptField(key, value, sources) {
  controls[key].box.value = value
  manual.add(key)
  acceptedSources.set(
    key,
    sources.map((s) => ({ ...s, originalText: turns.find((t) => t.id === s.id)?.text })),
  )
  changed()
}
function renderPending() {
  const root = $('pending')
  if (!root || !draft) return
  root.replaceChildren()
  root.hidden = !draft.pending.length
  if (root.hidden) return
  root.append(make('div', '待核对 · ' + draft.pending.length + ' 项（未纳入填写）', 'review-heading'))
  for (const item of draft.pending) {
    const card = make('details', undefined, 'review-item')
    card.open = item.kind !== '家属'
    card.append(make('summary', cleanMainText(item.reason)), ...sourceNodes(item.sources))
    if (item.kind === '家属') {
      const epoch = encounterEpoch,
        version = revision
      card.append(
        button(
          '确认归属并整理',
          () => {
            if (locked || busy || working()) throw Error('请先核对当前就诊并结束录音。')
            const key = selector(
              ['present', 'past', 'allergy'].map((k) => [k, info.labels[k]]),
              'present',
            )
            const value = make('textarea')
            value.placeholder = '仅录入已核实属于患者的内容'
            value.maxLength = 1000
            value.rows = 3
            modal(
              '核对家属转述',
              [
                ...sourceNodes(item.sources),
                make('p', '确认陈述对象是患者本人后，手动整理到相应草稿。'),
                key,
                value,
              ],
              [
                button('取消', close, 'outline'),
                button(
                  '确认并追加',
                  async () => {
                    await observe()
                    if (epoch !== encounterEpoch || version !== revision || locked || working()) {
                      close()
                      throw Error('当前记录已变化，请重新核对。')
                    }
                    if (!value.value.trim()) {
                      value.focus()
                      return
                    }
                    const k = key.value
                    const text = [controls[k].box.value.trim(), '家属转述（已核对）：' + value.value.trim()]
                      .filter(Boolean)
                      .join('\n')
                    if (text.length > 3000) {
                      value.setCustomValidity('追加后超过 3000 字')
                      value.reportValidity()
                      return
                    }
                    clearReview()
                    acceptField(k, text, [...(acceptedSources.get(k) || draft.sources[k]), ...item.sources])
                    close()
                    card.remove()
                    const count = root.querySelectorAll('details').length
                    root.firstElementChild.textContent = '待核对 · ' + count + ' 项（未纳入填写）'
                    root.hidden = !count
                  },
                  'primary',
                ),
              ],
            )
          },
          'outline',
        ),
      )
    }
    root.append(card)
  }
}
function clearCorrections() {
  const root = $('corrections')
  if (root) {
    root.replaceChildren()
    root.hidden = true
  }
}
function pairedText(before, after) {
  return comparePair(before, after, '原文', '建议')
}
async function runProofread() {
  await observe()
  if (locked || busy || working()) throw Error('请先核对当前就诊并结束录音。')
  const epoch = encounterEpoch,
    version = revision,
    submitted = segmentsForReview()
  const root = $('corrections')
  clearCorrections()
  building = true
  update()
  status('正在逐句核对问诊原文…')
  try {
    const result = await call('model', { task: 'proofread', turns: submitted, target: info.llm })
    await observe()
    if (locked || epoch !== encounterEpoch || version !== revision || !$('script').hidden) {
      status('患者或原文已变化，已丢弃过期校对。', true)
      return
    }
    root.hidden = false
    const title = make('div', undefined, 'review-heading')
    root.append(title)
    const count = () => {
      const n = root.querySelectorAll('.correction').length
      title.textContent = n
        ? '文字校对 · ' + n + ' 处待核对'
        : result.corrections.length
          ? '本次校对已处理完毕'
          : '没有可用的校对建议'
    }
    if (result.rejected)
      root.append(make('p', result.rejected + ' 条建议未匹配原句或格式无效，已跳过。', 'review-item'))
    for (const item of result.corrections) {
      const idx = turns.findIndex((t) => t.id === item.id)
      const t = turns[idx]
      if (!t || t.text !== item.before) continue
      const card = make('div', undefined, 'review-item correction')
      const header = line(make('b', '第 ' + (idx + 1) + ' 句 · ' + t.role), make('i'))
      if (t.samples) header.append(button('回听 ' + clock(t.start), () => play(t), 'outline'))
      card.append(header, pairedText(item.before, item.after))
      if (item.reason) card.append(make('p', item.reason, 'sub'))
      const finish = () => {
        card.remove()
        count()
      }
      const actions = line(button('保留原文', finish, 'outline'))
      if (item.flags.length) {
        card.append(make('p', '涉及' + item.flags.join('、') + '，请对照原话手动修改。', 'critical'))
        actions.append(
          button(
            '定位原句',
            () => {
              const box = $('turns').children[idx]?.querySelector('textarea')
              box?.focus()
              box?.scrollIntoView({ block: 'center' })
            },
            'outline',
          ),
        )
      } else {
        actions.append(
          button(
            '采用校对',
            async () => {
              await observe()
              if (
                busy ||
                working() ||
                locked ||
                epoch !== encounterEpoch ||
                !card.isConnected ||
                t.text !== item.before ||
                turns[idx] !== t
              ) {
                status('原句或就诊已变化，请重新核对。', true)
                return
              }
              t.correction = { before: t.text }
              t.text = item.after
              finish()
              renderTurns()
              await summarize(true)
              status('已更新第 ' + (idx + 1) + ' 句和草稿，保留手改栏目。')
            },
            'primary',
          ),
        )
      }
      card.append(actions)
      root.append(card)
    }
    count()
    tab('notes')
    status('请逐句核对。尚未修改问诊原文。')
  } finally {
    building = false
    update()
  }
}
bind('proofread', () => {
  if (!info.model) return openSettings('llm')
  confirmAction(
    '发送问诊原文进行文字校对？',
    '将向 ' +
      info.llm.name +
      ' / ' +
      info.llm.model +
      ' 发送当前模拟转写和发言者角色，不发送录音或六栏草稿。可能产生费用。确认后仅显示建议。',
    '发送并校对',
    runProofread,
  )
})
async function reviewModel() {
  await observe()
  if (locked) throw Error('患者已经切换，请重新核对。')
  clearReview()
  const epoch = encounterEpoch,
    version = revision,
    edits = fieldVersion,
    fields = fieldValues()
  const result = await call('model', { turns: segmentsForReview(), fields, target: info.llm })
  await observe()
  const stale = () => locked || epoch !== encounterEpoch || version !== revision
  if (stale() || edits !== fieldVersion || JSON.stringify(fields) !== JSON.stringify(fieldValues())) {
    status('记录已变化，未采用过期的核对结果。', true)
    return
  }
  tab('draft')
  const root = $('review')
  const issues = result.warnings.filter((w) => w.startsWith('服务'))
  const suggestions = result.suggestions || []
  const agreement = result.agreed?.map((k) => info.labels[k]).join('、')
  root.hidden = false
  root.append(
    make(
      'div',
      suggestions.length ? '核对建议 · 请逐项确认' : agreement ? '核对完成' : '没有可采用的核对建议',
      'review-heading',
    ),
  )
  if (agreement) root.append(make('div', agreement + '与草稿一致，请继续核对原话。', 'review-item'))
  for (const issue of issues) root.append(make('div', issue, 'review-item'))
  for (const item of suggestions) {
    const { key, before, value, sources } = item
    const card = make('div', undefined, 'review-item')
    const finish = () => {
      card.remove()
      if (!root.querySelector('button')) clearReview()
    }
    card.append(
      make('b', info.labels[key] + ' · ' + (value ? (before ? '修正' : '补充') : '移除')),
      make('p', '原值　' + (before || '空白')),
      make('p', '建议　' + (value || '清空本栏')),
      make('p', item.reason, 'sub'),
      ...sourceNodes(sources),
      line(
        button('保留原值', finish, 'outline'),
        button(
          sources.some((s) => s.role === '未区分') ? '确认属于患者并采用' : '采用',
          async () => {
            await observe()
            if (stale() || busy || working() || controls[key].box.value !== before || !card.isConnected) {
              clearReview()
              throw Error('草稿或就诊已变化，请重新复核。')
            }
            tentative.delete(key)
            acceptField(key, value, sources)
            finish()
            status('仅更新浮窗草稿，请核对后再填写。')
          },
          'primary',
        ),
      ),
    )
    root.append(card)
  }
  status('复核完成，' + suggestions.length + ' 条新建议，工作站未改动。')
}
function evidence(key) {
  const sources = acceptedSources.get(key) || draft?.sources[key] || []
  const body = sourceNodes(sources)
  if (sources.some((s) => /(?:前天|昨天|今天)[，, ]*(?:前天|昨天|今天)/.test(s.quote)))
    body.unshift(
      make('p', '原话里有两个日期。请先回听，若日期无法确定，请返回草稿删去日期后再核对。', 'advice'),
    )
  const version = revision,
    epoch = encounterEpoch,
    value = controls[key].box.value
  const confirm = tentative.has(key) && value.trim()
  if (confirm)
    body.unshift(
      make('p', '候选内容　' + value),
      make('p', '发言者未区分，请确认内容属于患者本人，并核对转写。'),
    )
  if (manual.has(key) && !acceptedSources.has(key))
    body.push(make('p', '栏目已手改，上方为本地提取依据，请核对。', 'sub'))
  modal(info.labels[key] + ' · 原话依据', body, [
    button(
      '查看问诊原文',
      () => {
        close()
        tab('notes')
      },
      confirm ? 'outline' : 'primary',
    ),
    ...(confirm
      ? [
          button(
            '确认属于患者并勾选',
            async () => {
              await observe()
              if (
                locked ||
                epoch !== encounterEpoch ||
                version !== revision ||
                value !== controls[key].box.value ||
                busy ||
                working()
              ) {
                close()
                throw Error('请在转写结束后重新核对当前就诊和草稿。')
              }
              tentative.delete(key)
              excluded.delete(key)
              clearReview()
              acceptField(key, value, sources)
              close()
              status('已核对' + info.labels[key] + '，尚未填写。')
            },
            'primary',
          ),
        ]
      : []),
  ])
}
// Navigation never clears a recording or a draft. The main process owns the actual target.
async function selectTarget(action, index = -1) {
  if (selecting || busy) return
  selecting = true
  $('modal').onclose = null
  update()
  close()
  status(
    action === 'list'
      ? '正在查看可见窗口…'
      : action === 'bind'
        ? '正在识别病历…'
        : '正在连接病历…',
  )
  try {
    let result
    try {
      result = await call('target', { action, index })
    } catch (err) {
      if (action === 'bind') {
        await observe()
        if (/timed out|超时/i.test(err.message)) throw Error('等待确认或识别超时，请保持窗口可见后重试。')
      }
      throw err
    }
    if (action === 'list') {
      const titles = Array.isArray(result.titles) ? result.titles : []
      if (!titles.length) {
        await call('cancelSelection')
        throw Error('没有可见的窗口，请先打开并显示病历窗口。')
      }
      // One screenshot card per visible window, like Win+Tab. Titles stay in
      // the DOM as text and every action is addressed by list index.
      const thumbs = Array.isArray(result.thumbs) ? result.thumbs : []
      let selected = -1
      const cards = []
      const grid = make('div', undefined, 'window-grid')
      grid.setAttribute('role', 'radiogroup')
      grid.setAttribute('aria-label', '病历窗口')
      titles.forEach((title, i) => {
        const preview = thumbs[i] || {}
        const card = make('button', undefined, 'window-card')
        card.type = 'button'
        card.dataset.index = String(i)
        card.setAttribute('role', 'radio')
        card.setAttribute('aria-checked', 'false')
        card.title = title
        const shot = make('span', undefined, 'window-shot')
        const blank = make('span', undefined, 'window-blank')
        const glyph = make('span', undefined, 'window-glyph')
        decorate(glyph, 'screen')
        blank.append(glyph, make('span', '暂无预览', 'window-blank-text'))
        shot.append(blank)
        if (typeof preview.image === 'string' && preview.image.startsWith('data:image/')) {
          const photo = make('img', undefined, 'window-photo')
          photo.alt = ''
          photo.draggable = false
          photo.onerror = () => photo.remove()
          photo.src = preview.image
          shot.append(photo)
        }
        const badge = make('span', undefined, 'window-check')
        decorate(badge, 'check')
        shot.append(badge)
        const caption = make('span', undefined, 'window-caption')
        if (typeof preview.icon === 'string' && preview.icon.startsWith('data:image/')) {
          const appIcon = make('img', undefined, 'window-appicon')
          appIcon.alt = ''
          appIcon.draggable = false
          appIcon.onerror = () => appIcon.remove()
          appIcon.src = preview.icon
          caption.append(appIcon)
        }
        caption.append(make('span', title, 'window-title'))
        card.append(shot, caption)
        card.onclick = () => choose(Number(card.dataset.index), false)
        card.onkeydown = (event) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
          if (!step || event.altKey || event.ctrlKey || event.metaKey) return
          event.preventDefault()
          choose(Math.max(0, Math.min(cards.length - 1, i + step)), true)
        }
        cards.push(card)
        grid.append(card)
      })
      const detail = [
        make('p', '① 先点选下面的病历窗口卡片　② 再点最下方绿色大按钮「确认并识别」。', 'sub bind-steps'),
        grid,
        make('p', '只读所选窗口的当前画面来定位输入栏，不要求病历上有门诊号。填写前会再核对一次。', 'sub'),
      ]
      const next = button('确认并识别', () => selectTarget('bind', selected), 'primary bind-confirm')
      decorate(next, 'check', '确认并识别')
      const updateNext = () => { next.disabled = selected < 0 }
      function choose(index, focus) {
        selected = index
        for (const card of cards) {
          const on = Number(card.dataset.index) === index
          card.classList.toggle('picked', on)
          card.setAttribute('aria-checked', String(on))
          if (on && focus) card.focus()
        }
        updateNext()
      }
      const current = Array.isArray(result.ids) ? result.ids.indexOf(result.current) : -1
      if (current >= 0) choose(current, false)
      else if (titles.length === 1) choose(0, false)
      updateNext()
      // 确认键放第一且通栏，避免落在弹窗角落找不到；取消与内置模拟病历作为次要操作。
      const actions = [
        next,
        button('取消', close, 'outline'),
        button('内置模拟病历', () => selectTarget('simulator'), 'outline'),
      ]
      modal('绑定病历窗口', detail, actions)
      $('modal').classList.add('bind-modal')
      $('modal').onclose = () => {
        if ($('modal').open) return
        $('modal').onclose = null
        if (!selecting) guard(() => call('cancelSelection'))
      }
      status('等待选择窗口。')
      return
    }
    state = bound = result
    if ($('ghost')) $('ghost').checked = false
    sm.patientChanged = false
    if (result?.source === 'cua') {
      if (result.needsLook || result.lookError)
        showTargetNotice('还没看清门诊病历上的栏目，请点一下「再看一眼门诊病历」。', {
          retry: true,
          simulator: true,
        })
      else hideTargetNotice()
    } else hideTargetNotice()
    changed()
    const values = Object.values(state.fields || {})
    status(
      state.source === 'none'
        ? '还需要绑定一个病历窗口。'
        : (action === 'bind' ? '已绑定 ' : '已连接 ') +
            values.length +
            ' 栏' +
            (state.name ? ' · ' + state.name : '') +
            ' · 核对后可写入',
    )
  } catch (error) {
    // 绑定失败必须让医生看见原因（例如还没打开门诊病历窗口）。
    const retry = action === 'bind' ? () => selectTarget('list') : () => selectTarget(action, index)
    showBanner(humanError(error), [
      { text: '重试', onClick: retry },
      { text: '知道了', onClick: hideBanner },
    ], true)
  } finally {
    selecting = false
    update()
  }
}
function chooseTarget() {
  return selectTarget('list')
}
// #target 按钮位于 #moreWindow 包装内，统一由 bindUi 的 #moreWindow 绑定，避免双触发。
bind('refresh', () => selectTarget('refresh'))
// 新接诊 / 重置本次：不弹二次确认（契约 §1.2），必要时清撤销历史。
async function reset({ fromImport = false } = {}) {
  if (!fromImport && importJob) {
    importJob.cancelled = true
    importJob.finished = true
    importJob.summarizePending = false
    importJob = null
    extracting = false
  }
  // 实时收音必须先停掉，且不能把旧分段的尾音 flush 到新的接诊里。
  await stopRecording({ flush: false })
  revision++
  encounterEpoch++
  sm.organizeEpoch++
  nextId = 1
  extracting = false
  manual.clear()
  tentative.clear()
  confirmed.clear()
  ignored.clear()
  excluded.clear()
  acceptedSources.clear()
  sm.draftVisit = ''
  draftVisit = ''
  sm.patientChanged = false
  sm.yielding = false
  sm.lastWrite = null
  sm.writeProgress = { index: 0, total: 0, count: 0, message: '' }
  hideToast()
  hideBanner()
  playing?.stop()
  playing = null
  clearTimeout(previewTimer)
  try {
    await call('clear')
  } catch {
    /* 撤销历史清理失败不阻塞新接诊 */
  }
  failed = 0
  // 不再自动打开或自动绑定病历窗口：只在医生明确点「绑定病历窗口」时连接。
  try {
    state = await call('inspect')
    bound = state
  } catch {
    /* 保留旧快照，行内提示 */
  }
  turns = []
  seconds = 0
  meter()
  if ($('ghost')) $('ghost').checked = false
  if ($('script')) $('script').value = ''
  if ($('query')) $('query').value = ''
  if ($('hits')) $('hits').replaceChildren()
  editing(false)
  renderTurns()
  draft = null
  await summarize().catch(() => {})
  if ($('ghost')?.checked) await refreshGhost().catch(() => {})
  closeSecondary()
  setState('idle')
  status('仅限仿真资料')
}
// 顶栏「新接诊」与抽屉「新接诊」共用：不弹二次确认；误点后可用 toast 撤销把原文和草稿放回浮窗。
// 恢复的草稿仍带着旧门诊号，若工作站已是新患者，会继续禁止写入，避免串患者。
let lastEncounterSnapshot = null
function newEncounter() {
  return guard(async () => {
    if (sm.state === 'writing') await call('stop').catch(() => {})
    const snapshot = {
      turns: turns.map((t) => ({ ...t })),
      seconds,
      draftVisit: sm.draftVisit || draftVisit || '',
      manual: Object.fromEntries(Object.entries(controls).map(([k, v]) => [k, v.box?.value || ''])),
      edited: [...manual],
    }
    await reset()
    if (snapshot.turns.length || Object.values(snapshot.manual).some((v) => v.trim())) {
      lastEncounterSnapshot = snapshot
      showToast('已接诊新患者', '撤销', () => restoreEncounterSnapshot(), 10000)
    }
  })
}
async function restoreEncounterSnapshot() {
  const snap = lastEncounterSnapshot
  if (!snap) return
  lastEncounterSnapshot = null
  if (sm.state === 'writing' || sm.state === 'listening') return
  turns = snap.turns.map((t) => ({ ...t }))
  nextId = Math.max(0, ...turns.map((t) => Number(t.id) || 0)) + 1
  seconds = snap.seconds || 0
  manual.clear()
  for (const k of snap.edited || []) manual.add(k)
  sm.draftVisit = snap.draftVisit || ''
  draftVisit = sm.draftVisit
  renderTurns()
  meter()
  await summarize().catch(() => {})
  for (const [k, v] of Object.entries(snap.manual || {})) {
    if (k === 'back' || !controls[k]) continue
    if (manual.has(k)) controls[k].box.value = v
  }
  recomputeFlags()
  setState('ready')
  render()
  showToast('已恢复上一次内容，请核对患者。', '知道了', hideToast, 4000)
}
function replaceIfNeeded(yes, fn) {
  const scriptText = $('script')?.value?.trim() || ''
  if (turns.length || manual.size || scriptText)
    confirmAction('替换当前记录？', '将清空本次浮窗里的问诊原文和草稿，已写入病历的内容不会被清除。', yes, fn)
  else return fn()
}
async function loadDemo() {
  await reset()
  turns = (await call('extract', info.demo)).turns
  nextId = turns.length + 1
  renderTurns()
  await summarize()
  setState('ready')
  status(Object.keys(chosen()).length ? '示例已整理，核对黄色栏后可写入。' : '示例已整理，没有可直接写入的空栏。')
}
// #new/#demo 旧按钮在抽屉包装节点内，统一由 #moreNew/#moreDemo 绑定。
function editing(on) {
  if (on) clearCorrections()
  const toggle = (id, hidden) => setHidden(id, hidden)
  toggle('proofread', on)
  toggle('script', !on)
  toggle('extract', !on)
  toggle('turns', on)
  toggle('ai', on)
  toggle('addLine', on)
  const editBtn = $('edit')
  if (editBtn) editBtn.textContent = on ? '取消编辑' : '编辑全文'
  const statement = $('statement')
  if (statement)
    statement.textContent = on
      ? '每行一句，可标医生、患者、家属、父亲、母亲或护士。'
      : '可逐段指定发言者。多人混在一段时，可回到草稿逐栏核对原话。'
  update()
}
function renderTurns() {
  const rows = $('turns')
  if (!rows) return
  rows.replaceChildren()
  if (!turns.length) {
    rows.append(button('粘贴问诊文本', () => $('edit')?.click(), 'outline'))
    return
  }
  for (const [idx, t] of turns.entries()) {
    const div = make('div', undefined, 'turn')
    const roles = ['未区分', '医生', '患者', '家属', '护士']
    const select = selector(
      roles.map((r) => [r, r]),
      t.role,
    )
    select.setAttribute('aria-label', '第' + (idx + 1) + '句发言者')
    select.onchange = () => {
      t.role = select.value
      renderTurns()
      guard(summarize)
      if (
        t.speaker?.startsWith('发言者') &&
        ['医生', '患者'].includes(t.role) &&
        turns.some((s) => s !== t && s.speaker === t.speaker && s.role === t.speaker)
      ) {
        confirmAction(
          '同组语音也改为' + t.role + '？',
          '声音分组可能有误。仅更新同组尚未确认的片段。',
          '更改同组',
          async () => {
            for (const s of turns) if (s.speaker === t.speaker && s.role === t.speaker) s.role = t.role
            renderTurns()
            await summarize()
          },
        )
      }
    }
    const meta = line(
      select,
      make(
        'span',
        t.label && t.label !== t.role ? '原标 ' + t.label : t.role === '家属' ? '待核对' : '',
        'sub',
      ),
      make('i'),
    )
    if (t.samples) meta.append(button('回听  ' + clock(t.start), () => play(t)))
    meta.append(
      button('移除', async () => {
        turns.splice(idx, 1)
        renderTurns()
        await summarize()
      }),
    )
    const txt = make('textarea')
    txt.rows = 1
    txt.value = t.text
    txt.maxLength = 3000
    txt.setAttribute('aria-label', '第' + (idx + 1) + '句原文')
    txt.oninput = () => {
      t.text = txt.value
      delete t.correction
      div.querySelector('.proof-history')?.remove()
      guard(summarize)
    }
    div.append(meta, txt)
    if (t.correction) {
      const details = make('details', undefined, 'proof-history sub')
      details.open = true
      details.append(
        make('summary', '已校对 · 查看修改前文字'),
        comparePair(t.correction.before, t.text, '修改前', '现在'),
        button(
          '撤销校对',
          async () => {
            await observe()
            if (working() || locked || busy || !div.isConnected || !t.correction) return
            t.text = t.correction.before
            delete t.correction
            renderTurns()
            await summarize()
            status('已还原这一句并更新草稿。')
          },
          'outline',
        ),
      )
      div.append(details)
    }
    rows.append(div)
  }
}
bind('edit', () => {
  if ($('script').hidden) {
    $('script').value = sourceText()
    editing(true)
    $('script').focus()
  } else {
    $('script').value = ''
    editing(false)
  }
})
bind('addLine', () => {
  clearCorrections()
  turns.push({ role: '未区分', text: '' })
  renderTurns()
  $('turns').lastElementChild.lastElementChild.focus()
})
bind('extract', async () => {
  const text = $('script').value.trim()
  if (!text) throw Error('原文为空，请输入内容。')
  const incoming = (await call('extract', text)).turns
  const used = new Set()
  turns = incoming.map((t, i) => {
    const old =
      turns[i]?.text === t.text
        ? turns[i]
        : turns.filter((x) => x.text === t.text).length === 1
          ? turns.find((x) => x.text === t.text)
          : null
    if (old && !used.has(old)) {
      used.add(old)
      return { ...old, role: t.role, label: old.label || t.label }
    }
    return { ...t, id: nextId++ }
  })
  $('script').value = ''
  editing(false)
  renderTurns()
  await summarize()
  tab('draft')
  status('已根据问诊原文更新。')
})
bind('aiDraft', () => (info.model ? $('ai').click() : openSettings('llm')))
bind('ai', () =>
  confirmAction(
    '发送模拟文本进行核对？',
    (turns.every((t) => t.role === '未区分')
      ? '仅将当前模拟转写文字发给 '
      : '将把当前转写、角色和六栏草稿发给 ') +
      (info.llm?.name || info.model.provider) +
      ' / ' +
      info.model.model +
      '。可能产生费用并留下请求记录。本次仅在点击后发送，请勿发送真实患者资料。',
    '仅发送本次文本',
    async () => {
      building = true
      update()
      status('正在核对六栏草稿…')
      try {
        await reviewModel()
      } finally {
        building = false
        update()
      }
    },
  ),
)
// Reference excerpts remain outside of the chart allowlist.
function citation(h) {
  const page = h.page ? (h.pageType === 'pdf' ? 'PDF 第 ' : '第 ') + h.page + ' 页' : '无页码'
  return ['《' + h.title + '》', h.edition, h.section, page].filter(Boolean).join(' · ')
}
function hit(h, short = false) {
  const card = make('div', undefined, 'hit')
  card.append(
    make('b', (short ? '相关原文  ·  ' : '') + (h.section || h.title)),
    make('div', citation(h), 'meta'),
    make('p', h.snippet),
  )
  const view = () =>
    modal(
      h.title,
      [make('div', citation(h) + '\n来源文件  ' + h.source, 'meta'), make('p', h.text)],
      [button('关闭', close, 'outline'), button('复制引用', copy, 'primary')],
    )
  const copy = async () => {
    const input = make('textarea')
    input.value = '“' + h.snippet + '”\n——' + citation(h) + '（' + h.source + '）'
    const parent = $('modal').open ? $('detail') : card
    parent.append(input)
    input.select()
    const ok = document.execCommand('copy')
    input.remove()
    if ($('modal').open) close()
    status(ok ? '原文与出处已复制，未写入病历。' : '复制失败，请手动选取。', !ok)
  }
  card.append(line(button('查看原文', view), button('复制引用', copy)))
  return card
}
async function search() {
  const queryEl = $('query')
  const hitsEl = $('hits')
  if (!queryEl || !hitsEl) return
  const q = queryEl.value.trim()
  const hits = await call('search', q)
  hitsEl.replaceChildren(
    ...(hits.length
      ? hits.map((h) => hit(h))
      : [make('p', '没有匹配的原文，试试「眼压」或导入资料。', 'sub')]),
  )
}
if ($('lookup'))
  $('lookup').onsubmit = (e) => {
    e.preventDefault()
    guard(search)
  }
async function browse() {
  tab('books')
  if ($('query')) $('query').value = draft?.fields?.chief || '眼压'
  await search()
}
bind('goRef', browse)
const booksTab = document.querySelector('[data-tab=books]')
if (booksTab)
  booksTab.addEventListener('click', () => guard(() => ($('query')?.value ? tab('books') : browse())))
async function library() {
  const body = [
    make(
      'p',
      '导入本地 TXT、MD 或有文字层的 PDF，每本最多 16 MiB。解析后的文本保存在本机，关闭浮窗后仍保留。',
      'sub',
    ),
  ]
  if (!info.pdf) body.push(make('p', '未检测到 pdftotext，当前仅支持 TXT 和 MD。', 'sub'))
  for (const book of await call('books')) {
    const row = line(make('span', book.title + ' · ' + (book.edition || book.format)), make('i'))
    if (!book.builtin)
      row.append(
        button('删除', () =>
          confirmAction('删除资料？', '仅删除本机检索副本，不改变原始文件。', '删除', async () => {
            await call('removeBook', book.id)
            await search()
            await summarize()
            await library()
          }),
        ),
      )
    body.push(row)
  }
  const file = make('input'),
    title = make('input'),
    edition = make('input'),
    hint = make('p', '', 'sub')
  file.type = 'file'
  file.accept = info.pdf ? '.md,.txt,.pdf' : '.md,.txt'
  title.placeholder = '书名（默认文件名）'
  edition.placeholder = '版本（可选）'
  body.push(make('label', '选择有权使用的参考资料'), file, make('label', '出处信息'), title, edition, hint)
  const submit = button(
    '导入',
    async () => {
      const f = file.files[0]
      if (!f || f.size > 16777216) {
        hint.textContent = '请选择不超过 16 MiB 的文件。'
        return
      }
      submit.disabled = true
      try {
        const url = await new Promise((ok, no) => {
          const reader = new FileReader()
          reader.onload = () => ok(reader.result)
          reader.onerror = () => no(Error('读取失败'))
          reader.readAsDataURL(f)
        })
        const result = await call('importBook', {
          filename: f.name,
          title: title.value,
          edition: edition.value,
          base64: url.split(',')[1],
        })
        close()
        await summarize()
        await search()
        status(result.duplicate ? '资料已在库中。' : '已导入 ' + result.title)
      } catch (e) {
        hint.textContent = e.message
      } finally {
        submit.disabled = false
      }
    },
    'primary',
  )
  modal('管理参考书', body, [button('返回', close, 'outline'), submit])
}
bind('library', library)
// Capture in 16 kHz frames. Audio is held only for the current visit.
function clock(s) {
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0')
}
let playback,
  microphone,
  audioCtx,
  processor,
  queue = Promise.resolve(),
  segment,
  amplitude = 0
async function play(t) {
  if (active) throw Error('请先结束录音，避免回声。')
  if (!playback) playback = new AudioContext({ sampleRate: 16000 })
  await playback.resume()
  playing?.stop()
  const b = playback.createBuffer(1, t.samples.length, 16000)
  b.copyToChannel(t.samples, 0)
  playing = playback.createBufferSource()
  playing.buffer = b
  playing.connect(playback.destination)
  playing.start()
}
function meter() {
  $('time').textContent = $('miniTime').textContent = clock(seconds)
  const ctx = $('wave').getContext('2d')
  ctx.clearRect(0, 0, 480, 92)
  ctx.fillStyle = '#7dd7ba'
  for (let j = 0; j < 64; j++) {
    const v =
      active && !paused
        ? Math.min(1, amplitude * 16) * (0.18 + 0.82 * Math.random())
        : 0.13 + Math.abs(Math.sin(j * 0.47) * Math.cos(j * 0.12)) * (j > 16 && j < 46 ? 0.75 : 0.34)
    const h = 5 + v * 71
    ctx.beginPath()
    ctx.roundRect(j * 7.5 + 1, 46 - h / 2, 4.5, h, 2.2)
    ctx.fill()
  }
}
setInterval(() => {
  if (active) meter()
}, 80)
function segmenter(accept) {
  let queue = [],
    silence = 0,
    voice = 0,
    length = 0,
    start = 0
  function flush() {
    if (voice >= 0.15) {
      const out = new Float32Array(length)
      let ptr = 0
      for (const b of queue) {
        out.set(b, ptr)
        ptr += b.length
      }
      accept(out, start)
    }
    queue = []
    silence = 0
    voice = 0
    length = 0
  }
  function add(frame) {
    let power = 0
    for (const x of frame) power += x * x
    amplitude = Math.sqrt(power / frame.length)
    const t = frame.length / 16000
    if (!length) start = seconds
    seconds += t
    queue.push(frame)
    length += frame.length
    if (amplitude > 0.007) {
      voice += t
      silence = 0
    } else silence += t
    if (!voice && length > 4800) {
      const removed = queue.shift()
      length -= removed.length
      start += removed.length / 16000
    }
    if (length >= 16000 * 15 || (voice && silence > 0.54)) flush()
  }
  return { add, flush }
}
let failed = 0
function recognizeParams(samples) {
  // 契约 §3.2：按 info.voice 真实通道选择本地档案 / 厂商档案。
  return {
    samples,
    engine: sm.voice?.mode || engine || info?.settings?.asr?.mode || 'local',
    localProfileId: sm.voice?.localProfileId || '',
    group,
  }
}
// 收音分段没有角色标记时，按常用门诊口语做保守判断：能明确看成问诊或症状陈述的，
// 自动分给医生/患者；拿不准的仍保留“未区分”，让对应栏标黄不自动写入。
function inferSpokenRole(text) {
  const s = String(text || '').replace(/\s+/g, '').trim()
  if (!s) return '未区分'
  const familySubject =
    /(?:我|俺)(?:家|的)?(?:小)?(?:孙子|孙女|外孙|外孙女|儿子|女儿|孩子|小孩|宝宝|老伴)/.test(s)
  if (familySubject && !/[你您]/.test(s) && /(?:眼|看|疼|痛|红|痒|模糊|流泪|畏光|分泌物|眼屎|视力)/.test(s)) return '家属'
  const asks =
    /[？?]$/.test(s) ||
    /(?:吗|呢|么)$/.test(s) ||
    /[你您](?:们)?(?:哪|有没有|是不是|多久|怎么|几天|以前|平时|现在|看|感觉|觉得|用|点|去过|做过|还有|有没有)/.test(s) ||
    /(?:有没有|有什么|多久了|多长时间|几天了|家族史|既往史|过敏史|用过什么药|视力怎么样)/.test(s)
  const examines =
    /(?:我看看|我看一下|看一下|看这里|看我|睁眼|闭眼|向上看|向下看|别眨眼|放松|遮住|挡住|张嘴|坐好|请坐|请)/.test(s)
  if (asks || examines) return '医生'
  const patientish =
    /^(?:我|俺)/.test(s) ||
    /(?:眼睛|右眼|左眼|双眼|看东西|视力|眼疼|眼痛|眼红|眼痒|眼干|模糊|流泪|畏光|异物感|眼胀|眼屎|分泌物|疼|痛|红|痒|干涩)/.test(s) ||
    /(?:三天|两天|一天|几天|一周|两周|半个月|一个月|上礼拜|昨天|今天|昨晚|早上|晚上|小时候|以前|没有|有|嗯|对|是)/.test(s)
  if (patientish) return '患者'
  return '未区分'
}
function enqueue(samples, start) {
  samples = samples.slice()
  const epoch = encounterEpoch
  waiting++
  update()
  queue = queue.then(async () => {
    try {
      if (epoch !== encounterEpoch) return
      const { text, speaker } = await call('recognize', recognizeParams(samples))
      await observe().catch(() => {})
      if (epoch !== encounterEpoch || locked) return
      if (!text || !text.trim()) throw Error('没有听清这段内容。')
      turns.push({ text: text.trim(), role: inferSpokenRole(text), label: speaker, speaker, samples, start })
      renderTurns()
      // 分段到达即自动整理六栏，不停 listening、不需点击（契约 §1.2）。
      try {
        await summarize()
      } catch (error) {
        extractionError = '原文已保留，草稿整理没完成。' + humanError(error)
      }
      renderCaption()
    } catch (e) {
      if (epoch !== encounterEpoch || locked) return
      failed++
      const placeholder = { text: '', role: '未区分', samples, start, failed: true }
      turns.push(placeholder)
      renderTurns()
      showBanner(
        humanError(e) + ' 可以重试这一段，或先看原文。',
        [
          {
            text: '重试本段',
            onClick: () => {
              const idx = turns.indexOf(placeholder)
              if (idx >= 0) turns.splice(idx, 1)
              renderTurns()
              enqueue(samples, start)
            },
          },
          { text: '查看原文', onClick: () => openSecondary('notes') },
        ],
        true,
      )
    } finally {
      waiting--
      update()
      if (!waiting && sm.state === 'listening') renderCaption()
    }
  })
}
function whenQueueIdle() {
  return Promise.resolve(queue).then(() => {
    if (waiting > 0) return whenQueueIdle()
  })
}
// 底层收音：沿用 mic.js AudioWorklet 与现有录音 IPC，不落盘。
async function startRecording() {
  transcribing = true
  update()
  failed = 0
  try {
    if (!(await call('mic'))) throw Error('还没有获得麦克风权限，可以在系统设置里允许，或先用文字输入。')
    playing?.stop()
    microphone = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    audioCtx = new AudioContext({ sampleRate: 16000 })
    await audioCtx.audioWorklet.addModule('mic.js')
    if (audioCtx.sampleRate !== 16000) throw Error('录音设备不支持 16 kHz，可以改用导入录音。')
    processor = new AudioWorkletNode(audioCtx, 'clinic-mic')
    segment = segmenter(enqueue)
    processor.port.onmessage = ({ data }) => {
      if (!active || sm.paused) return
      segment.add(data)
      if (seconds >= 3600) guard(endConsultation)
    }
    audioCtx.createMediaStreamSource(microphone).connect(processor)
    processor.connect(audioCtx.destination)
    await audioCtx.resume()
    active = true
    paused = false
    sm.paused = false
  } catch (e) {
    await stopRecording()
    throw e
  } finally {
    transcribing = false
    update()
  }
}
// 底层停收音（不决定主状态，调用方负责迁移）。
async function stopRecording({ flush = true } = {}) {
  const hadCapture = active
  active = false
  paused = false
  sm.paused = false
  if (flush && hadCapture) segment?.flush()
  processor?.disconnect()
  microphone?.getTracks().forEach((t) => t.stop())
  if (audioCtx && audioCtx.state !== 'closed') await audioCtx.close()
  microphone = null
  processor = null
  audioCtx = null
  segment = null
  meter()
  update()
}
// 语音是否可用：以主进程 info.voice 为准，旧 info 做兼容推断。
function voiceReady() {
  if (sm.voice && typeof sm.voice.ready === 'boolean') return sm.voice.ready
  const asr = info?.settings?.asr
  const config = asr || {}
  const localProfile = config.localProfiles?.find((item) => item.id === config.activeLocalProfileId)
  const profile = config.profiles?.find((item) => item.id === config.activeProfileId)
  if (engine === 'local') return !!localProfile
  if (engine === 'dsh') return ['standby', 'ready'].includes(info?.localVoice)
  if (engine === 'api') return !!(profile?.baseUrl && profile?.model)
  return false
}
function voiceNotReadyNotice() {
  sm.voiceIssue = true
  showBanner(
    '语音还没准备好 · 去准备',
    [
      { text: '去准备', onClick: () => openSettings('asr') },
      { text: '输入文字', onClick: focusQuickInput },
    ],
    true,
  )
}
// 主路径第 1 步：开始问诊（#record 或空格）。
async function startConsultation() {
  await bootDone
  if (importJob || sm.state === 'listening' || sm.state === 'organizing' || sm.state === 'writing') return
  if (!voiceReady()) {
    voiceNotReadyNotice()
    setState('idle')
    return
  }
  hideBanner()
  // 不自动打开或绑定病历窗口；未绑定时照常问诊，写入前再提示绑定。
  if (importJob) return
  try {
    await observe()
  } catch {
    /* 读取当前窗口快照失败不阻断收音，写入前还会再核对 */
  }
  if (sm.patientChanged) await reset()
  try {
    await startRecording()
  } catch (e) {
    setState('error')
    showBanner(
      humanError(e),
      [
        { text: '重试', onClick: startConsultation },
        { text: '输入文字', onClick: focusQuickInput },
        { text: '去准备', onClick: () => openSettings('asr') },
      ],
      true,
    )
    return
  }
  setState('listening', { paused: false, userStop: false, yielding: false })
}
// 主路径第 2 步：结束问诊 → 等队列 → 本地整理 → 静默原文整理 → ready。
async function endConsultation() {
  if (sm.state !== 'listening') return
  const epoch = sm.organizeEpoch
  setState('organizing', { yielding: false })
  try {
    await stopRecording()
    await whenQueueIdle()
    if (epoch !== sm.organizeEpoch) return // Esc 取消过期整理
    try {
      await summarize()
    } catch (e) {
      extractionError = '草稿整理没完成，原文已保留。' + humanError(e)
    }
    if (epoch !== sm.organizeEpoch) return
    const hasContent =
      turns.some((t) => (t.text || '').trim()) || Object.values(draft?.fields || {}).some((v) => (v || '').trim())
    if (!hasContent) {
      setState('error')
      showBanner(
        '这次没有听到可用内容。可以查看原文，或直接输入文字。',
        [
          { text: '查看原文', onClick: () => openSecondary('notes') },
          { text: '输入文字', onClick: focusQuickInput },
        ],
        true,
      )
      return
    }
    // 本地规则先出草稿并立即允许写入（结束 2 秒内可见）；原文整理在后台静默进行，不阻塞主流程。
    setState('ready')
    if (Object.keys(chosen()).length) hideBanner()
    else
      showBanner('没有可写入的空栏：拿不准的栏请先核对，已有内容的栏会保留。', [
        { text: '查看原文', onClick: () => openSecondary('notes') },
      ])
    if (info.llm?.ready) void autoProofread(epoch)
  } catch (e) {
    if (epoch !== sm.organizeEpoch) return
    setState('error')
    showBanner(humanError(e), [{ text: '查看原文', onClick: () => openSecondary('notes') }], true)
  }
}
// 已配置语言整理服务时静默自动核对原文；失败/超时只给不阻塞提示（契约 §1.2）。
async function autoProofread(epoch) {
  if (!info.llm?.ready || !turns.some((t) => (t.text || '').trim())) return
  const submitted = segmentsForReview()
  try {
    const result = await Promise.race([
      call('model', { task: 'proofread', turns: submitted, target: info.llm }),
      new Promise((_, reject) => setTimeout(() => reject(Error('整理超时')), 6000)),
    ])
    if (epoch !== sm.organizeEpoch || sm.state !== 'ready') return
    let applied = 0
    const riskyIds = new Set()
    for (const item of result.corrections || []) {
      if (item.flags?.length) {
        // 眼别/数字/单位/药名有改动候选：保留原文，只把相关栏标黄请医生核对。
        if (item.id != null) riskyIds.add(item.id)
        continue
      }
      const t = turns.find((x) => x.id === item.id)
      if (!t || t.text !== item.before) continue
      t.correction = { before: t.text }
      t.text = item.after
      applied++
    }
    if (applied) {
      renderTurns()
      await summarize(true)
    }
    if (riskyIds.size && epoch === sm.organizeEpoch && sm.state === 'ready' && draft) {
      draft.uncertain = draft.uncertain || {}
      for (const [key, refs] of Object.entries(draft.sources || {})) {
        if ((refs || []).some((s) => riskyIds.has(s.id))) draft.uncertain[key] = true
      }
      recomputeFlags()
      renderCards()
      render()
    }
  } catch {
    if (epoch !== sm.organizeEpoch || sm.state !== 'ready') return
    showBanner('原文整理这次没有完成，不影响继续；', [
      { text: '查看原文', onClick: () => openSecondary('notes') },
    ])
  }
}
function togglePause() {
  if (sm.state !== 'listening' || !microphone) return
  sm.paused = !sm.paused
  paused = sm.paused
  microphone.getAudioTracks().forEach((t) => (t.enabled = !sm.paused))
  if (sm.paused) segment?.flush()
  setState('listening', { paused: sm.paused })
}
function triggerUpload() {
  if (!clinicApi) return
  if (importJob || selecting || busy || working() || sm.state === 'writing' || filePicking) return
  const input = $('audioFile')
  if (!input) return
  filePicking = true
  input.click()
  // 有的系统文件选择框不触发 cancel 事件；短时间后自动解除，避免入口永久失效。
  setTimeout(() => {
    filePicking = false
  }, 1500)
}
function yieldToUi() {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.close()
        resolve()
      }
      channel.port2.postMessage(0)
    } else setTimeout(resolve, 0)
  })
}
function showImportFailure(text, actionText = '换一个文件', actionExtra = []) {
  const actions = [{ text: actionText, onClick: triggerUpload }, ...actionExtra]
  showBanner(text, actions, true)
}
async function applyImportRoles(job, epoch, allowFinished = false) {
  if (!turns.length || epoch !== encounterEpoch) return
  if (!allowFinished && (job.cancelled || job.finished)) return
  try {
    const result = await call('roles', { turns: segmentsForReview() })
    if (epoch !== encounterEpoch) return
    if (!allowFinished && (job.cancelled || job.finished)) return
    if (!Array.isArray(result)) return
    const byId = new Map(result.map((item) => [item.id, item]))
    for (const turn of turns) {
      const row = byId.get(turn.id)
      if (!row || typeof row.role !== 'string') continue
      turn.role = row.role
      if (row.role === '家属') turn.label = '家属'
      else if (row.role !== '未区分') turn.label = row.role
      else turn.label = turn.speaker || '未区分'
    }
    renderTurns()
  } catch {
    /* 内容规则兜底已写在 inferSpokenRole，角色服务失败不影响原文 */
  }
}
function startImportSummarize(job, epoch) {
  job.summarizePending = true
  if (job.summarizing) return
  job.summarizing = true
  job.summaryChain = (async () => {
    while (job.summarizePending && !job.cancelled && !job.finished && epoch === encounterEpoch) {
      job.summarizePending = false
      await applyImportRoles(job, epoch)
      if (job.cancelled || job.finished || epoch !== encounterEpoch) break
      try {
        await summarize(true)
      } catch (error) {
        extractionError = '原文已保留，草稿整理没完成。' + humanError(error)
        render()
      }
    }
    job.summarizing = false
  })()
}
async function finishImport(job, { cancelled = false, error = null } = {}) {
  if (job.finished) return
  const wasOrganizing = sm.state === 'organizing'
  job.finished = true
  clearInterval(job.timer)
  job.summarizePending = false
  job.cancelled = !!(cancelled || job.cancelled)
  if (importJob === job) importJob = null
  extracting = false
  // 取消时不等待旧整理链（它可能还在等模型）；下面 revision++ 会让它的结果过期。
  if (job.summarizing && !job.cancelled) {
    try {
      await job.summaryChain
    } catch {
      /* 旧整理链失败不阻断收尾 */
    }
  }
  const epoch = encounterEpoch
  // 取消或收尾时让旧整理结果失效，再按已经落下的原文重新整理一次。
  revision++
  await applyImportRoles(job, epoch, true)
  const hasText = turns.some((t) => (t.text || '').trim())
  if (epoch === encounterEpoch && hasText) {
    try {
      await summarize(true)
    } catch (failure) {
      extractionError = '原文已保留，草稿整理没完成。' + humanError(failure)
    }
  }
  if (epoch !== encounterEpoch) {
    render()
    return
  }
  const hasField = Object.values(draft?.fields || {}).some((v) => (v || '').trim())
  if (hasText || hasField) {
    seconds = Math.round(job.cancelled ? job.heardSeconds : job.totalSeconds)
    meter()
    setState('ready')
    renderCaption()
    if (Object.keys(chosen()).length) hideBanner()
    else
      showBanner('没有可写入的空栏：拿不准的栏请先核对，已有内容的栏会保留。', [
        { text: '查看原文', onClick: () => openSecondary('notes') },
      ])
    if (info?.llm?.ready && turns.length) void autoProofread(sm.organizeEpoch)
    if (job.failed > 0 && !job.cancelled)
      showToast('有 ' + job.failed + ' 段没听清，已保留其余内容。', '', null, 5000)
  } else {
    setState('idle')
    const msg = job.cancelled
      ? '已取消，已转写的内容还不够一栏。可以查看原文，或换一段录音再试。'
      : '这段录音里没有听出可用内容，可以换一段试试，或直接输入文字。'
    const actions = [
      { text: '换一个文件', onClick: triggerUpload },
      { text: '查看原文', onClick: () => openSecondary('notes') },
      { text: '输入文字', onClick: focusQuickInput },
    ]
    showBanner(error && !job.cancelled ? '这段录音处理时中断了，可以重试或换一个文件。' : msg, actions, true)
  }
}
async function cancelImport() {
  const job = importJob
  if (!job || job.cancelled) return
  job.cancelled = true
  job.summarizePending = false
  extracting = false
  // 排队中还没开始的分段不再送转写；已经返回但还没轮到提交的结果要保留。
  job.dropPending?.()
  if (job.settled) {
    await Promise.race([
      job.settled(),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ])
  }
  await finishImport(job, { cancelled: true })
}
async function importAudioFile(file) {
  const C = window.ClinicAudioImport
  if (!C) {
    showImportFailure('当前窗口暂不支持导入录音。', '知道了', [])
    return
  }
  if (importJob || sm.state === 'writing') return
  const sizeLimit = C.validateImportFile({ size: file.size })
  if (!sizeLimit.ok) {
    showImportFailure(sizeLimit.text, sizeLimit.action || '换一个文件', [
      { text: '输入文字', onClick: focusQuickInput },
    ])
    return
  }
  const job = {
    id: ++importSeq,
    phase: 'decoding',
    cancelled: false,
    finished: false,
    totalSeconds: 0,
    heardSeconds: 0,
    failed: 0,
    completed: new Map(),
    nextCommit: 0,
    nextSegment: 0,
    summarizing: false,
    summarizePending: false,
    summaryChain: Promise.resolve(),
  }
  importJob = job
  // 导入开始后立刻进入整理态并停掉实时收音，避免两路音频同时占用识别队列。
  if (sm.state === 'listening') await stopRecording({ flush: false })
  setState('organizing', { yielding: false, userStop: false })
  const startEpoch = encounterEpoch
  render()
  let audio
  try {
    const context = new OfflineAudioContext(1, 1, 16000)
    const buffer = await file.arrayBuffer()
    audio = await context.decodeAudioData(buffer)
  } catch {
    if (importJob === job) importJob = null
    if (sm.state === 'organizing') setState('idle')
    const msg = C.decodeFailureCopy()
    showImportFailure(msg.text, msg.action, [{ text: '输入文字', onClick: focusQuickInput }])
    render()
    return
  }
  if (importJob !== job || job.cancelled || startEpoch !== encounterEpoch) {
    if (importJob === job) importJob = null
    render()
    return
  }
  let mono
  try {
    const channels = []
    for (let c = 0; c < audio.numberOfChannels; c++) channels.push(audio.getChannelData(c))
    mono = C.mixToMono(channels)
  } catch {
    importJob = null
    const msg = C.decodeFailureCopy()
    showImportFailure(msg.text, msg.action, [{ text: '输入文字', onClick: focusQuickInput }])
    render()
    return
  }
  const duration = mono.length / C.SAMPLE_RATE
  const durationLimit = C.validateImportFile({ size: file.size, duration })
  if (!durationLimit.ok) {
    importJob = null
    showImportFailure(durationLimit.text, durationLimit.action || '换一个文件', [
      { text: '输入文字', onClick: focusQuickInput },
    ])
    render()
    return
  }
  if (!(duration > 0)) {
    importJob = null
    const msg = C.decodeFailureCopy()
    showImportFailure(msg.text, msg.action, [{ text: '输入文字', onClick: focusQuickInput }])
    render()
    return
  }
  job.totalSeconds = duration
  await reset({ fromImport: true })
  if (importJob !== job || job.cancelled) return
  const epoch = encounterEpoch
  group = true
  extracting = false
  job.phase = 'transcribing'
  hideBanner()
  setState('organizing', { yielding: false, userStop: false })
  job.timer = setInterval(() => {
    if (importJob === job && !job.finished) renderCaption()
  }, 250)
  renderCaption()
  const scanner = C.createVadScanner({ sampleRate: C.SAMPLE_RATE })
  const scanStep = C.SAMPLE_RATE * 4
  const queue = []
  let activeWorkers = 0
  let idleResolve = null
  const concurrency = C.concurrencyFor(sm.voice?.mode || engine || info?.settings?.asr?.mode || 'local')
  const workersIdle = () =>
    activeWorkers === 0 && (job.cancelled || !queue.length)
      ? Promise.resolve()
      : new Promise((resolve) => {
          idleResolve = resolve
        })
  job.settled = workersIdle
  job.dropPending = () => {
    for (const task of queue.splice(0)) job.completed.set(task.index, null)
  }
  const pump = () => {
    while (!job.cancelled && !job.finished && activeWorkers < concurrency && queue.length) {
      const task = queue.shift()
      activeWorkers++
      transcribeTask(task)
        .catch(() => {})
        .finally(() => {
          activeWorkers--
          pump()
          if (activeWorkers === 0 && !queue.length) {
            const resolver = idleResolve
            idleResolve = null
            resolver?.()
          }
        })
    }
  }
  const transcribeTask = async ({ index, seg, samples }) => {
    let text = ''
    let speaker = '未区分'
    const startedAt = Date.now()
    try {
      const result = await call('recognize', recognizeParams(samples))
      text = C.cleanTranscriptText(result?.text || '')
      speaker = result?.speaker || '未区分'
    } catch {
      if (!job.cancelled) job.failed++
    }
    // 已经返回的结果（包括取消那一刻正在跑的段落）照常提交；只丢弃还没开始的排队段。
    if (job.finished || epoch !== encounterEpoch) return
    job.completed.set(index, text ? { text, speaker, samples, start: seg.start, startedAt } : null)
    let added = false
    while (job.completed.has(job.nextCommit)) {
      const item = job.completed.get(job.nextCommit)
      job.completed.delete(job.nextCommit)
      job.nextCommit++
      if (!item) continue
      turns.push({
        id: nextId++,
        text: item.text,
        role: inferSpokenRole(item.text),
        label: item.speaker || '未区分',
        speaker: item.speaker || '未区分',
        samples: item.samples,
        start: item.start,
      })
      added = true
    }
    if (added) {
      renderTurns()
      if (!job.cancelled) startImportSummarize(job, epoch)
    }
    renderCaption()
    meter()
  }
  const addSegments = (segments) => {
    for (const seg of segments) {
      const startSample = Math.max(0, Math.min(mono.length, seg.startSample))
      const endSample = Math.max(startSample + 1, Math.min(mono.length, seg.endSample))
      queue.push({
        index: job.nextSegment++,
        seg: {
          ...seg,
          start: startSample / C.SAMPLE_RATE,
          end: endSample / C.SAMPLE_RATE,
        },
        samples: mono.subarray(startSample, endSample),
      })
    }
    pump()
  }
  try {
    for (let offset = 0; offset < mono.length; offset += scanStep) {
      if (job.cancelled || job.finished) break
      if (epoch !== encounterEpoch) {
        job.cancelled = true
        break
      }
      const chunk = mono.subarray(offset, Math.min(mono.length, offset + scanStep))
      addSegments(scanner.push(chunk, offset))
      // 以扫描到的音频位置作为进度，而不是按完成顺序累加，避免进度倒退或跳跃。
      job.heardSeconds = Math.min(job.totalSeconds, (offset + chunk.length) / C.SAMPLE_RATE)
      seconds = Math.round(job.heardSeconds)
      meter()
      if (queue.length > 24) await new Promise((resolve) => setTimeout(resolve, 40))
      else await yieldToUi()
    }
    if (!job.cancelled && !job.finished) {
      addSegments(scanner.flush(mono.length))
      pump()
      await workersIdle()
      if (!job.cancelled && !job.finished) await finishImport(job, { cancelled: false })
    }
  } catch (failure) {
    if (!job.cancelled && !job.finished) {
      job.cancelled = true
      await finishImport(job, { cancelled: true, error: failure })
    }
  }
}
bind('record', onMainAction)
bind('pause', togglePause)
bind('importCancel', cancelImport)
// #upload 旧按钮在 #moreUpload 包装内，统一由 bindUi 绑定。
if ($('audioFile'))
  $('audioFile').onchange = () => {
    const input = $('audioFile')
    filePicking = false
    const file = input.files[0]
    input.value = ''
    if (!file || importJob) return
    guard(() => importAudioFile(file))
  }
function helpSection(title, content, open = false) {
  const section = document.createElement('details'),
    body = make('div', undefined, 'help-section-body')
  section.className = 'help-section'
  section.open = open
  section.append(make('summary', title))
  for (const item of content) body.append(typeof item === 'string' ? make('p', item) : item)
  section.append(body)
  return section
}
function helpSteps(items) {
  const list = make('ol', undefined, 'help-steps')
  for (const item of items) list.append(make('li', item))
  return list
}
function showHelp() {
  const asr = info?.settings?.asr,
    local = asr?.localProfiles?.find((item) => item.id === asr.activeLocalProfileId),
    api = asr?.profiles?.find((item) => item.id === asr.activeProfileId),
    voiceLabel =
      info?.voice?.label ||
      (asr?.mode === 'local'
        ? '本机 · ' + (local?.name || '未选择')
        : asr?.mode === 'dsh'
          ? '本机 · SenseVoice'
          : asr?.mode === 'api'
            ? '语音接口 · ' + (api?.name || '未选择')
            : '语音还没准备好'),
    textLabel = info?.llm?.ready ? '已就绪' : '未配置（不影响听写和写入）',
    statusCard = make('div', undefined, 'help-status'),
    content = [
      helpSection(
        '一分钟开始',
        [
          helpSteps([
            '打开浮窗不会自动打开或绑定病历窗口。先在电脑上打开「门诊病历」，再点“更多… → 绑定病历窗口”选择它，识别完六栏后顶栏会显示“写入：门诊病历”。要离线练习，可在绑定弹窗里点“内置模拟病历”手动打开。',
            '第一步：点“开始问诊”（或按空格），直接说话；字幕带会滚动显示最近两句，停顿后六栏草稿自动更新，不用点击。',
            '第二步：点“结束问诊”。等转写完成并自动整理草稿，病历上会先出现浅绿预览；若已配置文字整理，会在后台安静核对原文，没配也不影响继续。',
            '第三步：核对黄色“拿不准”的栏（点栏下“确认无误”直接确认，或点“忽略”本次不写；想看依据可点“看原话”），已有内容的栏会保留原内容。然后点“写入病历”（或 Ctrl+Enter），会像医生逐字填写一样一栏一栏写入。',
            '写入时如果有键鼠操作，会先让给你并显示“已让位给你 · 继续 / 撤销”；按 Esc 可立即停止，停在当前位置，已完整写入的栏仍可整批撤销。',
            '写入完成后底栏主按钮变成“再次填入”：留在当前患者，病历里哪栏为空就再填哪栏（比如在病历里清空某栏后再填）。要换下一位患者，请点顶栏或“更多…”里的“新接诊”。',
            '顶栏出现“新接诊”表示工作站换了患者，或医生写完后要接诊下一位，点一下清空本次并绑定新患者，不会弹确认。',
            '“更多…”里保留了问诊原文、参考书、导入录音、载入示例、绑定病历窗口、设置、使用帮助和撤销等全部入口；打开二级页不会打断后台录音或写入。',
          ]),
          make(
            'p',
            '写入后 10 秒内可点提示条上的“撤销”整批恢复；若写入后人工改过其中某一栏，为保护人工修改，整批撤销会被拒绝并说明原因。',
          ),
        ],
        true,
      ),
      helpSection('听写与文字整理', [
        helpSteps([
          '打开浮窗会自动选好听写方式：上次成功用过的本机听写 → 本机已准备好的听写 → 已配置的语音接口。不需要先选语言、选文件或选示例。',
          '需要更换时，点标题栏的设置图标进入“语音听写”。可以添加本机听写或语音接口，点“测试当前配置”检查是否可用；密钥只保存在本机并加密，页面只显示是否已保存和末四位。',
          '没准备好时，字幕带旁会出现“语音还没准备好 · 去准备”，不拦着问诊；也可以点“键入文字”，直接粘贴“医生：… / 患者：…”的模拟对话，走同一套整理、预览和写入。',
          '文字整理没配置时会安静跳过，只按本地规则整理草稿；配置后结束问诊会自动核对原文。涉及眼别、数字、否定词的改动会留给你在“问诊原文”里逐句确认。',
        ]),
        make(
          'p',
          '录音只在本次问诊中临时使用，不保存到磁盘。只有模拟转写文字会发给已配置的服务；没有配置时不会外发任何内容。',
        ),
      ]),
      helpSection('写入边界与隐私', [
        make(
          'p',
          '只允许写入主诉、现病史、既往史、过敏史、体格检查、辅助检查结果六栏。诊断、处置、处方和签名始终由医生本人填写，这里不会碰。',
        ),
        helpSteps([
          '已有内容的栏一律跳过并显示“保留原内容”，不会覆盖；写入后回读对不上会立刻停下并给出一句人话。',
          '拿不准的栏（内容没把握、说话人没分清、家属转述）会标黄且默认不写入，点“看原话”核对后才会写入，或点“忽略”本次不写。',
          '工作站换患者后写入会锁住并提示，点“新接诊”绑定新患者后才能继续；病历上有弹窗时也会先停下等你关闭。',
          '眼别、数字、单位、否定和改口要结合原话核对；本项目只用于仿真演练，不连接真实医院系统。',
        ]),
      ]),
      helpSection('“更多…”里的入口', [
        helpSteps([
          '问诊原文：查看全程文字、回听录音、调整每句话是谁说的、编辑全文、逐句保留原文或撤销纠偏。',
          '参考书：检索和导入参考资料，引用内容与患者原话分开显示。',
          '导入录音、载入示例：没有麦克风或想复测时使用，导入后同样自动整理草稿。',
          '绑定病历窗口：沿用的是原来的“外部窗口识别”流程——列出当前可见窗口的缩略图，点选病历窗口后按弹窗底部通栏的“确认并识别”看清六栏；要换窗口时再点一次“绑定病历窗口”重新选择即可。',
          '撤销：可整批撤销最近一次写入；在提示条上点“撤销”更快捷。',
        ]),
      ]),
      helpSection('常见问题', [
        make('p', '启动后没有自动打开门诊病历：先在电脑上打开「门诊病历」，再点“更多… → 绑定病历窗口”选择它即可。'),
        make('p', '点“开始问诊”提示语音还没准备好：点“去准备”检查听写方式，或直接点“键入文字”继续。'),
        make('p', '结束问诊后说没听到可用内容：可以查看问诊原文，或直接键入/粘贴一段对话重新整理。'),
        make('p', '某栏标黄不能写：这一栏拿不准，点栏下“确认无误”直接确认（或点“看原话”核对后确认），或点“忽略”本次不写。'),
        make('p', '撤销被拒绝：写入后该栏被人工改过，为保护你的修改不会整批撤销；可以直接手动改回。'),
        make('p', '写入写到一半停下：点“继续”接着写，或点“撤销”清掉已完整写入的栏；停在半个字的那一栏请核对后手动补全。'),
      ]),
    ]
  statusCard.append(make('b', '当前状态'), make('p', '当前听写：' + voiceLabel), make('p', '文字整理：' + textLabel))
  content.unshift(statusCard)
  modal('使用帮助', content, [button('知道了', close, 'primary')])
  $('modal').classList.add('help-modal')
}
bind('help', showHelp)

const asrPresets = [
    { name: 'OpenAI Whisper', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1', language: 'zh' },
    {
      name: 'Groq Whisper',
      baseUrl: 'https://api.groq.com/openai/v1',
      model: 'whisper-large-v3-turbo',
      language: 'zh',
    },
    {
      name: '硅基流动 SenseVoice',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'FunAudioLLM/SenseVoiceSmall',
      language: 'zh',
    },
    { name: '自定义 ASR', baseUrl: '', model: '', language: 'zh' },
  ],
  llmPresets = [
    { name: 'DeepSeek API', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' },
    { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
    { name: '本地兼容服务', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
    { name: '自定义服务', baseUrl: '', model: '' },
  ],
  localAsrPresets = [
    {
      name: '内置 SenseVoiceSmall',
      modelType: 'sensevoice',
      modelDir: '',
      modelFile: 'model.int8.onnx',
      tokensFile: 'tokens.txt',
      language: 'zh',
      threads: 3,
      provider: 'cpu',
      useInverseTextNormalization: true,
    },
    {
      name: 'Paraformer',
      modelType: 'paraformer',
      modelDir: '',
      modelFile: 'model.onnx',
      tokensFile: 'tokens.txt',
      language: 'zh',
      threads: 3,
      provider: 'cpu',
    },
    {
      name: 'Whisper ONNX',
      modelType: 'whisper',
      modelDir: '',
      encoderFile: 'encoder.onnx',
      decoderFile: 'decoder.onnx',
      language: 'zh',
      threads: 3,
      provider: 'cpu',
      task: 'transcribe',
      tailPaddings: 1000,
    },
    {
      name: 'Zipformer Transducer',
      modelType: 'transducer',
      modelDir: '',
      encoderFile: 'encoder.onnx',
      decoderFile: 'decoder.onnx',
      joinerFile: 'joiner.onnx',
      tokensFile: 'tokens.txt',
      language: 'zh',
      threads: 3,
      provider: 'cpu',
    },
    {
      name: 'Qwen3-ASR（本地 Python）',
      modelType: 'qwen3-asr',
      modelDir: '',
      pythonPath: '',
      language: 'zh',
      provider: 'cpu',
      dtype: 'float32',
      threads: 4,
      maxNewTokens: 512,
    },
  ],
  asrLanguages = [
    ['zh', '中文'],
    ['auto', '自动检测'],
    ['en', '英语'],
    ['yue', '粤语'],
    ['ja', '日语'],
    ['ko', '韩语'],
  ]
let settingsUi

function profileKey() {
  return 'provider-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7)
}
function settingsField(label, control, hint) {
  const wrap = make('div', undefined, 'settings-field')
  wrap.append(make('label', label), control)
  if (hint) wrap.append(make('small', hint))
  return wrap
}
function inputControl(value, type = 'text', placeholder = '') {
  const input = make('input')
  input.type = type
  input.value = value ?? ''
  input.placeholder = placeholder
  input.autocomplete = 'off'
  input.spellcheck = false
  return input
}
function settingsTabs() {
  const tabs = make('div', undefined, 'settings-tabs'),
    asr = make('button', '语音识别 ASR', 'settings-tab' + (settingsUi.tab === 'asr' ? ' active' : '')),
    llm = make('button', '语言服务 LLM', 'settings-tab' + (settingsUi.tab === 'llm' ? ' active' : ''))
  for (const tab of [asr, llm]) tab.type = 'button'
  asr.onclick = () => {
    settingsUi.tab = 'asr'
    renderSettings()
  }
  llm.onclick = () => {
    settingsUi.tab = 'llm'
    renderSettings()
  }
  tabs.append(asr, llm)
  return tabs
}
function modeCard({ value, title, desc, active, onClick }) {
  const card = make('button', undefined, 'provider-mode' + (active ? ' active' : ''))
  card.type = 'button'
  card.setAttribute('aria-pressed', String(active))
  card.append(make('b', title), make('span', desc))
  card.onclick = onClick
  return card
}
function activeProfile(kind) {
  const section = settingsUi.draft[kind]
  return section.profiles.find((item) => item.id === section.activeProfileId) || section.profiles[0]
}
function updateProvider(kind, id, key, value) {
  const profile = settingsUi.draft[kind].profiles.find((item) => item.id === id)
  if (!profile) return
  profile[key] = value
  if (key === 'apiKey' && value) profile.clearKey = false
}
function addProvider(kind, preset) {
  const profile = { ...preset, id: profileKey(), apiKey: '', hasKey: false, keyHint: '' }
  settingsUi.draft[kind].profiles.push(profile)
  settingsUi.draft[kind].activeProfileId = profile.id
  settingsUi.edit[kind] = profile.id
}
function deleteProvider(kind, id) {
  const section = settingsUi.draft[kind]
  section.profiles = section.profiles.filter((item) => item.id !== id)
  if (section.activeProfileId === id) section.activeProfileId = section.profiles[0]?.id || ''
  if (settingsUi.edit[kind] === id) settingsUi.edit[kind] = section.activeProfileId
}
function profileManager(kind) {
  const section = settingsUi.draft[kind],
    box = make('div', undefined, 'settings-profiles'),
    list = make('div', undefined, 'settings-provider-list')
  if (!section.profiles.some((item) => item.id === settingsUi.edit[kind]))
    settingsUi.edit[kind] = section.activeProfileId || section.profiles[0]?.id || ''
  for (const profile of section.profiles) {
    const active = profile.id === section.activeProfileId,
      selected = profile.id === settingsUi.edit[kind],
      row = make(
        'button',
        undefined,
        'settings-provider' + (selected ? ' selected' : '') + (active ? ' active' : ''),
      )
    row.type = 'button'
    row.append(
      make('b', profile.name || '未命名供应商'),
      make('span', (profile.model || '未填写服务') + (profile.hasKey ? ' · 密钥已保存' : '')),
    )
    if (active) row.append(make('em', '当前'))
    row.onclick = () => {
      section.activeProfileId = profile.id
      settingsUi.edit[kind] = profile.id
      renderSettings()
    }
    list.append(row)
  }
  if (!section.profiles.length) list.append(make('p', '还没有 API 供应商配置。请选择一个预设添加。', 'sub'))
  const presets = make('div', undefined, 'preset-row')
  presets.append(make('span', '添加供应商'))
  for (const preset of kind === 'asr' ? asrPresets : llmPresets) {
    const add = make('button', preset.name, 'preset-chip')
    add.type = 'button'
    add.onclick = () => {
      addProvider(kind, preset)
      renderSettings()
    }
    presets.append(add)
  }
  box.append(list, presets)
  const profile = section.profiles.find((item) => item.id === settingsUi.edit[kind])
  if (!profile) return box
  const form = make('div', undefined, 'settings-provider-form'),
    name = inputControl(profile.name, 'text', '例如：院内语音服务'),
    baseUrl = inputControl(profile.baseUrl, 'url', 'https://api.example.com/v1'),
    model = inputControl(profile.model, 'text', '供应商的服务名称'),
    apiKey = inputControl(
      '',
      'password',
      profile.apiKey
        ? '已输入新密钥，保存后生效'
        : profile.hasKey
          ? '已保存 ' + profile.keyHint + '，留空不修改'
          : /^https:\/\/api\.deepseek\.com(?:\/|$)/.test(profile.baseUrl)
            ? '填写 DeepSeek API Key'
            : '可留空（本地无鉴权服务）',
    )
  name.oninput = () => updateProvider(kind, profile.id, 'name', name.value)
  baseUrl.oninput = () => updateProvider(kind, profile.id, 'baseUrl', baseUrl.value)
  model.oninput = () => updateProvider(kind, profile.id, 'model', model.value)
  apiKey.oninput = () => updateProvider(kind, profile.id, 'apiKey', apiKey.value)
  form.append(
    settingsField('显示名称', name),
    settingsField('API 地址', baseUrl, '自动补全接口路径。更换地址后需重新填写密钥。'),
    settingsField('服务名称', model),
  )
  let language
  if (kind === 'asr') {
    language = selector(asrLanguages, profile.language || 'zh')
    language.onchange = () => updateProvider('asr', profile.id, 'language', language.value)
    form.append(settingsField('识别语言', language))
  }
  form.append(
    settingsField(
      'API Key',
      apiKey,
      profile.clearKey
        ? '保存后将清除已存密钥。'
        : profile.hasKey
          ? '密钥已使用系统安全存储加密，页面不会显示明文。'
          : '仅保存在本机；会以 Bearer 方式发送给该供应商。',
    ),
  )
  const actions = make('div', undefined, 'settings-inline-actions')
  if (profile.hasKey) {
    const clear = button(
      '清除已存密钥',
      () => {
        profile.clearKey = true
        profile.hasKey = false
        profile.apiKey = ''
        renderSettings()
      },
      'link danger',
    )
    actions.append(clear)
  }
  const remove = make('button', '删除此供应商', 'link danger')
  remove.type = 'button'
  remove.onclick = () => {
    deleteProvider(kind, profile.id)
    renderSettings()
  }
  actions.append(remove)
  form.append(actions)
  box.append(form)
  return box
}
function addLocalProfile(preset) {
  const profile = {
    ...preset,
    id: profileKey(),
    builtIn: false,
  }
  settingsUi.draft.asr.localProfiles.push(profile)
  settingsUi.draft.asr.activeLocalProfileId = profile.id
  settingsUi.edit.local = profile.id
}
function deleteLocalProfile(id) {
  const section = settingsUi.draft.asr,
    profile = section.localProfiles.find((item) => item.id === id)
  if (profile?.builtIn) return
  section.localProfiles = section.localProfiles.filter((item) => item.id !== id)
  if (section.activeLocalProfileId === id) section.activeLocalProfileId = section.localProfiles[0]?.id || ''
  if (settingsUi.edit.local === id) settingsUi.edit.local = section.activeLocalProfileId
}
function localProfileManager() {
  const section = settingsUi.draft.asr,
    box = make('div', undefined, 'settings-profiles local-models'),
    list = make('div', undefined, 'settings-provider-list'),
    typeNames = {
      sensevoice: 'SenseVoice',
      whisper: 'Whisper',
      paraformer: 'Paraformer',
      transducer: 'Transducer',
      'qwen3-asr': 'Qwen3-ASR',
    }
  if (!section.localProfiles?.some((item) => item.id === settingsUi.edit.local))
    settingsUi.edit.local = section.activeLocalProfileId || section.localProfiles?.[0]?.id || ''
  for (const profile of section.localProfiles || []) {
    const active = profile.id === section.activeLocalProfileId,
      selected = profile.id === settingsUi.edit.local,
      row = make(
        'button',
        undefined,
        'settings-provider' + (selected ? ' selected' : '') + (active ? ' active' : ''),
      )
    row.type = 'button'
    row.append(
      make('b', profile.name || '未命名本地服务'),
      make(
        'span',
        (typeNames[profile.modelType] || profile.modelType) + ' · ' + profile.provider.toUpperCase(),
      ),
    )
    if (active) row.append(make('em', '当前'))
    row.onclick = () => {
      settingsUi.draft.asr.activeLocalProfileId = profile.id
      settingsUi.edit.local = profile.id
      renderSettings()
    }
    list.append(row)
  }
  const presets = make('div', undefined, 'preset-row')
  presets.append(make('span', '添加本地服务'))
  for (const preset of localAsrPresets) {
    const add = make('button', preset.name, 'preset-chip')
    add.type = 'button'
    add.onclick = () => {
      addLocalProfile(preset)
      renderSettings()
    }
    presets.append(add)
  }
  box.append(list, presets)
  const profile = settingsUi.draft.asr.localProfiles.find((item) => item.id === settingsUi.edit.local)
  if (!profile) return box
  const update = (key, value) => {
      profile[key] = value
    },
    form = make('div', undefined, 'settings-provider-form'),
    name = inputControl(profile.name, 'text', '例如：院内眼科专科服务'),
    modelDir = inputControl(profile.modelDir, 'text', '留空使用系统内置服务目录'),
    threads = inputControl(profile.threads, 'number'),
    provider = selector(
      [
        ['cpu', 'CPU'],
        ['cuda', 'CUDA（需要匹配的 ONNX Runtime）'],
      ],
      profile.provider || 'cpu',
    ),
    modelType = selector(
      [
        ['sensevoice', 'SenseVoice'],
        ['paraformer', 'Paraformer'],
        ['whisper', 'Whisper'],
        ['transducer', 'Transducer / Zipformer'],
        ['qwen3-asr', 'Qwen3-ASR（Transformers 本地 Python）'],
      ],
      profile.modelType || 'sensevoice',
    )
  name.oninput = () => update('name', name.value)
  modelDir.oninput = () => update('modelDir', modelDir.value)
  threads.min = 1
  threads.max = 16
  threads.oninput = () => update('threads', threads.value)
  provider.onchange = () => update('provider', provider.value)
  modelType.onchange = () => {
    update('modelType', modelType.value)
    renderSettings()
  }
  const directoryRow = line(
    modelDir,
    button(
      '选择目录',
      async () => {
        const chosen = await call('chooseModelDir')
        if (chosen) {
          profile.modelDir = chosen
          renderSettings()
        }
      },
      'outline compact',
    ),
  )
  const commonFields = [settingsField('显示名称', name)]
  if (profile.modelType !== 'qwen3-asr')
    commonFields.push(
      settingsField(
        '服务目录',
        directoryRow,
        '可填绝对路径；内置服务目录可留空。组件文件可以是相对服务目录的文件名，也可直接填写绝对路径。',
      ),
    )
  commonFields.push(
    settingsField('服务类型', modelType),
    settingsField('运行设备', provider),
    settingsField('推理线程', threads, 'CPU 建议 2～8；CUDA 需要系统实际安装对应运行库。'),
  )
  form.append(...commonFields)
  const fileField = (label, key, placeholder) => {
    const input = inputControl(profile[key] || '', 'text', placeholder)
    input.oninput = () => update(key, input.value)
    return settingsField(label, input)
  }
  if (profile.modelType === 'sensevoice') {
    const language = selector(asrLanguages, profile.language || 'zh'),
      itn = make('input')
    itn.type = 'checkbox'
    itn.checked = profile.useInverseTextNormalization !== false
    language.onchange = () => update('language', language.value)
    itn.onchange = () => update('useInverseTextNormalization', itn.checked)
    form.append(
      fileField('服务文件', 'modelFile', 'model.int8.onnx'),
      fileField('词表文件', 'tokensFile', 'tokens.txt'),
      settingsField('识别语言', language),
      settingsField(
        '逆文本归一化',
        line(itn, make('span', '把口语数字整理为数字形式')),
        'SenseVoice 建议开启。',
      ),
    )
  } else if (profile.modelType === 'paraformer') {
    form.append(
      fileField('服务文件', 'modelFile', 'model.onnx'),
      fileField('词表文件', 'tokensFile', 'tokens.txt'),
    )
  } else if (profile.modelType === 'whisper') {
    const language = selector(asrLanguages, profile.language || 'zh'),
      task = selector(
        [
          ['transcribe', '转写为原语言'],
          ['translate', '翻译为英语'],
        ],
        profile.task || 'transcribe',
      ),
      tail = inputControl(profile.tailPaddings ?? 1000, 'number')
    language.onchange = () => update('language', language.value)
    task.onchange = () => update('task', task.value)
    tail.min = -1
    tail.max = 5000
    tail.oninput = () => update('tailPaddings', tail.value)
    form.append(
      fileField('Encoder 文件', 'encoderFile', 'encoder.onnx'),
      fileField('Decoder 文件', 'decoderFile', 'decoder.onnx'),
      settingsField('识别语言', language),
      settingsField('任务', task),
      settingsField('尾部填充', tail, '通常为 1000；-1 表示使用服务默认值。'),
    )
  } else if (profile.modelType === 'transducer') {
    form.append(
      fileField('Encoder 文件', 'encoderFile', 'encoder.onnx'),
      fileField('Decoder 文件', 'decoderFile', 'decoder.onnx'),
      fileField('Joiner 文件', 'joinerFile', 'joiner.onnx'),
      fileField('词表文件', 'tokensFile', 'tokens.txt'),
    )
  } else if (profile.modelType === 'qwen3-asr') {
    const python = inputControl(
        profile.pythonPath || '',
        'text',
        '例如：...\\qwen3-asr\\Scripts\\python.exe',
      ),
      dtype = selector(
        [
          ['float32', 'float32（CPU 推荐）'],
          ['float16', 'float16'],
          ['bfloat16', 'bfloat16（较新 GPU 推荐）'],
        ],
        profile.dtype || 'float32',
      ),
      language = selector(asrLanguages, profile.language || 'zh'),
      tokens = inputControl(profile.maxNewTokens ?? 512, 'number')
    python.oninput = () => update('pythonPath', python.value)
    dtype.onchange = () => update('dtype', dtype.value)
    language.onchange = () => update('language', language.value)
    tokens.min = 64
    tokens.max = 2048
    tokens.oninput = () => update('maxNewTokens', tokens.value)
    form.append(
      settingsField(
        '服务目录',
        directoryRow,
        '必须是完整 Qwen3-ASR 目录，包含 config.json、model.safetensors、tokenizer 与预处理配置。',
      ),
      settingsField(
        'Python 解释器',
        line(
          python,
          button(
            '选择 Python',
            async () => {
              const chosen = await call('choosePythonExe')
              if (chosen) {
                profile.pythonPath = chosen
                renderSettings()
              }
            },
            'outline compact',
          ),
        ),
        '需安装匹配的 PyTorch 与 qwen-asr；服务加载和推理都在该 Python 进程中完成。',
      ),
      settingsField('计算精度', dtype),
      settingsField('识别语言', language),
      settingsField('最大生成长度', tokens),
    )
  }
  const actions = make('div', undefined, 'settings-inline-actions'),
    copy = make('button', '复制为自定义档案', 'link')
  copy.type = 'button'
  copy.onclick = () => {
    const duplicate = { ...profile, id: profileKey(), name: profile.name + ' 副本', builtIn: false }
    settingsUi.draft.asr.localProfiles.push(duplicate)
    settingsUi.draft.asr.activeLocalProfileId = duplicate.id
    settingsUi.edit.local = duplicate.id
    renderSettings()
  }
  actions.append(copy)
  if (!profile.builtIn) {
    const remove = make('button', '删除此服务', 'link danger')
    remove.type = 'button'
    remove.onclick = () => {
      deleteLocalProfile(profile.id)
      renderSettings()
    }
    actions.append(remove)
  }
  form.append(actions)
  box.append(form)
  return box
}
function asrSettingsPanel() {
  const draft = settingsUi.draft.asr,
    caps = settingsUi.draft.capabilities || {},
    localActive =
      draft.localProfiles?.find((item) => item.id === draft.activeLocalProfileId) || draft.localProfiles?.[0],
    panel = make('div', undefined, 'settings-panel')
  panel.append(
    make('h4', '语音识别方式'),
    modeCard({
      value: 'local',
      title: '本地服务',
      desc: localActive
        ? localActive.name + ' · ' + localActive.modelType + ' · 音频不离开本机'
        : '尚未配置本地服务',
      active: draft.mode === 'local',
      onClick: () => {
        draft.mode = 'local'
        renderSettings()
      },
    }),
    modeCard({
      value: 'dsh',
      title: 'DSH 本地服务',
      desc: caps.dshAsrReady ? '使用 DSH 当前 SenseVoice' : '当前 DSH 连接尚未启用本地语音',
      active: draft.mode === 'dsh',
      onClick: () => {
        draft.mode = 'dsh'
        renderSettings()
      },
    }),
    modeCard({
      value: 'api',
      title: '厂商 API',
      desc: '录音分段会发送给选定的 ASR 供应商',
      active: draft.mode === 'api',
      onClick: () => {
        draft.mode = 'api'
        renderSettings()
      },
    }),
  )
  if (draft.mode === 'local') {
    panel.append(
      localProfileManager(),
      make(
        'p',
        caps.localAsrReady
          ? '系统内置服务目录已准备。自定义服务请填写 sherpa-onnx 导出的 ONNX 文件，并可先点击“测试当前配置”检查路径和服务类型。'
          : '系统内置服务尚未准备；你可以先运行语音准备脚本，或在下方填写自己的本地服务目录。',
        'settings-note',
      ),
    )
  } else if (draft.mode === 'dsh') {
    panel.append(
      make(
        'p',
        caps.dshAsrReady
          ? '将使用当前 DSH 连接提供的本地 SenseVoice，不自动发送到云端。'
          : '请先在 DSH 语音输入中准备本地 SenseVoice，或切换为本地服务/厂商 API。',
        'settings-note',
      ),
    )
  } else panel.append(profileManager('asr'))
  panel.append(
    make(
      'p',
      '启用厂商 ASR 后，开始录音或导入音频时，每个语音分段都会发送到当前供应商。请先完成隐私评审。',
      'settings-warning',
    ),
  )
  return panel
}
function llmSettingsPanel() {
  const draft = settingsUi.draft.llm,
    caps = settingsUi.draft.capabilities || {},
    dsh = caps.dshLlm,
    panel = make('div', undefined, 'settings-panel')
  panel.append(
    make('h4', '语言服务来源'),
    modeCard({
      value: 'dsh',
      title: 'DSH 当前服务',
      desc: dsh ? dsh.provider + ' / ' + dsh.model : '点击下方按钮绑定正在使用的 DSH 连接服务',
      active: draft.mode === 'dsh',
      onClick: () => {
        draft.mode = 'dsh'
        renderSettings()
      },
    }),
    modeCard({
      value: 'api',
      title: 'OpenAI 兼容 API',
      desc: '默认预填 DeepSeek，也可切换其他供应商或本地服务',
      active: draft.mode === 'api',
      onClick: () => {
        draft.mode = 'api'
        renderSettings()
      },
    }),
  )
  if (draft.mode === 'dsh') {
    panel.append(
      button(
        dsh ? '重新绑定当前 DSH 连接服务' : '绑定当前 DSH 连接服务',
        bindSessionModel,
        'primary settings-bind',
      ),
      make(
        'p',
        dsh
          ? '使用 DSH 当前服务。文字校对与草稿复核均需逐次确认。'
          : '按钮会读取当前唯一活动 DSH 连接的服务。若同时存在多个活动连接，请只保留目标连接后重试。',
        'settings-note',
      ),
    )
  } else {
    panel.append(profileManager('llm'))
    const temperature = inputControl(draft.temperature, 'number')
    temperature.min = 0
    temperature.max = 1
    temperature.step = 0.1
    temperature.oninput = () => (draft.temperature = temperature.value)
    panel.append(settingsField('温度', temperature, '病历整理建议使用 0～0.2。'))
  }
  panel.append(
    make(
      'p',
      '文字校对与六栏草稿复核共用当前服务。每次发送前均需确认，修改眼别、数字或否定词的建议需手工核对。',
      'settings-note',
    ),
  )
  return panel
}
async function bindSessionModel() {
  try {
    const result = await call('bindSessionModel')
    if (info.settings.llm.mode === 'dsh') {
      info.llm = result.llm
      info.model = result.model
    }
    settingsUi.draft.llm.mode = 'dsh'
    settingsUi.draft.capabilities.dshLlm = result.llm.ready
      ? { provider: result.llm.provider, model: result.llm.model }
      : null
    settingsUi.notice = {
      text: result.llm.ready
        ? '已绑定 ' + result.llm.provider + ' / ' + result.llm.model + '，请保存设置以使用。'
        : result.llm.reason || '当前 DSH 连接服务不可用。',
      error: !result.llm.ready,
    }
    update()
  } catch (error) {
    settingsUi.notice = { text: error.message || '绑定当前 DSH 连接服务失败。', error: true }
  }
  renderSettings()
}
function renderSettings() {
  if (!settingsUi) return
  const detail = $('detail')
  const targetInput = inputControl(
    settingsUi.draft.targetExePath || '',
    'text',
    '留空自动查找上一级目录的门诊病历.exe',
  )
  targetInput.oninput = () => {
    settingsUi.draft.targetExePath = targetInput.value
  }
  detail.replaceChildren(
    settingsTabs(),
    settingsUi.tab === 'asr' ? asrSettingsPanel() : llmSettingsPanel(),
    settingsField(
      '门诊病历程序路径',
      targetInput,
      '留空时会自动查找上一级目录的门诊病历.exe。',
    ),
    make(
      'p',
      '配置保存在本机 ClinicLab 数据目录。API Key 使用操作系统安全存储加密，页面只显示是否已保存。',
      'settings-footnote',
    ),
  )
  if (settingsUi.notice) {
    const notice = make(
      'p',
      settingsUi.notice.text,
      'settings-notice' + (settingsUi.notice.error ? ' error' : ''),
    )
    detail.append(notice)
    notice.scrollIntoView({ block: 'nearest' })
  }
  $('choices').replaceChildren(
    button('测试当前配置', testSettings, 'outline'),
    button('保存设置', saveSettings, 'primary'),
  )
}
function cleanProfiles(profiles) {
  return profiles.map((item) => {
    const { hasKey, keyHint, ...profile } = item
    return profile
  })
}
async function saveDraft() {
  const draft = settingsUi.draft,
    result = await call('saveSettings', {
      asr: {
        mode: draft.asr.mode,
        localProfiles: cleanProfiles(draft.asr.localProfiles),
        activeLocalProfileId: draft.asr.activeLocalProfileId,
        profiles: cleanProfiles(draft.asr.profiles),
        activeProfileId: draft.asr.activeProfileId,
      },
      llm: {
        mode: draft.llm.mode,
        temperature: draft.llm.temperature,
        profiles: cleanProfiles(draft.llm.profiles),
        activeProfileId: draft.llm.activeProfileId,
      },
      targetExePath: draft.targetExePath || '',
    })
  settingsUi.draft = result.settings
  info.settings = result.settings
  info.llm = result.llm
  info.model = result.llm.ready ? result.llm : null
  if (result.target) info.target = result.target
  clearCorrections()
  clearReview()
  engine = result.settings.asr.mode
  group = false
  voiceNote()
  update()
  return result
}
async function testSettings() {
  const drawer = settingsUi
  try {
    const language = drawer.tab === 'llm'
    if (!language) await saveDraft()
    drawer.notice = { text: '正在测试当前配置，请稍候…', error: false }
    renderSettings()
    const result = language ? await call('testLlm', drawer.draft.llm) : await call('testAsr')
    if (drawer !== settingsUi) return
    settingsUi.notice = {
      text: (result.message || '连接测试成功。') + (language ? ' 更改需保存后生效。' : ''),
      error: false,
    }
  } catch (error) {
    if (drawer !== settingsUi) return
    settingsUi.notice = { text: error.message || '连接测试失败。', error: true }
  }
  renderSettings()
}
async function saveSettings() {
  await saveDraft()
  close()
  status(info.llm.ready ? '配置已保存，当前服务 ' + info.llm.model + '。' : '配置已保存。' + info.llm.reason)
}
async function openSettings(tabName) {
  const current = await call('settings')
  settingsUi = {
    draft: JSON.parse(JSON.stringify(current)),
    tab: tabName || (current.asr.mode === 'api' ? 'asr' : current.llm.mode === 'api' ? 'llm' : 'asr'),
    edit: {
      asr: current.asr.activeProfileId || '',
      local: current.asr.activeLocalProfileId || '',
      llm: current.llm.activeProfileId || '',
    },
    notice: null,
  }
  modal('设置', [make('div', '正在加载配置…', 'sub')], [])
  $('modal').classList.add('settings-modal')
  renderSettings()
}
bind('settings', () => openSettings())
function voiceNote() {
  const asr = info.settings?.asr || { mode: engine },
    profile = asr.profiles?.find((item) => item.id === asr.activeProfileId),
    local = asr.localProfiles?.find((item) => item.id === asr.activeLocalProfileId),
    voiceLabel =
      info.voice?.label ||
      (asr.mode === 'local'
        ? '本机 · ' + (local?.name || '未选择')
        : asr.mode === 'dsh'
          ? '本机 · SenseVoice'
          : asr.mode === 'api'
            ? '语音接口 · ' + (profile?.name || '未选择')
            : '语音还没准备好')
  const voiceNoteEl = $('voiceNote')
  if (voiceNoteEl)
    voiceNoteEl.textContent =
      '当前听写：' +
      voiceLabel +
      '。文字整理：' +
      (info.llm?.ready ? '已就绪' : '未配置，不影响听写和写入病历') +
      '。'
}
bind('fold', async () => {
  await call('compact', true)
  $('shell').hidden = true
  $('mini').hidden = false
})
bind('expand', async () => {
  await call('compact', false)
  $('shell').hidden = false
  $('mini').hidden = true
})
bind('pin', async () => {
  const pin = $('pin'),
    wanted = !pin.classList.contains('on')
  pin.disabled = true
  try {
    const locked = await call('moveLock', wanted)
    pin.classList.toggle('on', locked)
    document.body.classList.toggle('position-locked', locked)
    pin.title = locked ? '解锁窗口位置' : '固定窗口位置'
    pin.setAttribute('aria-pressed', String(locked))
    status(locked ? '窗口位置已固定。' : '窗口位置已解锁，可拖动标题栏移动。')
  } finally {
    pin.disabled = false
  }
})
bind('quit', () =>
  confirmAction('结束仿真？', '录音、草稿与内置模拟病历会被清除。外部窗口和已导入的资料会保留。', '结束', () =>
    call('quit'),
  ),
)
// ===== 外部窗口识别（绑定病历窗口时才读取目标画面，不在启动时自动连接） =====
async function refreshExeLook() {
  if (!clinicApi || selecting || busy || sm.state === 'writing') return
  selecting = true
  update()
  try {
    const result = await call('target', { action: 'refresh' })
    state = bound = result
    sm.patientChanged = false
    changed()
    if (result?.needsLook || result?.lookError) {
      showTargetNotice('还没看清门诊病历上的栏目，请点一下「再看一眼门诊病历」。', {
        retry: true,
        simulator: true,
      })
    } else {
      hideTargetNotice()
      status('已看清门诊病历，可以核对后写入。')
    }
  } catch (error) {
    showTargetNotice('还没看清门诊病历上的栏目，请点一下「再看一眼门诊病历」。', {
      retry: true,
      simulator: true,
    })
    status(humanError(error), true)
  } finally {
    selecting = false
    update()
  }
}
// ===== 抽屉与全屏二级页（不打断后台录音/写入） =====
function toggleDrawer(force) {
  const drawer = $('moreDrawer')
  if (!drawer) return
  const open = typeof force === 'boolean' ? force : drawer.hidden
  drawer.hidden = !open
}
function closeDrawer() {
  const drawer = $('moreDrawer')
  if (drawer) drawer.hidden = true
}
function openSecondary(name) {
  const sec = $('secondary')
  closeDrawer()
  currentTab = name
  if (sec) {
    sec.hidden = false
    const title = $('secondaryTitle')
    if (title) title.textContent = name === 'books' ? '参考书' : '问诊原文'
    for (const n of ['notes', 'books']) {
      const el = $(n)
      if (el) el.hidden = n !== name
    }
    const main = document.querySelector('#shell main')
    if (main && sec.contains($('notes'))) main.hidden = true
    const back = $('secondaryBack')
    if (back) back.focus()
  } else {
    tab(name)
  }
}
function closeSecondary() {
  const sec = $('secondary')
  if (sec) sec.hidden = true
  const main = document.querySelector('#shell main')
  if (main) main.hidden = false
  currentTab = 'draft'
}
function focusQuickInput() {
  const q = $('quickInput')
  if (q) {
    const wrap = $('quickInputWrap')
    if (wrap) wrap.hidden = false
    const toggle = $('quickToggle')
    if (toggle) toggle.setAttribute('aria-expanded', 'true')
    q.focus()
    q.scrollIntoView({ block: 'nearest' })
  } else {
    openSecondary('notes')
    $('script')?.focus()
  }
}
function toggleQuickInput() {
  const wrap = $('quickInputWrap')
  const toggle = $('quickToggle')
  if (!wrap) return
  wrap.hidden = !wrap.hidden
  if (toggle) toggle.setAttribute('aria-expanded', String(!wrap.hidden))
  if (!wrap.hidden) $('quickInput')?.focus()
}

// ===== 快速文字输入：与语音走同一套整理流程 =====
let bootDoneResolve
const bootDone = new Promise((resolve) => (bootDoneResolve = resolve))
async function submitQuickText() {
  await bootDone
  const input = $('quickInput')
  const text = input?.value?.trim()
  if (!text) return
  if (sm.state === 'writing' || sm.state === 'organizing') return
  try {
    const data = await call('extract', text)
    const incoming = (data.turns || []).map((t) => ({ ...t, id: nextId++ }))
    if (sm.state === 'listening') {
      turns.push(...incoming)
      renderTurns()
      await summarize().catch(() => {})
      if (input) input.value = ''
      return
    }
    await reset()
    turns = incoming
    renderTurns()
    if (input) input.value = ''
    setState('organizing')
    await organizeCurrent(sm.organizeEpoch)
  } catch (e) {
    showBanner(humanError(e), [{ text: '知道了', onClick: hideBanner }], true)
  }
}
async function organizeCurrent(epoch) {
  try {
    await summarize()
  } catch (e) {
    extractionError = '草稿整理没完成，原文已保留。' + humanError(e)
  }
  if (epoch !== sm.organizeEpoch) return
  const hasContent =
    turns.some((t) => (t.text || '').trim()) || Object.values(draft?.fields || {}).some((v) => (v || '').trim())
  if (!hasContent) {
    setState('error')
    showBanner('这次没有可用内容。可以查看原文，或直接输入文字。', [
      { text: '查看原文', onClick: () => openSecondary('notes') },
      { text: '输入文字', onClick: focusQuickInput },
    ], true)
    return
  }
  setState('ready')
  if (Object.keys(chosen()).length) hideBanner()
  else
    showBanner('没有可写入的空栏：拿不准的栏请先核对，已有内容的栏会保留。', [
      { text: '查看原文', onClick: () => openSecondary('notes') },
    ])
  if (info.llm?.ready) void autoProofread(epoch)
}

// ===== 主路径第 3 步：写入病历（无二次确认，契约 §1.3/§3.2） =====
function undoBannerActions(count) {
  return [
    { text: '撤销', onClick: () => undoBatch() },
    { text: '知道了', onClick: hideBanner },
  ]
}
async function writeChart() {
  // error 态允许横幅里的「重试」继续走同一套写入前检查。
  if (sm.state !== 'ready' && sm.state !== 'error') return
  let ws
  try {
    ws = await call('inspect')
  } catch (e) {
    setState('error')
    showBanner(humanError(e), [{ text: '重试', onClick: writeChart }], true)
    return
  }
  state = ws
  if (ws.source === 'none') {
    setState('ready')
    showBanner('还没有绑定病历窗口：点「更多… → 绑定病历窗口」选择已打开的门诊病历后再写入。', [
      { text: '绑定病历窗口', onClick: () => selectTarget('list') },
      { text: '知道了', onClick: hideBanner },
    ])
    render()
    return
  }
  if (ws.needsLook || ws.lookError) {
    showTargetNotice('还没看清门诊病历上的栏目，请点一下「再看一眼门诊病历」。', {
      retry: true,
      simulator: true,
    })
    render()
    return
  }
  sm.patientChanged = !!(ws.source === 'dom' && bound?.id && ws.id && ws.id !== bound.id && (turns.length || draft))
  const visitMismatch = !!(sm.draftVisit && ws.id && sm.draftVisit !== ws.id)
  if (sm.patientChanged || visitMismatch) {
    setState('error')
    showBanner(
      visitMismatch
        ? '当前工作站是 ' + ws.id + '，本次问诊属于 ' + sm.draftVisit + '，不能写入。请点「新接诊」。'
        : '工作站已切换患者，请先点「新接诊」。',
      [
        { text: '新接诊', onClick: newEncounter },
        { text: '查看原文', onClick: () => openSecondary('notes') },
      ],
      true,
    )
    render()
    return
  }
  if (ws.blocked) {
    setState('error')
    showBanner('病历上有弹窗，请先关闭后再写入。', [{ text: '知道了', onClick: hideBanner }], true)
    return
  }
  const fields = chosen()
  const keys = Object.keys(fields)
  if (!keys.length) {
    showBanner('没有可写入的空栏：拿不准的栏请先核对，已有内容的栏会保留。', [
      { text: '知道了', onClick: hideBanner },
    ])
    return
  }
  const visit = ws.id
  const token = ws.token
  sm.writeSeq++
  const seq = sm.writeSeq
  sm.userStop = false
  sm.undoAfterStop = false
  sm.yielding = false
  sm.writeKey = ''
  sm.writeProgress = { index: 0, total: keys.length, count: 0, message: '' }
  hideBanner()
  setState('writing')
  let result
  try {
    // paced 默认 true；节奏由主进程/写入层实现，B 不重复实现（契约 §4）。
    result = await call('batch', { visit, token, fields, paced: true })
  } catch (e) {
    if (seq !== sm.writeSeq) return
    setState('error')
    showBanner(humanError(e), [{ text: '重试', onClick: writeChart }], true)
    return
  }
  if (seq !== sm.writeSeq) return
  await observe().catch(() => {})
  const written = result?.written || []
  const skipped = result?.skipped || []
  if (result?.error || result?.stopped) {
    if (written.length) sm.lastWrite = { visit, token, count: written.length, total: keys.length }
    if (sm.userStop || result?.stopped) {
      if (sm.undoAfterStop && written.length) {
        sm.undoAfterStop = false
        await undoBatch()
        return
      }
      sm.undoAfterStop = false
      setState('ready')
      showBanner(
        '已停在当前位置，已完整写入的 ' + written.length + ' 栏可以撤销。',
        written.length ? undoBannerActions(written.length) : [{ text: '知道了', onClick: hideBanner }],
      )
    } else {
      setState('error')
      showBanner(
        humanError(result.error || '写入中断，请核对当前病历。'),
        written.length ? undoBannerActions(written.length) : [{ text: '知道了', onClick: hideBanner }],
        true,
      )
    }
    return
  }
  sm.lastWrite = { visit, token, count: written.length || keys.length, total: keys.length }
  sm.writeProgress.count = written.length || keys.length
  setState('written', { undoAfterStop: false })
  const skipText = skipped.length ? '，' + skipped.length + ' 栏已有内容已保留' : ''
  showToast('已写入 ' + (written.length || keys.length) + ' 栏' + skipText + ' · 撤销', '撤销', () => undoBatch(), 10000)
  try {
    await call('simStatus', '已写入 ' + (written.length || keys.length) + ' 栏')
  } catch {
    /* 仿真页状态同步可选 */
  }
}
// 写入完成后「再次填入」：留在同一患者，不清空草稿、不重置绑定、不切下一位。
// 需要重填时（例如病历里清空了某栏、或换了新窗口）直接再走一遍同一套写入检查。
// 若检查后发现没有空栏/还没绑定，退回已写入状态，按钮仍在，不会让人误以为只能点新接诊。
async function refillChart() {
  if (sm.state !== 'written') return writeChart()
  setState('ready')
  await writeChart()
  if (sm.state === 'ready') setState('written', { undoAfterStop: false })
}
async function undoBatch() {
  const last = sm.lastWrite
  if (!last) {
    showToast('没有可撤销的写入。', '', null, 2500)
    return
  }
  hideToast()
  hideBanner()
  sm.writeProgress = { index: 0, total: last.count || 0, count: 0, message: '' }
  setState('writing', { yielding: false, userStop: false })
  let result
  try {
    // 现有撤销语义：batch({undo:true})，主进程 controls 按批回滚并保护人工修改。
    result = await call('batch', { visit: last.visit, token: last.token, undo: true, paced: true })
  } catch (e) {
    setState('ready')
    showBanner(humanError(e), [{ text: '知道了', onClick: hideBanner }], true)
    return
  }
  await observe().catch(() => {})
  if (result?.error) {
    setState('ready')
    showBanner(humanError(result.error), [{ text: '知道了', onClick: hideBanner }], true)
    return
  }
  const n = result?.written?.length || 0
  const stopped = !!result?.stopped
  const more = !!result?.undo && result?.visit !== false
  sm.lastWrite = more
    ? { visit: last.visit, token: last.token, count: result?.total || n || last.count || 0, total: last.total || last.count || n }
    : null
  try {
    await call('simStatus', '已撤销 ' + n + ' 栏')
  } catch {
    /* ignore */
  }
  setState('ready')
  if (stopped) showToast('已停止，已撤销 ' + n + ' 栏。', '知道了', hideToast, 4000)
  else if (more) showToast('已撤销 ' + n + ' 栏，还能再撤上一批。', '再撤一批', () => undoBatch(), 10000)
  else showToast('已撤销 ' + n + ' 栏，草稿保留，可再写入。', '知道了', hideToast, 4000)
}
async function resumeWrite() {
  sm.yielding = false
  hideBanner()
  render()
  try {
    await call('resume')
  } catch (e) {
    showBanner(humanError(e), [{ text: '撤销', onClick: undoBatch }, { text: '知道了', onClick: hideBanner }], true)
  }
}
function stopWriting() {
  sm.userStop = true
  call('stop').catch(() => {})
  showBanner('正在停下，停在哪个字就保留在哪个字。', [
    { text: '撤销已写入栏', onClick: () => undoBatch() },
  ])
}

// ===== 写入进度（契约 §3.2 progress 事件） =====
function onProgress(p) {
  if (!p || typeof p !== 'object') return
  if (p.stop) {
    if (sm.state === 'writing') stopWriting()
    return
  }
  if (p.phase === 'yield' || p.phase === 'paused') {
    sm.yielding = true
    sm.writeProgress.message = p.message || ''
    showBanner('已让位给你 · 继续 / 撤销', [
      { text: '继续', onClick: resumeWrite },
      {
        text: '撤销',
        onClick: () => {
          sm.undoAfterStop = true
          stopWriting()
        },
      },
    ])
    render()
    return
  }
  if (p.phase === 'stopped' || p.phase === 'error') {
    sm.userStop = true
    if (p.phase === 'error' && p.message) sm.writeProgress.message = p.message
    return
  }
  if (p.phase === 'done') {
    if (typeof p.count === 'number') sm.writeProgress.count = p.count
    renderCaption()
    return
  }
  if (p.needsFocus) {
    showBanner('请在病历的「' + (info.labels[p.key] || '') + '」栏点一下，继续写入。', [
      { text: '知道了', onClick: hideBanner },
    ])
  }
  // focus/typing/readback 等常规进度（兼容旧驱动 {key,undo}）。
  if (typeof p.index === 'number' || typeof p.total === 'number' || typeof p.fieldIndex === 'number' || p.key) {
    const order = Object.keys(info.labels)
    if (typeof p.fieldIndex === 'number' && order[p.fieldIndex]) sm.writeKey = order[p.fieldIndex]
    else if (p.key && order.includes(p.key)) sm.writeKey = p.key
    const idx =
      typeof p.fieldIndex === 'number'
        ? p.fieldIndex
        : typeof p.index === 'number'
          ? p.index
          : Math.max(0, order.indexOf(p.key))
    sm.writeProgress.index = idx
    if (typeof p.total === 'number') sm.writeProgress.total = p.total
    else if (!sm.writeProgress.total) sm.writeProgress.total = order.length
    if (typeof p.count === 'number') sm.writeProgress.count = p.count
    else sm.writeProgress.count = idx
    render()
  }
}

// ===== 主按钮与键盘 =====
async function onMainAction() {
  switch (sm.state) {
    case 'idle':
    case 'error':
      return startConsultation()
    case 'written':
      return refillChart()
    case 'listening':
      return endConsultation()
    case 'ready':
      return writeChart()
    case 'writing':
      return stopWriting()
    case 'organizing':
      return undefined
  }
}
function onKeydown(e) {
  if (e.key === 'Escape') {
    const modal = $('modal')
    if (modal?.open) {
      e.preventDefault()
      close()
      return
    }
    const drawer = $('moreDrawer')
    if (drawer && !drawer.hidden) {
      closeDrawer()
      return
    }
    const sec = $('secondary')
    if (sec && !sec.hidden) {
      closeSecondary()
      return
    }
    if (importJob && !importJob.finished) {
      e.preventDefault()
      guard(cancelImport)
      return
    }
    if (sm.state === 'writing') {
      e.preventDefault()
      stopWriting()
      return
    }
    if (sm.state === 'listening') {
      e.preventDefault()
      guard(endConsultation)
      return
    }
    if (sm.state === 'organizing') {
      if (importJob) {
        e.preventDefault()
        guard(cancelImport)
        return
      }
      sm.organizeEpoch++
      setState(draft ? 'ready' : 'idle')
      showBanner('已取消整理，已有内容保留。', [{ text: '知道了', onClick: hideBanner }])
      return
    }
    if (sm.state === 'error') {
      setState('idle')
      hideBanner()
    }
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    if (sm.state === 'ready') {
      e.preventDefault()
      guard(writeChart)
    } else if (sm.state === 'written') {
      e.preventDefault()
      guard(refillChart)
    }
    return
  }
  if (e.code === 'Space' && !e.repeat) {
    const target = e.target
    const typing =
      target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
    if (typing) return
    if ($('modal')?.open) return
    if ($('moreDrawer') && !$('moreDrawer').hidden) return
    if ($('secondary') && !$('secondary').hidden) return
    // 空格只负责“开始问诊/重新开始”，写入与再次填入统一用 Ctrl+Enter 或点击主按钮。
    if (!['idle', 'error'].includes(sm.state)) return
    e.preventDefault()
    guard(onMainAction)
  }
}

// ===== 抽屉 / 二级页 / 快捷输入绑定（只绑一次） =====
let uiBound = false
function bindUi() {
  if (uiBound) return
  uiBound = true
  document.addEventListener('keydown', onKeydown)
  bind('more', () => toggleDrawer())
  bind('moreClose', closeDrawer)
  bind('moreNotes', () => openSecondary('notes'))
  bind('moreBooks', () => openSecondary('books'))
  bind('moreUpload', triggerUpload)
  const importLink = $('importLink')
  if (importLink) {
    importLink.addEventListener('click', guard(triggerUpload))
    importLink.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      guard(triggerUpload)
    })
  }
  bind('targetNoticeRetry', refreshExeLook)
  bind('targetNoticeSim', () => selectTarget('simulator'))
  bind('moreDemo', () => replaceIfNeeded('载入示例', loadDemo))
  bind('moreNew', newEncounter)
  bind('moreWindow', () => {
    closeDrawer()
    return selectTarget('list')
  })
  bind('moreSettings', () => openSettings())
  bind('moreHelp', showHelp)
  bind('moreUndo', undoBatch)
  bind('newPatient', newEncounter)
  bind('voiceSetup', () => openSettings('asr'))
  bind('secondaryBack', closeSecondary)
  bind('undo', undoBatch)
  bind('captionSummary', () => openSecondary('notes'))
  bind('quickExtract', submitQuickText)
  bind('quickToggle', toggleQuickInput)
  const quickToggle = $('quickToggle')
  if (quickToggle) {
    quickToggle.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        toggleQuickInput()
      }
    })
  }
  const scrim = document.querySelector('.drawer-scrim')
  if (scrim) scrim.addEventListener('click', closeDrawer)
  const quickInput = $('quickInput')
  if (quickInput) {
    quickInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        guard(submitQuickText)
      }
    })
  }
  if (clinicApi?.progress) clinicApi.progress(onProgress)
  if (clinicApi?.simChanged) {
    clinicApi.simChanged(() => {
      if (!busy && !selecting && sm.state !== 'writing' && state?.source === 'dom') guard(observe)
    })
  }
  // 轮询兜底：仿真页切换患者/栏目变化时回读（契约 §1.1）。
  setInterval(() => {
    if (!busy && !selecting && sm.state !== 'writing' && state?.source === 'dom') observe().catch(() => {})
  }, 2500)
}

// 旧 info（无 voice 栏目）兼容推断，顺序与主进程 pickVoice 一致。
function resolveVoiceFallback(info) {
  const asr = info?.settings?.asr || {}
  const locals = Array.isArray(asr.localProfiles) ? asr.localProfiles : []
  const local = locals.find((p) => p.id === asr.activeLocalProfileId) || locals[0]
  if (local)
    return { mode: 'local', localProfileId: local.id, name: local.name, label: '本机 · ' + local.name, ready: true }
  if (['standby', 'ready'].includes(info?.localVoice))
    return { mode: 'dsh', localProfileId: '', name: 'DSH 本地语音', label: '本机 · SenseVoice', ready: true }
  const api =
    (asr.profiles || []).find((p) => p.id === asr.activeProfileId && p.baseUrl && p.model) ||
    (asr.profiles || []).find((p) => p.baseUrl && p.model)
  if (api) return { mode: 'api', localProfileId: api.id, name: api.name, label: '语音接口 · ' + api.name, ready: true }
  return { mode: asr.mode || null, localProfileId: '', name: '', label: '语音还没准备好', ready: false }
}

guard(async () => {
  if (!clinicApi) {
    // 无主进程环境（如静态检查/预览）：只渲染静态壳，不抛错。
    renderFields()
    render()
    bootDoneResolve()
    return
  }
  info = await call('info')
  state = info.state
  bound = state
  sm.voice = info.voice || resolveVoiceFallback(info)
  engine = sm.voice?.mode || info.settings?.asr?.mode || engine
  group = false
  if ($('host')) $('host').textContent = info.dsh ? '本机仿真' : '本地仿真'
  renderFields()
  meter()
  voiceNote()
  renderTurns()
  bindUi()
  // 启动时不自动打开、也不自动绑定病历窗口；需要时由医生在「更多… → 绑定病历窗口」里手动选择。
  await observe().catch(() => {})
  await summarize().catch(() => {})
  if (state?.source === 'none')
    showTargetNotice('还没有绑定病历窗口：点「更多… → 绑定病历窗口」选择已打开的门诊病历。')
  setState('idle')
  bootDoneResolve()
})
