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
// Executed entirely in one renderer task. A change of patient cannot interleave
// with a local edit. All writes use the browser's editable UI, never the simulator store.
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
function createDriver(web, remote, notify) {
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
        notify({ key, undo })
        await new Promise((done) => setTimeout(done, 220))
        if (stop) throw Error('已停止。')
        let ok = await run({ mode: 'edit', visit, ...item, activate: written.length === 0 })
        if (external && !stop && typeof ok?.needsFocus === 'string' && ok.needsFocus) {
          notify({ key, undo, needsFocus: true })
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
    clear() {
      if (!busy) history = []
    },
    async preview({ visit, fields }) {
      if (!external && !busy) await run({ mode: 'preview', visit, fields })
    },
  }
}
module.exports = { labels, createDriver }
