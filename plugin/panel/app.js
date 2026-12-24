'use strict'
const $ = (id) => document.getElementById(id),
  call = window.clinic.call
const icon = {
  mic: 'M9 5a3 3 0 1 1 6 0v6a3 3 0 1 1-6 0z M5 10v1a7 7 0 0 0 14 0v-1 M12 18v4 M9 22h6',
  pin: 'M9 3h6l-1 8 4 3v1H6v-1l4-3z M12 15v7 M7 3h10',
  up: 'M12 15V3m-5 5 5-5 5 5 M4 15v5h16v-5',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4 M7 5v4h4V5z M13 15v4h4v-4z',
  close: 'M5 5l14 14 M19 5 5 19',
  fold: 'M4 12h16',
  stop: 'M6 6h12v12H6z',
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
  $('status').textContent = text
  $('status').classList.toggle('error', error)
}
async function guard(f) {
  try {
    await f()
  } catch (e) {
    status(e.message, true)
  }
}
const bind = (id, fn) => ($(id).onclick = () => guard(fn))
function modal(title, content, actions = []) {
  const d = $('modal')
  if (d.open) d.close()
  d.querySelector('h3').textContent = title
  $('detail').replaceChildren(...content)
  $('choices').replaceChildren(...actions)
  d.showModal()
  d.scrollTop = 0
}
function close() {
  $('modal').close()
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
function tab(id) {
  for (const el of document.querySelectorAll('section')) el.hidden = el.id !== id
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('active', b.dataset.tab === id)
  document.querySelector('main').scrollTop = 0
}
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => tab(b.dataset.tab)
let info,
  state,
  bound,
  draft,
  mode = 'dom',
  engine = 'local',
  group = true,
  turns = [],
  busy = false,
  locked = false,
  manual = new Set(),
  excluded = new Set(),
  revision = 0
let active = false,
  paused = false,
  decoding = false,
  waiting = 0,
  seconds = 0,
  transcribing = false,
  playing = null,
  building = false
const controls = {},
  sourceText = () =>
    turns
      .map((t) => (t.family ? '家属：' + t.text : t.role === '未区分' ? t.text : t.role + '：' + t.text))
      .join('\n')
const working = () => active || decoding || waiting > 0 || transcribing || building
function chosen() {
  return Object.fromEntries(
    Object.entries(controls)
      .filter(([k, v]) => v.check.checked && v.box.value.trim() && !state.fields[k])
      .map(([k, v]) => [k, v.box.value.trim()]),
  )
}
function update() {
  if (!info) return
  locked = state.id !== bound.id
  $('pid').textContent = bound.name + '  ·  ' + bound.id
  $('mismatch').hidden = !locked
  $('mismatch').textContent =
    '当前工作站已切换至 ' + state.id + '。请切回 ' + bound.id + '，或点「新接诊」清空并重新绑定。'
  for (const [k, v] of Object.entries(controls)) {
    v.check.disabled = !v.box.value.trim() || !!state.fields[k] || locked
    v.row.classList.toggle('filled', !!v.box.value.trim())
    v.check.checked = !v.check.disabled && !excluded.has(k)
    v.caption.textContent =
      info.labels[k] +
      (state.fields[k] && !locked
        ? state.fields[k] === v.box.value
          ? ' · 已填'
          : ' · 已有原文'
        : manual.has(k)
          ? ' · 手改'
          : '')
    v.source.hidden = !draft?.evidence[k]?.length
  }
  const sel = Object.keys(chosen()).length
  $('fill').classList.toggle('stop', busy)
  $('fill').textContent = busy ? '停止填写  ·  Esc' : sel ? '确认填写  ' + sel + ' 项' : '确认填写'
  $('fill').disabled = !busy && (working() || !sel || locked || state.blocked || !$('script').hidden)
  $('undo').disabled = !state.undo || locked || state.blocked || busy || working()
  $('count').textContent = Object.values(controls).filter((v) => v.box.value.trim()).length + '/6'
  $('miniText').textContent = active ? (paused ? '已暂停' : '录音中') : busy ? '填写中' : '门诊听记'
  $('miniTime').textContent = $('time').textContent
  $('pause').hidden = !active
  $('pause').textContent = paused ? '继续' : '暂停'
  $('record').disabled = !active && (busy || working() || locked || !$('script').hidden)
  $('demo').disabled = $('upload').disabled = busy || working() || locked
  $('new').disabled = busy || working()
  $('settings').disabled = busy || working()
  $('edit').disabled = $('addLine').disabled = $('extract').disabled = busy || working()
  $('ai').disabled = !info.model || !turns.length || working() || busy || locked
  $('ghost').disabled = busy || locked || state.blocked
  $('fields').inert = $('turns').inert = busy
}
function renderFields() {
  for (const [k, label] of Object.entries(info.labels)) {
    const row = make('div', undefined, 'field')
    const check = make('input'),
      caption = make('b', label),
      box = make('textarea')
    box.rows = 1
    box.maxLength = 3000
    box.placeholder = '未提及'
    box.setAttribute('aria-label', label + '草稿')
    box.id = 'draft-' + k
    check.type = 'checkbox'
    check.setAttribute('aria-label', '填写' + label)
    const source = button('查看原话', () => evidence(k))
    row.append(check, caption, source, box)
    controls[k] = { box, check, caption, row, source }
    check.onchange = () => {
      if (check.checked) excluded.delete(k)
      else excluded.add(k)
      changed()
    }
    box.oninput = () => {
      manual.add(k)
      changed()
      status('已保留手动修改，请核对后再填写。')
    }
    $('fields').append(row)
  }
}
let previewTimer
function changed() {
  update()
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => guard(refreshGhost), 110)
}
async function refreshGhost() {
  if (!locked && !busy && !state.blocked)
    await call('preview', { visit: bound.id, fields: $('ghost').checked ? chosen() : {} })
}
$('ghost').onchange = () => {
  guard(refreshGhost)
  status($('ghost').checked ? '绿色文字仅为预览，尚未写入。' : '已关闭预览。')
}
async function observe() {
  const next = await call('inspect')
  if (JSON.stringify(next) === JSON.stringify(state)) return
  state = next
  if (next.id !== bound.id && active) await stopRecording()
  changed()
}
async function summarize(model = false) {
  const token = ++revision
  const transcript = sourceText()
  const data = await call(model ? 'model' : 'extract', transcript)
  if (token !== revision) return
  draft = data
  const req = data.request,
    bar = $('request')
  bar.hidden = !req
  bar.replaceChildren()
  if (req) {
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
  if (turns.length && manual.size) notes.push('已保留手改字段，请与最新原话核对。')
  $('warnings').textContent = !turns.length
    ? '录音或载入示例后，这里会提示遗漏和矛盾。'
    : notes.length
      ? notes.join('\n')
      : '请核对时长、眼别与数字，确认后再填写。'
  $('warnings').parentElement.classList.toggle('neutral', !notes.length)
  changed()
  const q = draft.fields.chief || transcript.slice(0, 80)
  $('suggested').replaceChildren()
  if (q) {
    const hits = await call('search', q)
    if (token === revision && hits[0]) $('suggested').append(hit(hits[0], true))
  }
}
function evidence(key) {
  const texts = draft.evidence[key],
    body = []
  for (const text of texts) {
    body.push(make('blockquote', text))
    const clips = turns.filter((t) => t.samples && t.text.includes(text))
    for (const t of clips) body.push(button('回听录音  ' + clock(t.start), () => play(t), 'outline'))
  }
  if (manual.has(key)) body.push(make('p', '字段已手改，上方为修改前的依据。', 'sub'))
  modal(info.labels[key] + ' · 原话依据', body, [
    button(
      '查看问诊原文',
      () => {
        close()
        tab('notes')
      },
      'primary',
    ),
  ])
}
async function reset() {
  revision++
  manual.clear()
  excluded.clear()
  playing?.stop()
  playing = null
  clearTimeout(previewTimer)
  await call('clear')
  failed = 0
  state = await call('inspect')
  bound = state
  turns = []
  seconds = 0
  meter()
  $('ghost').checked = false
  $('script').value = ''
  $('query').value = ''
  $('hits').replaceChildren()
  editing(false)
  renderTurns()
  await summarize()
  await refreshGhost()
  tab('draft')
  status('仅限模拟资料 · 确认前不写入')
}
function replaceIfNeeded(yes, fn) {
  if (turns.length || manual.size || $('script').value.trim())
    confirmAction('替换当前记录？', '将清空本次浮窗里的转写和草稿。已填写的病历不会被清除。', yes, fn)
  else return fn()
}
bind('new', () =>
  confirmAction('开始新接诊？', '将清空本次录音、草稿与撤销记录，并绑定工作站当前患者。', '新接诊', reset),
)
bind('demo', () =>
  replaceIfNeeded('载入示例', async () => {
    await reset()
    turns = (await call('extract', info.demo)).turns
    renderTurns()
    await summarize()
    status('示例已生成 · 请核对勾选项')
  }),
)
function editing(on) {
  $('script').hidden = $('extract').hidden = !on
  $('turns').hidden = $('ai').hidden = $('addLine').hidden = on
  $('edit').textContent = on ? '取消编辑' : '编辑全文'
  $('statement').textContent = on
    ? '每行一句，建议用「医生：」「患者：」区分角色。修改原文后请核对手改字段。'
    : '点击回听可核对原话。说话人分组只作提示，请确认身份。'
  update()
}
function renderTurns() {
  const rows = $('turns')
  rows.replaceChildren()
  if (!turns.length) {
    rows.append(button('粘贴问诊文本', () => $('edit').click(), 'outline'))
    return
  }
  for (const [idx, t] of turns.entries()) {
    const div = make('div', undefined, 'turn')
    const roles = [...new Set(['未区分', '医生', '患者', t.speaker, t.role].filter(Boolean))]
    const select = selector(
      roles.map((r) => [r, r]),
      t.role,
    )
    select.setAttribute('aria-label', '第' + (idx + 1) + '句说话人')
    select.onchange = () => {
      t.role = select.value
      t.family = false
      guard(summarize)
      if (
        t.speaker?.startsWith('说话人') &&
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
    const meta = line(select, make('span', t.family ? '家属发言，未提取' : '', 'sub'), make('i'))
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
      guard(summarize)
    }
    div.append(meta, txt)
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
  turns.push({ role: '未区分', text: '' })
  renderTurns()
  $('turns').lastElementChild.lastElementChild.focus()
})
bind('extract', async () => {
  const text = $('script').value.trim()
  if (!text) throw Error('原文为空，请输入内容。')
  const incoming = (await call('extract', text)).turns
  turns = incoming.map((t) => ({ ...turns.find((old) => old.text === t.text), ...t }))
  $('script').value = ''
  editing(false)
  renderTurns()
  await summarize()
  tab('draft')
  status('已根据问诊原文更新。')
})
bind('ai', () =>
  confirmAction(
    '发送模拟文本至 DSH？',
    '将把当前转写发给 ' +
      info.model.provider +
      ' / ' +
      info.model.model +
      '。可能产生费用并留下请求记录。请勿发送真实患者资料。',
    '仅发送本次文本',
    async () => {
      building = true
      update()
      status('DSH 正在核对…')
      try {
        await summarize(true)
        tab('draft')
        status('已核对，原文不足的结果不会补入。')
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
  const q = $('query').value.trim()
  const hits = await call('search', q)
  $('hits').replaceChildren(
    ...(hits.length
      ? hits.map((h) => hit(h))
      : [make('p', '没有匹配的原文，试试「眼压」或导入资料。', 'sub')]),
  )
}
$('lookup').onsubmit = (e) => {
  e.preventDefault()
  guard(search)
}
async function browse() {
  tab('books')
  $('query').value = draft.fields.chief || '眼压'
  await search()
}
bind('goRef', browse)
document.querySelector('[data-tab=books]').onclick = () =>
  guard(() => ($('query').value ? tab('books') : browse()))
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
function enqueue(samples, start) {
  samples = samples.slice()
  waiting++
  update()
  queue = queue.then(async () => {
    try {
      status('本地转写中 · ' + clock(start))
      const { text, speaker } = await call('recognize', { samples, engine, group })
      if (!text) throw Error('未识别出文字。')
      if (text) {
        turns.push({ text, role: speaker, speaker, samples, start })
        renderTurns()
        await summarize()
      }
    } catch (e) {
      failed++
      turns.push({ text: '', role: '未区分', samples, start })
      renderTurns()
      status('转写失败，可在原文中回听。' + e.message, true)
    } finally {
      waiting--
      update()
      if (!waiting)
        status(
          failed
            ? '有 ' + failed + ' 段未转写，请在问诊原文中回听。'
            : !turns.length
              ? '未识别出文字，请检查音量或回到原文。'
              : active
                ? '录音中 · 分段转写'
                : '转写完成，请核对原文和说话人。',
          !!failed,
        )
    }
  })
}
async function startRecording() {
  transcribing = true
  update()
  failed = 0
  try {
    if (!(await call('mic'))) throw Error('未获得麦克风权限。请在系统设置中允许，或导入录音。')
    playing?.stop()
    microphone = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    audioCtx = new AudioContext({ sampleRate: 16000 })
    await audioCtx.audioWorklet.addModule('mic.js')
    if (audioCtx.sampleRate !== 16000) throw Error('录音设备不支持 16 kHz，请导入音频。')
    processor = new AudioWorkletNode(audioCtx, 'clinic-mic')
    segment = segmenter(enqueue)
    processor.port.onmessage = ({ data }) => {
      if (!active || paused) return
      segment.add(data)
      if (seconds >= 3600) guard(stopRecording)
    }
    audioCtx.createMediaStreamSource(microphone).connect(processor)
    processor.connect(audioCtx.destination)
    await audioCtx.resume()
    active = true
    paused = false
    decorate($('record'), 'stop', '结束录音')
    $('record').classList.add('hot')
    status('录音中 · 停顿后将自动转写')
  } catch (e) {
    await stopRecording()
    throw e
  } finally {
    transcribing = false
    update()
  }
}
async function stopRecording() {
  active = false
  paused = false
  segment?.flush()
  processor?.disconnect()
  microphone?.getTracks().forEach((t) => t.stop())
  if (audioCtx && audioCtx.state !== 'closed') await audioCtx.close()
  microphone = null
  processor = null
  audioCtx = null
  segment = null
  decorate($('record'), 'mic', '开始录音')
  $('record').classList.remove('hot')
  meter()
  update()
  status(waiting ? '等待本地转写…' : '已停止录音，请核对内容。')
}
function readyToRecord() {
  if (engine === 'dsh' || info.speechInstalled) return true
  modal(
    '请先准备本地语音模型',
    [
      make(
        'p',
        'Mac 请运行「准备语音模型.command」，Windows 请运行 Prepare-Voice.cmd。源码版请运行 npm run setup。完成后重新打开助手，也可先载入示例或粘贴问诊原文。',
      ),
    ],
    [button('知道了', close, 'primary')],
  )
  return false
}
bind('record', () => (active ? stopRecording() : readyToRecord() && startRecording()))
bind('pause', () => {
  paused = !paused
  microphone.getAudioTracks().forEach((t) => (t.enabled = !paused))
  if (paused) segment.flush()
  status(paused ? '已暂停录音' : '正在录音')
  update()
})
bind('upload', () => readyToRecord() && $('audioFile').click())
$('audioFile').onchange = () => {
  const file = $('audioFile').files[0]
  $('audioFile').value = ''
  if (!file) return
  guard(() =>
    replaceIfNeeded('导入录音', async () => {
      if (file.size > 100 * 1024 ** 2) throw Error('录音请限制在 100 MiB 以内。')
      decoding = true
      update()
      try {
        const context = new OfflineAudioContext(1, 1, 16000)
        const audio = await context.decodeAudioData(await file.arrayBuffer())
        if (audio.duration > 3600) throw Error('单段录音不超过 60 分钟。')
        await reset()
        failed = 0
        tab('notes')
        const data = audio.getChannelData(0),
          s = segmenter(enqueue)
        for (let i = 0; i < data.length; i += 320) s.add(data.subarray(i, i + 320))
        s.flush()
        meter()
        if (!waiting) status('未检测到明显人声，请检查音量。', true)
        else {
          await queue
          if (turns.length && !failed) tab('draft')
        }
      } finally {
        decoding = false
        update()
      }
    }),
  )
}
bind('settings', () => {
  const input = selector(
    [
      ['local', '助手本地 · SenseVoice'],
      ['dsh', 'DSH 本地 · SenseVoice'],
    ],
    engine,
  )
  const motion = selector(
    [
      ['dom', '仿真前端 · 文本输入'],
      ['cua', 'DSH 自动电脑操作 · 实验性'],
    ],
    mode,
  )
  const grouping = selector(
    [
      ['yes', '分组后手动确认医患身份'],
      ['no', '不做声音分组'],
    ],
    group ? 'yes' : 'no',
  )
  input.options[1].disabled = !['standby', 'ready'].includes(info.localVoice)
  motion.options[1].disabled = !info.cua
  grouping.disabled = !info.speakers
  const body = [
    make('label', '转写引擎'),
    input,
    make(
      'p',
      input.options[1].disabled
        ? 'DSH 本地引擎未就绪。请从已启用本地模型的 DSH 会话启动。'
        : '两种模式均在本地转写，不自动转到云端。',
      'sub',
    ),
    make('label', '说话人分组'),
    grouping,
    make(
      'p',
      info.speakers ? '仅适用于单人轮流说话的两人录音，短句和相近声音可能无法区分。' : '未安装可选分组模型。',
      'sub',
    ),
    make('label', '填写方式'),
    motion,
    make(
      'p',
      info.cua
        ? '使用 DSH 独立服务，仅定位仿真工作站。系统需授权，服务可能记录工具调用。'
        : '如需体验内置电脑操作，请在 DSH 标准模式中开启对应插件并用 /clinic 启动。',
      'sub',
    ),
    make('p', '音频与草稿只保留在本次接诊中。参考书留在本机。诊断、处置、处方和签名由医生手动处理。', 'sub'),
  ]
  modal('助手设置', body, [
    button(
      '完成',
      () => {
        engine = input.value
        mode = motion.value
        group = grouping.value === 'yes'
        close()
        voiceNote()
        status(motion.selectedOptions[0].textContent)
      },
      'primary',
    ),
  ])
})
function voiceNote() {
  $('voiceNote').textContent =
    (engine === 'dsh' ? 'DSH 本地' : '助手本地') +
    ' SenseVoice · ' +
    (group ? '双人分组' : '未启用分组') +
    '。' +
    (info.model ? '模型复核需另行确认。' : '在 DSH 会话内可选模型复核。')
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
  confirmAction('结束仿真？', '录音、草稿与仿真病历会一并清除。已导入的资料会保留。', '结束', () =>
    call('quit'),
  ),
)
async function execute(request) {
  busy = true
  update()
  status('开始核对 ' + request.visit)
  try {
    const result = await call('batch', request)
    await observe()
    if (result.error)
      status((result.written.length ? '已完成 ' + result.written.length + ' 项。' : '') + result.error, true)
    else
      status(
        (request.undo ? '已撤销 ' : '已填入并回读 ') +
          result.written.length +
          ' 项' +
          (result.skipped.length ? '，跳过已有内容 ' + result.skipped.length + ' 项' : '') +
          '。',
      )
  } finally {
    busy = false
    changed()
  }
}
bind('fill', async () => {
  if (busy) return call('stop')
  await observe()
  if ($('fill').disabled) return
  const fields = chosen(),
    visit = bound.id,
    token = revision
  const body = [
    make('p', bound.name + ' · ' + visit + ' · ' + (mode === 'dom' ? '仿真前端' : 'DSH 电脑操作'), 'meta'),
  ]
  for (const [k, v] of Object.entries(fields)) body.push(make('b', info.labels[k]), make('p', v))
  if (draft.warnings.length) body.push(make('p', draft.warnings.join('\n'), 'advice'))
  body.push(make('p', '只填写空栏，不提交或签名。填写过程中按 Esc 可停止。', 'sub'))
  modal('核对后填写 ' + Object.keys(fields).length + ' 项', body, [
    button('返回修改', close, 'outline'),
    button(
      '核对无误，填入',
      async () => {
        close()
        await observe()
        if (
          token !== revision ||
          locked ||
          state.blocked ||
          working() ||
          JSON.stringify(chosen()) !== JSON.stringify(fields)
        )
          throw Error('病历或草稿发生变化，请重新核对。')
        await execute({ visit, fields, mode })
      },
      'primary',
    ),
  ])
})
bind('undo', () =>
  confirmAction('撤销上次填写？', '仅撤销本次患者最近一次由助手写入、且之后未修改的字段。', '撤销填写', () =>
    execute({ visit: bound.id, mode, undo: true }),
  ),
)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && busy) {
    e.preventDefault()
    guard(() => call('stop'))
  }
})
window.clinic.progress(({ key, undo, stop }) => {
  if (stop) {
    if (busy) guard(() => call('stop'))
    return
  }
  status((undo ? '正在撤销' : '正在填写') + info.labels[key] + '…')
})
guard(async () => {
  info = await call('info')
  state = info.state
  bound = state
  $('host').textContent = info.dsh ? 'DSH 仿真' : '本地仿真'
  if (['standby', 'ready'].includes(info.localVoice)) engine = 'dsh'
  group = info.speakers
  renderFields()
  meter()
  voiceNote()
  renderTurns()
  await summarize()
  setInterval(() => {
    if (!busy) guard(observe)
  }, 480)
})
