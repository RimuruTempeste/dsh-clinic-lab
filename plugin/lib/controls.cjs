'use strict'
const labels = Object.freeze({
  chief: '主诉',
  present: '现病史',
  past: '既往史',
  allergy: '过敏史',
  exam: '体格检查',
  tests: '辅助检查结果',
})
const keys = Object.keys(labels)

// 拟人写入节奏（契约 §4）。毫秒值为默认值，可由 createDriver options.timing
// 或单次 batch(q.timing) 覆盖；任何覆盖都必须是有限正数。
const TIMING = Object.freeze({
  scrollPauseMin: 80,
  scrollPauseMax: 180,
  preTypeMin: 80,
  preTypeMax: 180,
  postTypeMin: 80,
  postTypeMax: 180,
  chunkMin: 1,
  chunkMax: 3,
  keyDelayMin: 20,
  keyDelayMax: 35,
  punctuationPauseMin: 50,
  punctuationPauseMax: 120,
  fieldGapMin: 120,
  fieldGapMax: 220,
  highlightMs: 500,
  staleInputMs: 1000,
  yieldWaitMin: 500,
  yieldWaitMax: 800,
  totalBudgetMs: 8000,
  typicalMinMs: 3000,
  typicalMaxMs: 7000,
  fastChunkMs: 50,
})

const PUNCT_RE = /[，。、；：？！,.!?;:\n…—~～·]/
function isPunctuation(ch) {
  return PUNCT_RE.test(ch)
}
function clampPositive(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.max(min, n))
}
function mergeTiming(...sources) {
  const out = { ...TIMING }
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue
    for (const k of Object.keys(TIMING)) {
      if (Object.hasOwn(src, k)) out[k] = clampPositive(src[k], 1, 60000, TIMING[k])
    }
  }
  return Object.freeze(out)
}

// 纯函数：按字数/标点估算逐字时间表。
// text 可传字符串（按一栏估算）或字符串数组（按多栏，含栏首尾、滚动与栏间隔）。
// 估算口径：标点停顿替代该块的普通块间隔（不重复累加）；典型文本用区间中低值，
// >300 字自动增大块长并压缩停顿；任何输入的 totalMs 封顶 8000ms。
// 返回 { mode, fast, adaptive, chars, punctuation, fields, chunkSize,
// chunkDelayMs, schedule:[{index,chars,scrollMs,headMs,tailMs,chunks:[{text,delayMs,punct}]}],
// totalMs, budgetMs, capped }。
function planTiming(text, mode, options = {}) {
  const fast =
    mode === 'fast' ||
    mode === 'reduced' ||
    options.fast === true ||
    options.reducedMotion === true
  const fields = Array.isArray(text)
    ? text.map((s) => String(s ?? ''))
    : [String(text ?? '')]
  const chars = fields.reduce((n, s) => n + Array.from(s).length, 0)
  const punctuation = fields.reduce(
    (n, s) => n + Array.from(s).filter(isPunctuation).length,
    0,
  )
  const adaptive = chars > 300

  // 估算参数（均落在契约区间内或为超长文本的压缩值）；实际抖动由 writer 取区间随机。
  let pattern, keyMid, punctMid, scrollEst, head, tail, gap
  if (fast) {
    pattern = [3]
    keyMid = TIMING.fastChunkMs
    punctMid = TIMING.fastChunkMs
    scrollEst = 60
    head = 60
    tail = 60
    gap = 90
  } else if (adaptive) {
    // 超过 300 字自动提速：加大每块字数并缩短间隔，给真实 IPC 开销留出余量，整批仍封顶 8 秒。
    pattern = chars > 1000 ? [5, 6] : [4, 5]
    keyMid = Math.max(12, 18 - Math.min(6, Math.floor((chars - 300) / 150) * 2))
    punctMid = 50
    scrollEst = 80
    head = 80
    tail = 80
    gap = 120
  } else {
    // 每块 1–3 字（每块 3 字），取契约区间下沿，为真实 IPC 留出余量。
    pattern = [3]
    keyMid = 20
    punctMid = 50
    scrollEst = 80
    head = 80
    tail = 80
    gap = 120
  }

  function build() {
    const schedule = []
    let total = 0
    fields.forEach((field, fi) => {
      const cps = Array.from(field)
      const chunks = []
      let i = 0
      let pi = 0
      while (i < cps.length) {
        let size = Math.min(pattern[pi++ % pattern.length], cps.length - i)
        if (!fast) {
          // 标点尽量落在块尾：块内遇到标点时在标点后断块，便于施加标点停顿。
          for (let j = 0; j < size - 1; j++) {
            if (isPunctuation(cps[i + j])) {
              size = j + 1
              break
            }
          }
        }
        const piece = cps.slice(i, i + size).join('')
        const punct = isPunctuation(piece[piece.length - 1])
        const delayMs = fast ? TIMING.fastChunkMs : punct ? punctMid : keyMid
        chunks.push({ text: piece, delayMs, punct })
        i += size
      }
      const typing = chunks.reduce((n, c) => n + c.delayMs, 0)
      const fieldMs = Math.round(scrollEst + head + typing + tail)
      schedule.push({ index: fi, chars: cps.length, scrollMs: scrollEst, headMs: head, tailMs: tail, chunks, totalMs: fieldMs })
      total += fieldMs
      if (fi < fields.length - 1) total += gap
    })
    return { schedule, total }
  }

  let built = build()
  let capped = false
  // 预算控制：≤300 字的典型批次压到 7000ms 内；>300 字提速后硬封顶 8000ms。
  // 先按比例压缩逐块停顿，再压缩固定停顿，最后封顶。
  const hardCap = chars > 300 ? TIMING.totalBudgetMs : TIMING.typicalMaxMs
  if (built.total > hardCap) {
    const fixed =
      fields.length * (scrollEst + head + tail) + Math.max(0, fields.length - 1) * gap
    const variable = Math.max(1, built.total - fixed)
    const targetVariable = Math.max(0, hardCap - fixed)
    const factor = variable > targetVariable ? targetVariable / variable : 1
    if (factor < 1) {
      for (const f of built.schedule) {
        for (const c of f.chunks) c.delayMs = Math.max(1, Math.round(c.delayMs * factor))
      }
      built.total =
        fixed + built.schedule.reduce((n, f) => n + f.chunks.reduce((m, c) => m + c.delayMs, 0), 0)
    }
    if (built.total > hardCap) {
      scrollEst = 40
      head = 40
      tail = 40
      gap = 60
      built = build()
    }
    if (built.total > hardCap) {
      capped = true
      built.total = hardCap
    }
  }

  return {
    mode: fast ? 'fast' : 'normal',
    fast,
    adaptive,
    chars,
    punctuation,
    fields: fields.length,
    chunkSize: Math.max(...pattern),
    chunkDelayMs: fast ? TIMING.fastChunkMs : Math.round(keyMid),
    gapMs: gap,
    schedule: built.schedule,
    totalMs: Math.round(built.total),
    budgetMs: TIMING.totalBudgetMs,
    capped,
  }
}

// Executed entirely in one renderer task. A change of patient cannot interleave
// with a local edit. All writes use the browser's editable UI, never the simulator store.
// 保留给无 sendInputEvent 的测试桩与外部 remote 旧路径（契约外的兼容兜底）。
function interact({ visit, key, before, after, mode, fields, keys }) {
  const get = (id) => document.getElementById(id)
  const id = get('visitId')?.textContent
  const blocked = !!document.querySelector('dialog[open]')
  if (!/^DEMO-00[123]$/.test(id) || get('patient')?.value !== id) throw Error('门诊号无法确认')
  if (visit && id !== visit) throw Error('患者已经切换，请核对门诊号')
  const current = {}
  for (const k of keys) {
    const box = get(k)
    if (
      !(box instanceof HTMLTextAreaElement) ||
      box.disabled ||
      box.readOnly ||
      !box.isConnected ||
      !box.getClientRects().length
    )
      throw Error('病历控件不可用')
    current[k] = box.value
  }
  if (mode === 'observe') return { id, name: get('name').textContent, fields: current, blocked }
  if (blocked) throw Error('请先关闭病历弹窗')
  if (mode === 'preview') {
    for (const k of keys) {
      const elt = get(k),
        text = fields?.[k]
      elt.placeholder = !elt.value && text ? text : ''
      elt.classList.toggle('clinic-preview', !!elt.placeholder)
    }
    return true
  }
  if (!keys.includes(key) || current[key] !== before) throw Error('原文发生变化，停止操作')
  const el = get(key)
  el.scrollIntoView({ block: 'nearest' })
  el.animate([{ backgroundColor: '#a7ebd9' }, { backgroundColor: 'transparent' }], { duration: 950 })
  el.focus({ preventScroll: true })
  if (document.activeElement !== el || el.value !== before || get('visitId').textContent !== visit)
    throw Error('未能核对输入焦点')
  el.select()
  document.execCommand(after ? 'insertText' : 'delete', false, after)
  if (el.value !== after || get('visitId').textContent !== visit) throw Error('回读不一致，已暂停')
  el.placeholder = ''
  el.classList.remove('clinic-preview')
  return true
}

// 现代仿真页页面脚本：所有 DOM 操作都在渲染进程内完成，不引用 Node 闭包。
// 经 executeJavaScript 序列化调用，payload 由主进程注入。
function pageWriter(p) {
  'use strict'
  const get = (id) => document.getElementById(id)
  const KEYS = p.keys || []
  const labelOf = (k) => ({
    chief: '主诉', present: '现病史', past: '既往史', allergy: '过敏史',
    exam: '体格检查', tests: '辅助检查结果',
  })[k] || '这一栏'
  function visitCheck(visit) {
    const id = get('visitId')?.textContent || ''
    if (!/^DEMO-00[123]$/.test(id) || get('patient')?.value !== id)
      return { error: '门诊号无法确认，请核对当前患者。' }
    if (visit && id !== visit) return { error: '患者已经切换，请核对门诊号后再写入。' }
    return { id }
  }
  function dialogOpen() {
    return !!document.querySelector('dialog[open]')
  }
  function boxOf(key) {
    const el = get(key)
    if (!(el instanceof HTMLTextAreaElement) || !el.isConnected || el.disabled || el.readOnly)
      return { error: '「' + labelOf(key) + '」当前不能填写，请确认病历窗口可编辑。' }
    return { el }
  }
  function setStatus(text) {
    const value = String(text == null ? '' : text).slice(0, 80)
    try {
      window.dispatchEvent(new CustomEvent('clinic-write-status', { detail: value }))
    } catch { /* 事件通道不可用时继续走兜底 */ }
    try {
      const node = get('writeStatus')
      if (node && node.textContent !== value) node.textContent = value
    } catch { /* 忽略 */ }
    try {
      if (window.clinicSim && typeof window.clinicSim.setWriteStatus === 'function')
        window.clinicSim.setWriteStatus(value)
    } catch { /* 只读桥接对象时忽略 */ }
    return true
  }

  switch (p.mode) {
    case 'observe': {
      const v = visitCheck(p.visit)
      if (v.error) return { error: v.error }
      const fields = {}
      for (const k of KEYS) {
        const box = get(k)
        if (
          !(box instanceof HTMLTextAreaElement) ||
          box.disabled ||
          box.readOnly ||
          !box.isConnected ||
          !box.getClientRects().length
        )
          return { error: '病历控件不可用，请确认病历窗口已打开。' }
        fields[k] = box.value
      }
      let reducedMotion = false
      try {
        reducedMotion = !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      } catch { /* 不支持时按普通节奏 */ }
      return {
        id: v.id,
        name: get('name')?.textContent || '',
        fields,
        blocked: dialogOpen(),
        reducedMotion,
      }
    }
    case 'preview': {
      const v = visitCheck(p.visit)
      if (v.error) return { error: v.error }
      for (const k of KEYS) {
        const elt = get(k)
        if (!(elt instanceof HTMLTextAreaElement)) continue
        const text = p.fields?.[k]
        elt.placeholder = !elt.value && text ? text : ''
        elt.classList.toggle('clinic-preview', !!elt.placeholder)
      }
      return true
    }
    case 'status':
      return setStatus(p.text)
    case 'scroll': {
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      el.scrollIntoView({ block: 'center' })
      const r = el.getBoundingClientRect()
      return {
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        width: r.width,
        height: r.height,
        dpr: window.devicePixelRatio || 1,
      }
    }
    case 'focusEnsure': {
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      if (document.activeElement !== el) {
        try {
          el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }))
          el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
          el.focus({ preventScroll: true })
          el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }))
          el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        } catch { /* 走下面的焦点复核 */ }
      }
      return { focused: document.activeElement === el, activeId: document.activeElement?.id || '' }
    }
    case 'prepare': {
      const v = visitCheck(p.visit)
      if (v.error) return { error: v.error }
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      if (el.value !== '') return { skipped: true, value: el.value }
      // 仅清空空栏上的绿色预览占位，绝不写 el.value。
      if (el.classList.contains('clinic-preview') || el.placeholder) {
        el.placeholder = ''
        el.classList.remove('clinic-preview')
      }
      try { el.setSelectionRange(el.value.length, el.value.length) } catch { /* 忽略 */ }
      return { ok: true }
    }
    case 'insert': {
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      if (document.activeElement !== el) return { ok: false, reason: 'focus', value: el.value }
      let ok = false
      try {
        ok = document.execCommand('insertText', false, p.text) !== false
      } catch {
        ok = false
      }
      return { ok, value: el.value }
    }
    case 'value': {
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      return { value: found.el.value }
    }
    case 'readback': {
      const v = visitCheck(p.visit)
      if (v.error) return { error: v.error }
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      return { ok: found.el.value === p.after, value: found.el.value, id: v.id }
    }
    case 'clearPrefix': {
      // 撤销用：选中开头 n 个字后用编辑命令删除，避免直接赋值 el.value。
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      el.focus({ preventScroll: true })
      const n = Math.max(0, Math.min(Number(p.n) || 0, el.value.length))
      if (n === 0) return { value: el.value }
      try {
        el.setSelectionRange(0, n)
        const deleted = document.execCommand('delete', false, null) !== false
        if (!deleted) el.setRangeText('', 0, n, 'end')
      } catch {
        try { el.setRangeText('', 0, n, 'end') } catch { /* 由回读兜底 */ }
      }
      return { value: el.value }
    }
    case 'highlight': {
      const found = boxOf(p.key)
      if (found.error) return { error: found.error }
      const el = found.el
      try {
        window.dispatchEvent(new CustomEvent('clinic-flash-field', { detail: el }))
      } catch { /* 事件不可用时直接加类 */ }
      el.classList.remove('clinic-writing')
      void el.offsetWidth
      el.classList.add('clinic-writing')
      const ms = Number(p.ms) || 500
      setTimeout(() => el.classList.remove('clinic-writing'), ms + 80)
      return true
    }
    default:
      return { error: '未知的写入操作。' }
  }
}

function createLegacyDriver(web, remote, notify, options = {}) {
  const external = !web
  let busy = false,
    stop = false,
    history = []
  async function run(args) {
    if (external) return remote(args.mode === 'observe' ? 'inspect' : 'edit', args)
    if (web.isDestroyed() || !web.getURL().endsWith('/simulator/index.html'))
      throw Error('仿真工作站不可用。')
    const js =
      '(()=>{try{return {data:(' +
      interact.toString() +
      ')(' +
      JSON.stringify({ ...args, keys }) +
      ')}}catch(e){return {error:e.message}}})()'
    const result = await web.executeJavaScript(js, true)
    if (result.error) throw Error(result.error)
    return result.data
  }
  async function inspect(visit) {
    const state = await run({ mode: 'observe', visit })
    state.undo = history.at(-1)?.visit === state.id
    return state
  }
  async function batch({ visit, fields, undo = false }) {
    if (busy) throw Error('正在执行上一笔填写。')
    if (typeof visit !== 'string' || !(external ? /^[A-Za-z0-9][\w./-]{0,63}$/ : /^DEMO-00[123]$/).test(visit)) throw Error('门诊号或操作模式异常。')
    busy = true
    stop = false
    let written = [],
      items = [],
      skipped = [],
      error = ''
    const previous = history.at(-1)
    try {
      const state = await inspect(visit)
      if (state.blocked) throw Error('请先关闭病历上的弹窗。')
      if (undo) {
        if (previous?.visit !== visit) throw Error('没有可撤销的同一患者记录。')
        items = previous.items
          .slice()
          .reverse()
          .map(({ key, after }) => ({ key, before: after, after: '' }))
        if (items.some((x) => state.fields[x.key] !== x.before))
          throw Error('写入后内容已被修改，已保护人工编辑。')
      } else {
        if (!fields || Object.keys(fields).some((k) => !keys.includes(k)))
          throw Error('仅能写入已勾选的病史与检查栏。')
        for (const key of keys) {
          if (!Object.hasOwn(fields, key)) continue
          const after = fields[key]
          if (
            typeof after !== 'string' ||
            !after.trim() ||
            after.length > 3000 ||
            /[\x00-\x09\x0b-\x1f]/.test(after)
          )
            throw Error('请核对字段文本。')
          if (external && after.includes('\n')) throw Error(labels[key] + '含换行。请改为单行，以免触发表单快捷键。')
          if (state.fields[key] !== '') {
            skipped.push(key)
            continue
          }
          items.push({ key, before: '', after })
        }
        if (!items.length) throw Error('没有可填写的空栏。')
      }
      if (!external) await run({ mode: 'preview', visit, fields: {} })
      for (const item of items) {
        if (stop) throw Error('已按要求暂停。')
        const { key } = item
        notify?.({ key, undo })
        await new Promise((done) => setTimeout(done, 220))
        if (stop) throw Error('已停止。')
        let ok = await run({ mode: 'edit', visit, ...item, activate: written.length === 0 })
        if (external && !stop && typeof ok?.needsFocus === 'string' && ok.needsFocus) {
          notify?.({ key, undo, needsFocus: true })
          ok = await run({ mode: 'edit', visit, ...item, focusId: ok.needsFocus })
        }
        if (stop && ok !== true) throw Error('已停止。')
        if (ok !== true) throw Error('未确认写入，请人工核对。')
        written.push(item)
        if (undo) previous.items.pop()
      }
    } catch (e) {
      error = stop
        ? '已停止，请核对最后一栏。'
        : String(e.message)
            .replace(/^Error:\s*/, '')
            .slice(0, 190)
    } finally {
      if (written.length && !undo) history.push({ visit, items: written })
      if (undo && previous?.items.length === 0) history.pop()
      busy = false
    }
    return { written: written.map((i) => i.key), skipped, error, undo: history.at(-1)?.visit === visit }
  }
  return {
    inspect,
    batch,
    cancel() {
      stop = true
    },
    stop() {
      stop = true
    },
    resume() {},
    clear() {
      if (!busy) history = []
    },
    async preview({ visit, fields }) {
      if (!external && !busy) await run({ mode: 'preview', visit, fields })
    },
  }
}

// 现代仿真页驱动：拟人节奏、礼让暂停/继续、逐块回读、整批撤销保护。
function createWriter(web, notify, options = {}) {
  const activity = options.activity || null
  const injectedWait = typeof options.wait === 'function' ? options.wait : null
  const wait = injectedWait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const rng = typeof options.rng === 'function' ? options.rng : Math.random
  const baseTiming = mergeTiming(options.timing)

  let busy = false
  let stopFlag = false
  let paused = false
  let resumeWaiters = []
  let history = []
  let localLastInput = 0
  // 节奏预算：只累计写入相关停顿（礼让等待与点击延迟不计入），保证整批停顿 ≤8s。
  const budget = { used: 0, limit: TIMING.totalBudgetMs }

  if (web && typeof web.on === 'function') {
    try {
      web.on('before-input-event', (_event, input) => {
        // 自动写入自己派发的点击/按键不算医生的手；否则刚点进一栏就会误判“让位”。
        let synthetic = false
        try { synthetic = !!activity?.isSynthetic?.() } catch { /* 测试桩无此方法 */ }
        if (!synthetic && input && (input.type === 'keyDown' || input.type === 'mouseDown')) localLastInput = now()
      })
    } catch { /* 老版本 Electron 无此事件时忽略 */ }
  }

  const rand = (min, max) => Math.round(min + rng() * (max - min))
  function recentInput(ms) {
    try {
      if (activity && typeof activity.recent === 'function' && activity.recent(ms)) return true
    } catch { /* 活动信号异常时退回本进程时间戳 */ }
    return localLastInput > 0 && now() - localLastInput < ms
  }
  function emit(payload) {
    try { notify?.(payload) } catch { /* 通知异常不影响写入 */ }
    try { options.onProgress?.(payload) } catch { /* 同上 */ }
  }
  function humanError(e) {
    const raw = String(e?.message || e || '').replace(/^Error:\s*/, '').trim()
    if (raw && /[\u4e00-\u9fa5]/.test(raw) && raw.length <= 120) return raw
    return '写入中断了，请核对当前病历内容后再试。'
  }
  async function callPage(payload) {
    if (!web || web.isDestroyed?.()) throw Error('仿真工作站不可用。')
    if (typeof web.getURL === 'function' && !web.getURL().endsWith('/simulator/index.html'))
      throw Error('仿真工作站不可用。')
    const js =
      '(()=>{try{return {data:(' +
      pageWriter.toString() +
      ')(' +
      JSON.stringify({ ...payload, keys }) +
      ')}}catch(e){return {error:e.message}}})()'
    const result = await web.executeJavaScript(js, true)
    if (result && result.error) throw Error(result.error)
    return result ? result.data : null
  }
  // 可被 stop 切片打断的等待；每 50ms 检查一次，保证 200ms 内停止。
  // account=true 时计入总节奏预算，超预算的停顿被压缩到 0（不影响输入与回读）。
  async function pause(ms, account = true) {
    let left = Math.max(0, Number(ms) || 0)
    if (account) left = Math.min(left, Math.max(0, budget.limit - budget.used))
    const requested = left
    while (left > 0) {
      if (stopFlag) return false
      const step = Math.min(50, left)
      await wait(step)
      left -= step
    }
    if (account) budget.used += requested
    return !stopFlag
  }
  function wakeResume() {
    const waiters = resumeWaiters.splice(0)
    for (const resolve of waiters) {
      try { resolve() } catch { /* 忽略 */ }
    }
  }
  function stop() {
    stopFlag = true
    if (paused) {
      paused = false
      wakeResume()
    }
  }
  function resume() {
    if (!paused) return
    paused = false
    wakeResume()
  }
  // 礼让：进入栏前/每块前调用。先等 500–800ms；持续输入则暂停等 resume()。
  async function yieldGate(ctx, timing) {
    if (!recentInput(timing.staleInputMs)) return true
    emit({
      phase: 'yield', key: ctx.key, index: ctx.index, total: ctx.total,
      count: ctx.count, undo: !!ctx.undo, message: '检测到你在操作，先让给你。',
    })
    if (!(await pause(rand(timing.yieldWaitMin, timing.yieldWaitMax), false))) return false
    if (stopFlag) return false
    if (recentInput(timing.staleInputMs)) {
      paused = true
      emit({
        phase: 'paused', key: ctx.key, index: ctx.index, total: ctx.total,
        count: ctx.count, undo: !!ctx.undo, message: '已让位给你 · 继续 / 撤销',
      })
      await new Promise((resolve) => resumeWaiters.push(resolve))
      paused = false
      if (stopFlag) return false
      if (recentInput(timing.staleInputMs)) return yieldGate(ctx, timing)
    }
    return true
  }
  async function setStatus(text) {
    try { await callPage({ mode: 'status', text }) } catch { /* 状态同步失败不阻断写入 */ }
  }
  async function clickAt(rect) {
    if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) return false
    if (typeof web.sendInputEvent !== 'function') return false
    try {
      // 这次点击是自动写入发出的，短暂屏蔽活动上报，防止误触发“礼让”。
      try { activity?.markSynthetic?.(300) } catch { /* 老测试桩无此方法 */ }
      const x = Math.round(rect.x)
      const y = Math.round(rect.y)
      web.sendInputEvent({ type: 'mouseMove', x, y })
      await wait(20)
      web.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      await wait(20)
      web.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
      return true
    } catch {
      return false
    }
  }
  async function inspect(visit) {
    const state = await callPage({ mode: 'observe', visit })
    if (!state) throw Error('仿真工作站不可用。')
    state.undo = history.at(-1)?.visit === state.id
    return state
  }
  async function preview({ visit, fields } = {}) {
    if (busy) return
    await callPage({ mode: 'preview', visit, fields: fields || {} })
  }

  async function writeField(item, ctx, timing, mode, fieldPlan) {
    const { key, after } = item
    const fieldNo = keys.indexOf(key) + 1
    const statusText = '正在写入 ' + fieldNo + ' / ' + keys.length + ' 栏'
    emit({ phase: 'focus', key, index: ctx.index, fieldIndex: fieldNo - 1, total: keys.length, batchTotal: ctx.total, count: ctx.count, undo: false, message: statusText })
    await setStatus(statusText)

    const pre = await callPage({ mode: 'observe', visit: ctx.visit })
    if (pre?.blocked) throw new Error('病历窗口上有弹窗，请先关闭再写入。')
    if (pre?.id !== ctx.visit) throw new Error('患者已经切换，请核对门诊号后再写入。')
    if (pre.fields[key] !== '') {
      ctx.skipped.push(key)
      return 'skipped'
    }

    const rect = await callPage({ mode: 'scroll', key })
    const scrollMs = fieldPlan && Number.isFinite(fieldPlan.scrollMs)
      ? fieldPlan.scrollMs
      : rand(timing.scrollPauseMin, timing.scrollPauseMax)
    if (!(await pause(scrollMs))) throw new Error('已停止。')
    await clickAt(rect)
    let focus = await callPage({ mode: 'focusEnsure', key })
    if (!focus?.focused) {
      await clickAt(rect)
      focus = await callPage({ mode: 'focusEnsure', key })
    }
    if (!focus?.focused)
      throw new Error('没能把光标放进「' + labels[key] + '」这一栏，请手动点一下该栏后再试。')

    const prep = await callPage({ mode: 'prepare', key, visit: ctx.visit })
    if (prep?.skipped) {
      ctx.skipped.push(key)
      return 'skipped'
    }

    const preMs = fieldPlan && Number.isFinite(fieldPlan.headMs)
      ? fieldPlan.headMs
      : rand(timing.preTypeMin, timing.preTypeMax)
    if (!(await pause(preMs))) throw new Error('已停止。')

    emit({ phase: 'typing', key, index: ctx.index, fieldIndex: fieldNo - 1, total: keys.length, batchTotal: ctx.total, count: ctx.count, undo: false, message: '正在写入「' + labels[key] + '」' })

    const chunks = fieldPlan?.chunks?.length
      ? fieldPlan.chunks
      : [{ text: after, punct: false }]
    for (let ci = 0; ci < chunks.length; ci++) {
      const chunk = chunks[ci]
      if (stopFlag) throw new Error('已停止。')
      if (!(await yieldGate({ key, index: ctx.index, total: ctx.total, count: ctx.count }, timing)))
        throw new Error('已停止。')
      const piece = chunk.text
      const inserted = await callPage({ mode: 'insert', key, text: piece })
      if (!inserted || inserted.ok === false) {
        // 主路径失败时退回主进程 char 事件，逐字发送（不破坏中文输入法合成的主路径优先）。
        for (const ch of Array.from(piece)) {
          if (stopFlag) throw new Error('已停止。')
          try { web.sendInputEvent({ type: 'char', key: ch }) } catch { /* 由回读兜底 */ }
          await pause(10)
        }
      }
      const plannedDelay = fieldPlan?.chunks?.[ci]?.delayMs
      const delay = mode === 'fast'
        ? timing.fastChunkMs
        : Number.isFinite(plannedDelay)
          ? plannedDelay
          : chunk.punct
            ? rand(timing.punctuationPauseMin, timing.punctuationPauseMax)
            : rand(timing.keyDelayMin, timing.keyDelayMax)
      if (!(await pause(delay))) throw new Error('已停止。')
    }

    const postMs = fieldPlan && Number.isFinite(fieldPlan.tailMs)
      ? fieldPlan.tailMs
      : rand(timing.postTypeMin, timing.postTypeMax)
    if (!(await pause(postMs))) throw new Error('已停止。')

    const readback = await callPage({ mode: 'readback', key, after, visit: ctx.visit })
    if (readback?.error) throw new Error(readback.error)
    if (!readback || readback.ok !== true)
      throw new Error('「' + labels[key] + '」写入后内容对不上，已停下，请核对这一栏，勿重复输入。')

    await callPage({ mode: 'highlight', key, ms: timing.highlightMs }).catch(() => {})
    emit({ phase: 'readback', key, index: ctx.index, fieldIndex: fieldNo - 1, total: keys.length, batchTotal: ctx.total, count: ctx.count + 1, undo: false, message: '已核对「' + labels[key] + '」' })
    return 'written'
  }

  async function clearField(item, ctx, timing, mode) {
    const { key, before } = item
    const fieldNo = keys.indexOf(key) + 1
    emit({ phase: 'focus', key, index: ctx.index, fieldIndex: fieldNo - 1, total: keys.length, batchTotal: ctx.total, count: ctx.count, undo: true, message: '正在撤销「' + labels[key] + '」' })
    await setStatus('正在撤销 ' + fieldNo + ' / ' + keys.length + ' 栏')

    const pre = await callPage({ mode: 'observe', visit: ctx.visit })
    if (pre?.blocked) throw new Error('病历窗口上有弹窗，请先关闭再撤销。')
    if (pre?.id !== ctx.visit) throw new Error('患者已经切换，请核对门诊号后再撤销。')
    if (pre.fields[key] !== before)
      throw new Error('写入后内容有改动，已保护人工修改，不能整批撤销。')

    const rect = await callPage({ mode: 'scroll', key })
    await pause(rand(timing.scrollPauseMin, timing.scrollPauseMax))
    await clickAt(rect)
    const focus = await callPage({ mode: 'focusEnsure', key })
    if (!focus?.focused)
      throw new Error('没能把光标放进「' + labels[key] + '」这一栏，请手动点一下该栏后再试。')
    await pause(rand(timing.preTypeMin, timing.preTypeMax))

    // 撤销是一次点击的整批还原：聚焦后经编辑命令一次清空该栏，再回读核对。
    if (stopFlag) throw new Error('已停止。')
    if (!(await yieldGate({ key, index: ctx.index, total: ctx.total, count: ctx.count, undo: true }, timing)))
      throw new Error('已停止。')
    const n = Math.max(1, before.length)
    const res = await callPage({ mode: 'clearPrefix', key, n })
    if (res?.value) throw new Error('「' + labels[key] + '」撤销后仍有内容，请人工核对。')

    const readback = await callPage({ mode: 'readback', key, after: '', visit: ctx.visit })
    if (!readback || readback.ok !== true)
      throw new Error('「' + labels[key] + '」撤销后仍有内容，请人工核对。')
    await callPage({ mode: 'highlight', key, ms: timing.highlightMs }).catch(() => {})
    return 'cleared'
  }

  async function batch(q = {}) {
    if (busy) throw Error('正在执行上一笔填写。')
    const visit = q.visit
    if (typeof visit !== 'string' || !/^DEMO-00[123]$/.test(visit))
      throw Error('门诊号或操作模式异常。')

    const timing = mergeTiming(baseTiming, q.timing)
    budget.limit = timing.totalBudgetMs
    budget.used = 0
    busy = true
    stopFlag = false
    paused = false
    resumeWaiters = []
    let written = []
    let items = []
    const skipped = []
    let error = ''
    let stopped = false
    let undoMode = q.undo === true
    const previous = history.at(-1)

    try {
      const state = await inspect(visit)
      if (state.blocked) throw new Error('病历窗口上有弹窗，请先关闭再写入。')

      let mode = q.mode === 'fast' || q.mode === 'normal' ? q.mode : (q.paced === false ? 'fast' : 'normal')
      if (state.reducedMotion || options.reducedMotion === true) mode = 'fast'

      if (undoMode) {
        if (!previous || previous.visit !== visit)
          throw new Error('没有可撤销的同一患者记录。')
        // 整批保护：任一栏当前值与写入后记录不一致，整批拒绝，不做任何清空。
        for (const item of previous.items) {
          if (state.fields[item.key] !== item.after)
            throw new Error('写入后内容有改动，已保护人工修改，不能整批撤销。')
        }
        items = previous.items
          .slice()
          .reverse()
          .map(({ key, after }) => ({ key, before: after, after: '' }))
      } else {
        if (!q.fields || Object.keys(q.fields).some((k) => !keys.includes(k)))
          throw new Error('仅能写入已勾选的病史与检查栏。')
        for (const key of keys) {
          if (!Object.hasOwn(q.fields, key)) continue
          const after = q.fields[key]
          if (
            typeof after !== 'string' ||
            !after.trim() ||
            after.length > 3000 ||
            /[\x00-\x09\x0b-\x1f]/.test(after)
          )
            throw new Error('请核对这一栏的文字。')
          if (state.fields[key] !== '') {
            skipped.push(key)
            continue
          }
          items.push({ key, before: '', after })
        }
        if (!items.length) throw new Error('没有需要写入的空栏，已有内容会保留。')
      }

      // 开始真正写入/撤销前先收起绿色占位预览，避免跳过或未写入的栏残留预览。
      await callPage({ mode: 'preview', visit, fields: {} })
      const plan = undoMode ? null : planTiming(items.map((i) => i.after), mode, { reducedMotion: state.reducedMotion })
      const ctx = { visit, total: items.length, count: 0, skipped, index: 0 }

      for (let i = 0; i < items.length; i++) {
        ctx.index = i
        ctx.count = written.length
        if (stopFlag) { stopped = true; break }
        if (!(await yieldGate({ key: items[i].key, index: i, total: items.length, count: written.length, undo: undoMode }, timing))) {
          stopped = true
          break
        }
        if (stopFlag) { stopped = true; break }

        if (undoMode) {
          await clearField(items[i], ctx, timing, mode)
          written.push(items[i])
          if (previous) previous.items.pop()
          await setStatus('已撤销 ' + written.length + ' 栏')
        } else {
          const outcome = await writeField(items[i], ctx, timing, mode, plan?.schedule?.[i])
          if (outcome === 'written') {
            written.push(items[i])
            ctx.count = written.length
            await setStatus('已写入 ' + written.length + ' 栏')
          }
        }

        if (i < items.length - 1 && !stopFlag) {
          const gapMs = plan && Number.isFinite(plan.gapMs)
            ? Math.max(60, plan.gapMs)
            : rand(timing.fieldGapMin, timing.fieldGapMax)
          if (!(await pause(gapMs))) {
            stopped = true
            break
          }
        }
      }

      if (stopFlag) stopped = true
      if (undoMode) {
        await setStatus('已撤销 ' + written.length + ' 栏')
        emit({ phase: stopped ? 'stopped' : 'done', undo: true, count: written.length, total: items.length, stopped, message: stopped ? '已停止，已撤销 ' + written.length + ' 栏' : '已撤销 ' + written.length + ' 栏' })
      } else {
        await setStatus(stopped ? '已停止，已写入 ' + written.length + ' 栏' : '已写入 ' + written.length + ' 栏')
        emit({ phase: stopped ? 'stopped' : 'done', undo: false, count: written.length, total: items.length, stopped, message: stopped ? '已停止，已写入 ' + written.length + ' 栏' : '已写入 ' + written.length + ' 栏' })
      }
      if (stopped) emit({ phase: 'stopped', stop: true, count: written.length, total: items.length })
    } catch (e) {
      if (stopFlag) {
        stopped = true
        error = '已停止，请核对最后一栏。'
        emit({ phase: 'stopped', stop: true, count: written.length, total: items.length, message: error })
      } else {
        error = humanError(e)
        emit({ phase: 'error', count: written.length, total: items.length, message: error })
      }
    } finally {
      // 记账放在 finally：即使中途停止或回读失败，已完整写入的栏仍可整批撤销。
      if (written.length && !undoMode) history.push({ visit, items: written.slice() })
      if (undoMode && previous && previous.items.length === 0) history.pop()
      busy = false
      paused = false
      resumeWaiters = []
    }
    return {
      written: written.map((i) => i.key),
      skipped,
      error,
      stopped,
      count: written.length,
      total: items.length,
      undo: history.at(-1)?.visit === visit,
    }
  }

  function clear() {
    if (!busy) history = []
  }

  return { inspect, batch, preview, cancel: stop, stop, resume, clear }
}

function createDriver(web, remote, notify, options = {}) {
  // 真实 Electron WebContents 具备 sendInputEvent；测试桩与旧 remote 通道走兼容实现。
  const modern =
    !!web &&
    typeof web.sendInputEvent === 'function' &&
    typeof web.executeJavaScript === 'function'
  return modern ? createWriter(web, notify, options) : createLegacyDriver(web, remote, notify, options)
}

module.exports = { labels, keys, TIMING, planTiming, createDriver, createWriter }
