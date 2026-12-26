'use strict'
const $ = (id) => document.getElementById(id),
  call = window.clinic.call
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
  d.classList.remove('settings-modal', 'help-modal')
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
  selecting = false,
  draftVisit = '',
  engine = 'local',
  group = false,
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
let nextId = 1,
  encounterEpoch = 0,
  extracting = false,
  fieldVersion = 0
const acceptedSources = new Map()
const tentative = new Set()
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
  $('review').hidden = true
  $('review').replaceChildren()
}
function chosen() {
  return Object.fromEntries(
    Object.entries(controls)
      .filter(([k, v]) => !tentative.has(k) && v.check.checked && v.box.value.trim() && !state.fields[k])
      .map(([k, v]) => [k, v.box.value.trim()]),
  )
}
function update() {
  if (!info) return
  locked = !!state.id && state.id !== bound.id
  $('pid').textContent = bound.id ? bound.name + '  ·  ' + bound.id : '独立草稿'
  $('pid').title = state.title || '尚未连接病历'
  $('target').textContent = state.id ? '更换病历' : '选择病历'
  $('target').disabled = busy || working()
  $('previewLabel').hidden = state.source !== 'dom'
  $('refresh').hidden = state.source !== 'cua'
  $('refresh').disabled = busy || working()
  $('mismatch').hidden = !locked
  $('mismatch').textContent =
    '当前工作站已切换至 ' + state.id + '。请切回 ' + bound.id + '，或点「新接诊」清空并重新绑定。'
  for (const [k, v] of Object.entries(controls)) {
    v.check.disabled = missing(k) || !v.box.value.trim() || !!state.fields[k] || locked || extracting
    v.row.classList.toggle('filled', !!v.box.value.trim())
    const review = tentative.has(k) && !!v.box.value.trim()
    v.row.classList.toggle('tentative', review)
    v.check.checked = !v.check.disabled && !excluded.has(k) && !review
    v.source.textContent = review ? '核对原话' : '查看原话'
    v.caption.textContent =
      info.labels[k] +
      (missing(k) ? ' · 未识别' : state.fields[k] && !locked
        ? state.fields[k] === v.box.value
          ? ' · 已填'
          : ' · 已有原文'
        : review
          ? ' · 待核对'
          : manual.has(k)
            ? acceptedSources.has(k)
              ? ' · 已核对'
              : ' · 手改'
            : '')
    v.source.hidden = !review && !(acceptedSources.has(k) || draft?.sources[k]?.length)
  }
  const sel = Object.keys(chosen()).length
  $('fill').classList.toggle('stop', busy)
  $('fill').textContent = busy ? '停止填写  ·  Esc' : sel ? '确认填写  ' + sel + ' 项' : '确认填写'
  if (!busy && !state.id) $('fill').textContent = '选择病历后填写'
  $('fill').disabled = !busy && (working() || (state.id && (!sel || locked || state.blocked || !$('script').hidden)))
  $('undo').disabled = !state.undo || locked || state.blocked || busy || working()
  const total = Object.values(controls).filter((v) => v.box.value.trim()).length
  const pending = [...tentative].filter((k) => controls[k].box.value.trim()).length
  $('count').textContent = total + '/6'
  const summary = $('summary')
  summary.textContent =
    extractionError ||
    (pending
      ? pending + ' 栏待核对。点「核对原话」确认是患者本人的情况，确认后才能填写。'
      : turns.length && !total && !extracting
        ? '尚未提取到可用内容。请在问诊原文中核对文字和角色，或手动补录。'
        : '')
  summary.hidden = !summary.textContent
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
  $('aiDraft').hidden = !turns.some((t) => t.text.trim())
  $('aiDraft').disabled = working() || busy || locked || !$('script').hidden
  $('aiDraft').textContent = info.model ? 'AI 提取' : '配置 AI'
  $('proofread').disabled = working() || busy || locked || (info.model && !turns.some((t) => t.text.trim()))
  $('proofread').textContent = info.model ? '文字纠错' : '配置文字纠错'
  $('corrections').inert = busy || working() || locked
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
      if (check.checked && tentative.has(k)) {
        check.checked = false
        evidence(k)
        return
      }
      if (check.checked) excluded.delete(k)
      else excluded.add(k)
      changed()
    }
    box.oninput = () => {
      fieldVersion++
      manual.add(k)
      acceptedSources.delete(k)
      clearReview()
      changed()
      status('已保留手动修改，请核对后再填写。')
    }
    $('fields').append(row)
  }
}
let previewTimer
function changed() {
  if (!draftVisit && bound.id && (turns.length || manual.size)) draftVisit = bound.id
  update()
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => guard(refreshGhost), 110)
}
async function refreshGhost() {
  if (state.source === 'dom' && !locked && !busy && !state.blocked)
    await call('preview', { token: state.token, visit: bound.id, fields: $('ghost').checked ? chosen() : {} })
}
$('ghost').onchange = () => {
  guard(refreshGhost)
  status($('ghost').checked ? '绿色文字仅为预览，尚未写入。' : '已关闭预览。')
}
async function observe() {
  const next = await call('inspect')
  if (JSON.stringify(next) === JSON.stringify(state)) return
  if (next.id !== state.id) {
    encounterEpoch++
    clearReview()
    clearCorrections()
  }
  state = next
  if (next.token !== bound.token) {
    bound = next
    $('ghost').checked = false
    if (!next.id) status('病历已断开，草稿和录音保留在助手中。')
  } else if (next.id !== bound.id && active) await stopRecording()
  changed()
}
async function summarize(keepCorrections = false) {
  if (!keepCorrections) clearCorrections()
  const token = ++revision
  clearReview()
  extractionError = ''
  $('pending').hidden = true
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
    for (const k of Object.keys(controls)) if (!manual.has(k)) tentative.delete(k)
    // 未确认角色的病史只展示为候选，检查数据仍要求医生口述。
    for (const [key, refs] of Object.entries(data.sources)) {
      if (!refs.some((s) => s.role === '未区分')) continue
      if (!['exam', 'tests'].includes(key)) {
        if (!manual.has(key) && data.fields[key]) tentative.add(key)
        continue
      }
      data.pending.push({
        reason: info.labels[key] + '候选 · 请先在问诊原文中确认说话人：' + data.fields[key],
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
  renderPending()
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
  if (turns.length && !Object.values(draft.fields).some(Boolean) && !manual.size)
    notes.unshift('暂无可直接填写的内容。请核对角色和原话，或手动补录。')
  if (turns.length && manual.size) notes.push('请对照最新原话核对已确认和手改的内容。')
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
function sourceNodes(sources) {
  const nodes = []
  for (const s of sources) {
    const index = turns.findIndex((t) => t.id === s.id)
    const turn = turns[index]
    const label = s.label && s.label !== s.role ? s.role + '（原标' + s.label + '）' : s.role
    nodes.push(make('blockquote', (index < 0 ? '' : '第 ' + (index + 1) + ' 句 · ') + label + '　' + s.quote))
    if (turn && turn.original !== undefined && turn.original !== turn.text)
      nodes.push(make('p', '编辑前　' + turn.original, 'sub'))
    if (turn?.samples) nodes.push(button('回听录音 ' + clock(turn.start), () => play(turn), 'outline'))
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
  root.replaceChildren()
  root.hidden = !draft.pending.length
  if (root.hidden) return
  root.append(make('div', '待核对 · ' + draft.pending.length + ' 项（未纳入填写）', 'review-heading'))
  for (const item of draft.pending) {
    const card = make('details', undefined, 'review-item')
    card.open = item.kind !== '家属'
    card.append(make('summary', item.reason), ...sourceNodes(item.sources))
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
  $('corrections').replaceChildren()
  $('corrections').hidden = true
}
function pairedText(before, after) {
  let start = 0,
    end = 0
  const limit = Math.min(before.length, after.length)
  while (start < limit && before[start] === after[start]) start++
  while (end < limit - start && before.at(-1 - end) === after.at(-1 - end)) end++
  return [before, after].map((text, i) => {
    const row = make('p')
    row.append(
      make('b', i ? '建议　' : '原文　'),
      text.slice(0, start),
      make(i ? 'ins' : 'del', text.slice(start, text.length - end) || '∅'),
      text.slice(text.length - end),
    )
    return row
  })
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
      status('患者或原文已变化，已丢弃过期纠错。', true)
      return
    }
    root.hidden = false
    const title = make('div', undefined, 'review-heading')
    root.append(title)
    const count = () => {
      const n = root.querySelectorAll('.correction').length
      title.textContent = n
        ? '文字纠错 · ' + n + ' 处待核对'
        : result.corrections.length
          ? '本次纠错已处理完毕'
          : '没有可用的纠错建议'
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
      card.append(header, ...pairedText(item.before, item.after))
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
            '采用纠错',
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
              status('已更新第 ' + (idx + 1) + ' 句和草稿，保留手改字段。')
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
    '发送问诊原文进行文字纠错？',
    '将向 ' +
      info.llm.name +
      ' / ' +
      info.llm.model +
      ' 发送当前模拟转写和说话人角色，不发送录音或六栏草稿。可能产生费用。确认后仅显示建议。',
    '发送并纠错',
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
    status('记录已变化，未采用过期的模型结果。', true)
    return
  }
  tab('draft')
  const root = $('review')
  const issues = result.warnings.filter((w) => w.startsWith('模型'))
  const suggestions = result.suggestions || []
  const agreement = result.agreed?.map((k) => info.labels[k]).join('、')
  root.hidden = false
  root.append(
    make(
      'div',
      suggestions.length ? '模型建议 · 请逐项核对' : agreement ? '模型核对完成' : '没有可采用的模型建议',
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
      make('p', '说话人未区分，请确认内容属于患者本人，并核对转写。'),
    )
  if (manual.has(key) && !acceptedSources.has(key))
    body.push(make('p', '字段已手改，上方为本地提取依据，请核对。', 'sub'))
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
async function selectTarget(action, index, system = false) {
  if (selecting || busy) return
  selecting = true
  $('modal').onclose = null
  update()
  close()
  status('正在连接病历…')
  try {
    let result
    try {
      result = await call('target', { action, index, system })
    } catch (err) {
      if (action === 'windows' || action === 'bind') {
        await observe()
        if (/timed out|超时/i.test(err.message)) throw Error('连接超时，请重新选择应用并及时确认 DSH 授权。')
      }
      throw err
    }
    if (action === 'apps' || action === 'windows') {
      const apps = action === 'apps'
      const titles = apps ? result : result.titles
      if (!titles.length) {
        await call('cancelSelection')
        throw Error('没有可见的目标，请先打开并显示病历。')
      }
      let pick, grid, selected = -1
      const cards = []
      if (apps) {
        pick = selector([['', '请选择应用'], ...titles.map((s, i) => [String(i), s])], '')
        pick.setAttribute('aria-label', '目标应用')
      } else {
        // A preview card per window, like Win+Tab. Titles stay in the DOM as
        // text and every action is still addressed by list index.
        grid = make('div', undefined, 'window-grid')
        grid.setAttribute('role', 'radiogroup')
        grid.setAttribute('aria-label', '病历窗口')
        const thumbs = Array.isArray(result.thumbs) ? result.thumbs : []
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
      }
      const detail = []
      if (apps) detail.push(pick)
      else detail.push(make('p', '共 ' + titles.length + ' 个可见窗口 · 点选卡片，或按 Tab 后用方向键切换。', 'sub'), grid)
      detail.push(make('p', apps ? '请选择已打开模拟病历的浏览器或客户端。只授权目标应用。' :
        '将只读识别当前可见病历。请先核对门诊号，保持要填写的输入框可见。', 'sub'))
      const systemInput = make('input')
      systemInput.type = 'checkbox'
      if (!apps && result.systemInput) {
        const option = make('label', ' 使用系统鼠标点击（可选，需 DSH 授权）', 'check')
        option.prepend(systemInput)
        detail.push(option)
      } else if (!apps) {
        detail.push(make('p', '已选用 DSH 窗口点击。无需开启系统鼠标，填写前会核对输入焦点。', 'sub'))
      }
      const next = button(apps ? '查看窗口' : '识别病历', () =>
        selectTarget(apps ? 'windows' : 'bind', apps ? Number(pick.value) : selected, systemInput.checked), 'primary')
      const syncMode = () => {
        if (!apps && result.systemInput) systemInput.checked = titles[selected] === '门诊病历 - Windows 客户端'
      }
      const updateNext = () => { next.disabled = apps ? pick.value === '' : selected < 0 }
      function choose(index, focus) {
        selected = index
        for (const card of cards) {
          const on = Number(card.dataset.index) === index
          card.classList.toggle('picked', on)
          card.setAttribute('aria-checked', String(on))
          if (on && focus) card.focus()
        }
        syncMode()
        updateNext()
      }
      if (apps) {
        pick.onchange = updateNext
        if (titles.includes('门诊病历') && titles.filter(t => t === '门诊病历-焦点版').length === 1) {
          pick.value = String(titles.indexOf('门诊病历-焦点版'))
          detail.push(make('p', '检测到两个客户端。已预选能报告输入焦点的版本，请核对应用名。', 'sub'))
        }
      } else if (titles.length === 1) choose(0, false)
      updateNext()
      modal(apps ? '选择应用' : '选择病历窗口', detail, [
        button('取消', close, 'outline'), next,
      ])
      $('modal').onclose = () => {
        if ($('modal').open) return
        $('modal').onclose = null
        if (!selecting) guard(() => call('cancelSelection'))
      }
      status('等待选择目标。')
      return
    }
    state = bound = result
    $('ghost').checked = false
    changed()
    const values = Object.values(state.fields)
    const free = values.filter((v) => v === '').length
    status(state.id ? '已识别 ' + values.length + ' 栏，空白 ' + free + ' 栏 · 请核对 ' + state.id : '已断开，继续编辑独立草稿。')
  } finally {
    selecting = false
    update()
  }
}
function chooseTarget() {
  const detail = [
    make('p', '仅使用模拟资料。更换目标保留当前草稿，清除上个窗口的撤销记录。不同患者请先点“新接诊”。', 'sub'),
  ]
  if (state.id) detail.unshift(make('p', '当前目标 · ' + state.name + ' · ' + state.title + ' · ' + state.id, 'meta'))
  const external = button('DSH Computer Use · 网页或客户端', () => selectTarget('apps'), 'primary')
  external.id = 'external'
  const simulator = button('打开内置模拟病历', () => selectTarget('simulator'), 'outline')
  simulator.id = 'simulator'
  detail.push(external, make('p', '识别输入框标签并用键鼠填写。需要本机 DSH 服务，工具日志可能记录模拟文本。', 'sub'), simulator,
    make('p', '离线练习，可预览。关闭模拟病历后助手继续运行。', 'sub'))
  const actions = [button('取消', close, 'outline')]
  if (state.id) actions.push(button('断开病历', () => selectTarget('detach')))
  modal('选择病历', detail, actions)
}
bind('target', chooseTarget)
bind('refresh', () => selectTarget('refresh'))
async function reset() {
  revision++
  draftVisit = ''
  encounterEpoch++
  nextId = 1
  extracting = false
  manual.clear()
  tentative.clear()
  acceptedSources.clear()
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
  confirmAction('开始新接诊？', '将清空本次录音、草稿与撤销记录。更换患者后请重新选择病历。', '新接诊', async () => {
    if (state.source === 'cua') await selectTarget('detach')
    await reset()
  }),
)
bind('demo', () =>
  replaceIfNeeded('载入示例', async () => {
    await reset()
    turns = (await call('extract', info.demo)).turns
    nextId = turns.length + 1
    renderTurns()
    await summarize()
    status(state.source === 'cua' && !Object.keys(chosen()).length
      ? '没有可勾选的空栏。请检查目标病历后点「重新识别」。'
      : '示例已生成 · 请核对勾选项')
  }),
)
function editing(on) {
  if (on) clearCorrections()
  $('proofread').hidden = on
  $('script').hidden = $('extract').hidden = !on
  $('turns').hidden = $('ai').hidden = $('addLine').hidden = on
  $('edit').textContent = on ? '取消编辑' : '编辑全文'
  $('statement').textContent = on
    ? '每行一句，可标医生、患者、家属、父亲、母亲或护士。'
    : '可逐段指定说话人。多人混在一段时，可回到草稿逐栏核对原话。'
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
    const roles = ['未区分', '医生', '患者', '家属', '护士']
    const select = selector(
      roles.map((r) => [r, r]),
      t.role,
    )
    select.setAttribute('aria-label', '第' + (idx + 1) + '句说话人')
    select.onchange = () => {
      t.role = select.value
      renderTurns()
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
      details.append(
        make('summary', '已纠错 · 查看修改前文字'),
        make('p', t.correction.before),
        button(
          '撤销纠错',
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
    '发送模拟文本至模型？',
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
      status('模型正在复核六栏草稿…')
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
  const epoch = encounterEpoch
  waiting++
  update()
  queue = queue.then(async () => {
    try {
      if (epoch !== encounterEpoch) return
      status('语音转写中 · ' + clock(start))
      const { text, speaker } = await call('recognize', { samples, engine, group })
      await observe()
      if (epoch !== encounterEpoch || locked) return
      if (!text) throw Error('未识别出文字。')
      turns.push({ text, role: '未区分', label: speaker, speaker, samples, start })
      renderTurns()
      try {
        await summarize()
      } catch (error) {
        extractionError = '已保留转写，草稿提取失败。' + error.message
      }
    } catch (e) {
      if (epoch !== encounterEpoch || locked) return
      failed++
      turns.push({ text: '', role: '未区分', samples, start })
      renderTurns()
      status('转写失败，可在原文中回听。' + e.message, true)
    } finally {
      waiting--
      update()
      if (!waiting)
        status(
          extractionError ||
            (failed
              ? '有 ' + failed + ' 段未转写，请在问诊原文中回听。'
              : !turns.length
                ? '未识别出文字，请检查音量或回到原文。'
                : active
                  ? '录音中 · 分段转写'
                  : '已转写 ' +
                    turns.length +
                    ' 段 · 草稿 ' +
                    $('count').textContent +
                    (tentative.size ? ' · 请核对原话' : '')),
          !!failed || !!extractionError,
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
  status(waiting ? '等待语音转写…' : '已停止录音，请核对内容。')
}
function readyToRecord() {
  const config = info.settings?.asr,
    profile = config?.profiles?.find((item) => item.id === config.activeProfileId),
    localProfile = config?.localProfiles?.find((item) => item.id === config.activeLocalProfileId)
  if (
    (engine === 'local' && localProfile) ||
    (engine === 'dsh' && ['standby', 'ready'].includes(info.localVoice)) ||
    (engine === 'api' && profile?.baseUrl && profile?.model)
  )
    return true
  modal(
    '请先完成 ASR 配置',
    [
      make(
        'p',
        engine === 'api'
          ? '当前厂商 ASR 配置不完整。请打开右上角设置，选择供应商并填写有效的 API 地址与模型名称。'
          : engine === 'dsh'
            ? '当前 DSH 本地语音尚未就绪。请从启用了本地 SenseVoice 的 DSH 会话启动，或在助手设置中改用本地模型/厂商 API。'
            : '当前没有可用的本地 ASR 模型档案。请打开右上角设置，选择或添加本地模型，或改用厂商 API。',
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
    asrText =
      asr?.mode === 'local'
        ? '本地模型 · ' + (local?.name || '未选择')
        : asr?.mode === 'dsh'
          ? 'DSH 本地语音'
          : asr?.mode === 'api'
            ? '厂商 API · ' + (api?.name || '未选择')
            : '尚未配置',
    llmText = info?.llm?.ready
      ? info.llm.name + ' · ' + info.llm.provider + ' / ' + info.llm.model
      : '尚未绑定可用模型，可在 LLM 设置中绑定 DSH 会话或配置 API',
    statusCard = make('div', undefined, 'help-status'),
    content = [
      helpSection(
        '一分钟开始',
        [
          helpSteps([
            '从 DSH 左侧栏点击“门诊听记”，或在标准会话输入 /clinic。再次点击会唤起已经打开的窗口。',
            '助手可独立工作。点击“选择病历”，打开内置模拟表，或通过 DSH 选择浏览器、客户端和具体窗口。切换患者前请先点“新接诊”。',
            '点击“载入示例”体验文字流程，也可以点击“开始录音”或“导入录音”。首次使用麦克风时允许系统权限。',
            '在“问诊原文”中核对转写、修改明显错误；草稿里的黄色候选可点“核对原话”确认属于患者后勾选。在“病历草稿”中查看六栏内容、核对提醒和每一栏的原话依据。',
            '内置模拟表可以勾选“病历上预览”，绿色文字只是临时预览，不会写入病历；外部窗口只在助手中核对，请确保模拟门诊号和输入栏清晰可见。',
            '确认后点击“确认填写”。助手逐栏写入并回读成功数量；按 Esc 可中止后续动作，已经写入的内容需要单独撤销。',
          ]),
          make(
            'p',
            '填写后如果医生没有改动这一批字段，可点击“撤销填写”整批恢复；只要有人工修改，整批撤销会被阻止。',
          ),
        ],
        true,
      ),
      helpSection('配置语音识别 ASR', [
        make('p', '点击标题栏的设置图标，进入“语音识别 ASR”。有三种来源：'),
        helpSteps([
          '本地模型：适合离线使用。可以添加 SenseVoice、Paraformer、Whisper、Transducer/Zipformer。填写模型目录和组件文件后，点击“测试当前配置”检查路径和格式。',
          'Qwen3-ASR：选择“Qwen3-ASR（本地 Python）”预设，填写完整模型目录和安装了 torch、qwen-asr 的专用 Python 解释器。CPU 建议 float32；支持 CUDA 的环境可选 GPU 精度。',
          'DSH 本地语音：复用 DSH 已准备的本地 SenseVoice。',
          '厂商 API：添加 OpenAI 兼容供应商，填写 API 地址、模型、语言和 API Key。启用后每个录音分段会发送到该服务。',
        ]),
        make(
          'p',
          'API Key 使用系统安全存储加密，页面只显示“已保存”和末四位提示。“测试当前配置”不会发送病历文本：本地模型检查文件或加载模型，厂商接口只发送 1 秒静音。',
        ),
      ]),
      helpSection('配置语言模型 LLM', [
        helpSteps([
          '默认预填 DeepSeek 官方接口和 deepseek-flash。填写 API Key 并保存。也可选择 DSH 当前模型并绑定。',
          '如果同时存在多个活动 DSH 会话，绑定按钮会停止并要求只保留目标会话，避免绑到错误会话。',
          '也可以切换到“OpenAI 兼容 API”，添加 DeepSeek、OpenAI、本地 Ollama/vLLM 或自定义供应商。',
          '“文字纠错”发送模拟转写和角色。“AI 提取”在全部未区分时只发模拟转写，有角色标注时另发角色和六栏草稿。每次均需确认。',
        ]),
        make('p', '核对原值、建议和证据后逐项采用或保留。采用只更新草稿，工作站仍需另行确认填写。'),
      ]),
      helpSection('填写边界与隐私', [
        make(
          'p',
          '助手只允许填写主诉、现病史、既往史、过敏史、体格检查、辅助检查结果六栏。诊断、处置、处方和签名始终由医生手动完成。',
        ),
        helpSteps([
          '患者身份不匹配、目标控件不唯一、已有原文或页面出现弹框时，填写会停止。',
          '眼别、数字、单位、否定和改口必须结合原话核对；不确定内容会留空或提示，而不是猜测。',
          '本项目仅供仿真演练。导入真实录音、病历或身份信息前，必须获得医院批准并完成隐私评审。',
          '标题栏图钉锁定窗口位置；再次点击解锁。右侧设置图标管理 ASR/LLM，问号打开本帮助。',
        ]),
      ]),
      helpSection('常见问题', [
        make('p', '点击启动按钮没有窗口：确认 DSH 插件已启用；仍无反应时重启 DSH。'),
        make(
          'p',
          '录音不可用：打开设置检查当前 ASR 来源，并点击“测试当前配置”。本地模型还要确认模型目录、组件文件名和运行设备。',
        ),
        make(
          'p',
          'Qwen3-ASR 加载失败：确认模型目录包含 config.json 和 model.safetensors，Python 环境能导入 torch 与 qwen_asr。',
        ),
        make('p', '模型复核按钮不可用：在 LLM 设置中绑定当前 DSH 会话，或保存一个完整的兼容 API 配置。'),
        make(
          'p',
          '转写正确但草稿不完整：当前本地规则仍可能漏掉口语表达。请先修改问诊原文，再重新生成草稿，必要时使用模型复核并逐项确认。',
        ),
      ]),
    ]
  statusCard.append(make('b', '当前配置'), make('p', 'ASR：' + asrText), make('p', 'LLM：' + llmText))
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
    { name: '自定义模型', baseUrl: '', model: '' },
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
    llm = make('button', '语言模型 LLM', 'settings-tab' + (settingsUi.tab === 'llm' ? ' active' : ''))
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
      make('span', (profile.model || '未填写模型') + (profile.hasKey ? ' · 密钥已保存' : '')),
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
    model = inputControl(profile.model, 'text', '供应商的模型名称'),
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
    settingsField('模型名称', model),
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
      make('b', profile.name || '未命名本地模型'),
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
  presets.append(make('span', '添加本地模型'))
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
    name = inputControl(profile.name, 'text', '例如：院内眼科专科模型'),
    modelDir = inputControl(profile.modelDir, 'text', '留空使用助手内置模型目录'),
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
        '模型目录',
        directoryRow,
        '可填绝对路径；内置模型目录可留空。组件文件可以是相对模型目录的文件名，也可直接填写绝对路径。',
      ),
    )
  commonFields.push(
    settingsField('模型类型', modelType),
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
      fileField('模型文件', 'modelFile', 'model.int8.onnx'),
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
      fileField('模型文件', 'modelFile', 'model.onnx'),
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
      settingsField('尾部填充', tail, '通常为 1000；-1 表示使用模型默认值。'),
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
        '模型目录',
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
        '需安装匹配的 PyTorch 与 qwen-asr；模型加载和推理都在该 Python 进程中完成。',
      ),
      settingsField('计算精度', dtype),
      settingsField('识别语言', language),
      settingsField('最大生成 Token', tokens),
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
    const remove = make('button', '删除此模型', 'link danger')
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
    make('h4', '语音识别引擎'),
    modeCard({
      value: 'local',
      title: '本地模型',
      desc: localActive
        ? localActive.name + ' · ' + localActive.modelType + ' · 音频不离开本机'
        : '尚未配置本地模型',
      active: draft.mode === 'local',
      onClick: () => {
        draft.mode = 'local'
        renderSettings()
      },
    }),
    modeCard({
      value: 'dsh',
      title: 'DSH 本地模型',
      desc: caps.dshAsrReady ? '使用 DSH 当前 SenseVoice' : '当前 DSH 会话尚未启用本地语音',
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
          ? '助手内置模型目录已准备。自定义模型请填写 sherpa-onnx 导出的 ONNX 文件，并可先点击“测试当前配置”检查路径和模型类型。'
          : '助手内置模型尚未准备；你可以先运行语音准备脚本，或在下方填写自己的本地模型目录。',
        'settings-note',
      ),
    )
  } else if (draft.mode === 'dsh') {
    panel.append(
      make(
        'p',
        caps.dshAsrReady
          ? '将使用当前 DSH 会话提供的本地 SenseVoice，不自动发送到云端。'
          : '请先在 DSH 语音输入中准备本地 SenseVoice，或切换为本地模型/厂商 API。',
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
    make('h4', '语言模型来源'),
    modeCard({
      value: 'dsh',
      title: 'DSH 当前模型',
      desc: dsh ? dsh.provider + ' / ' + dsh.model : '点击下方按钮绑定正在使用的 DSH 会话模型',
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
        dsh ? '重新绑定当前 DSH 会话模型' : '绑定当前 DSH 会话模型',
        bindSessionModel,
        'primary settings-bind',
      ),
      make(
        'p',
        dsh
          ? '使用 DSH 当前模型。文字纠错与草稿复核均需逐次确认。'
          : '按钮会读取当前唯一活动 DSH 会话的模型。若同时存在多个活动会话，请只保留目标会话后重试。',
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
      '文字纠错与六栏草稿复核共用当前模型。每次发送前均需确认，修改眼别、数字或否定词的建议需手工核对。',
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
        : result.llm.reason || '当前 DSH 会话模型不可用。',
      error: !result.llm.ready,
    }
    update()
  } catch (error) {
    settingsUi.notice = { text: error.message || '绑定当前 DSH 会话模型失败。', error: true }
  }
  renderSettings()
}
function renderSettings() {
  if (!settingsUi) return
  const detail = $('detail')
  detail.replaceChildren(
    settingsTabs(),
    settingsUi.tab === 'asr' ? asrSettingsPanel() : llmSettingsPanel(),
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
    })
  settingsUi.draft = result.settings
  info.settings = result.settings
  info.llm = result.llm
  info.model = result.llm.ready ? result.llm : null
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
  status(info.llm.ready ? '配置已保存，当前模型 ' + info.llm.model + '。' : '配置已保存。' + info.llm.reason)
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
  modal('助手设置', [make('div', '正在加载配置…', 'sub')], [])
  $('modal').classList.add('settings-modal')
  renderSettings()
}
bind('settings', () => openSettings())
function voiceNote() {
  const asr = info.settings?.asr || { mode: engine },
    profile = asr.profiles?.find((item) => item.id === asr.activeProfileId),
    asrLabel =
      asr.mode === 'local'
        ? '本地 ASR · ' +
          (asr.localProfiles?.find((item) => item.id === asr.activeLocalProfileId)?.name || '未选择模型')
        : asr.mode === 'dsh'
          ? 'DSH 本地 SenseVoice'
          : '厂商 ASR · ' + (profile?.name || '未选择')
  $('voiceNote').textContent =
    asrLabel +
    '。' +
    (info.llm?.ready
      ? 'LLM：' + info.llm.name + ' / ' + info.llm.model + '。'
      : info.llm?.reason || 'LLM 尚未就绪，可在助手设置中配置。')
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
  if (!state.id) return chooseTarget()
  if ($('fill').disabled) return
  const fields = chosen(),
    visit = bound.id, targetToken = bound.token,
    token = revision
  const body = [
    make('p', bound.name + ' · ' + visit + ' · ' + state.title, 'meta'),
  ]
  for (const [k, v] of Object.entries(fields)) body.push(make('b', info.labels[k]), make('p', v))
  if (state.source === 'cua') {
    const method = state.clickMode === 'system' ? '系统鼠标点击' : '窗口点击'
    body.push(make('p', 'DSH · ' + method + '。将激活所选应用并逐栏输入，仅在提示时点击指定病历栏，其余时间请勿操作键鼠，按 Esc 停止。仅限模拟资料，工具日志可能记录文本。', 'advice'))
  }
  if (draftVisit && draftVisit !== visit) body.unshift(make('p', '注意：此草稿曾关联 ' + draftVisit + '，当前为 ' + visit + '。请确认是同一份模拟记录，否则返回并开始新接诊。', 'advice'))
  if (draft?.warnings.length) body.push(make('p', draft.warnings.join('\n'), 'advice'))
  body.push(make('p', '只填写空栏，不提交或签名。填写过程中按 Esc 可停止。', 'sub'))
  modal('核对后填写 ' + Object.keys(fields).length + ' 项', body, [
    button('返回修改', close, 'outline'),
    button(
      '核对无误，填入',
      async () => {
        close()
        await observe()
        if (
          token !== revision || targetToken !== state.token ||
          locked ||
          state.blocked ||
          working() ||
          JSON.stringify(chosen()) !== JSON.stringify(fields)
        )
          throw Error('病历或草稿发生变化，请重新核对。')
        await execute({ visit, fields, token: targetToken })
      },
      'primary',
    ),
  ])
})
bind('undo', () =>
  confirmAction('撤销上次填写？', '仅撤销本次患者最近一次由助手写入、且之后未修改的字段。', '撤销填写', () =>
    execute({ visit: bound.id, token: bound.token, undo: true }),
  ),
)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && busy) {
    e.preventDefault()
    guard(() => call('stop'))
  }
})
window.clinic.progress(({ key, undo, stop, needsFocus }) => {
  if (stop) {
    if (busy) guard(() => call('stop'))
    return
  }
  if (needsFocus) return status('请在 10 秒内单击病历的「' + info.labels[key] + '」输入框，核对焦点后继续。Esc 停止。', true)
  status((undo ? '正在撤销' : '正在填写') + info.labels[key] + '…')
})
guard(async () => {
  info = await call('info')
  state = info.state
  bound = state
  $('host').textContent = info.dsh ? 'DSH 仿真' : '本地仿真'
  engine = info.settings?.asr?.mode || engine
  group = false
  $('ai').textContent = '用模型复核'
  renderFields()
  meter()
  voiceNote()
  renderTurns()
  await summarize()
  setInterval(() => {
    if (!busy && !selecting && state.source === 'dom') guard(observe)
  }, 480)
})
