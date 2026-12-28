'use strict'
// A driver for an external clinic window that is read from screenshots. Each
// field is located by the model's click point; after typing we take a fresh
// screenshot and compare what is actually shown. Nothing is marked written
// until that readback agrees.
const { labels } = require('./controls.cjs')
const { sameText } = require('./vision.cjs')
const KEYS = Object.keys(labels)

function createVisualDriver({ target, remote, look, notify, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let busy = false, stop = false, history = []
  async function inspect() {
    const snap = await look(target)
    return {
      id: snap?.id || '',
      name: snap?.name || '',
      fields: snap?.fields && typeof snap.fields === 'object' ? snap.fields : {},
      points: snap?.points && typeof snap.points === 'object' ? snap.points : {},
      blocked: snap?.blocked === true,
      notice: snap?.notice || '',
      undo: history.length > 0,
    }
  }
  async function batch({ fields, undo = false } = {}) {
    if (busy) throw Error('正在执行上一笔填写。')
    busy = true
    stop = false
    const written = [], skipped = []
    const previous = history.at(-1)
    let state, error = '', entry = []
    try {
      state = await inspect()
      if (state.blocked) throw Error(state.notice || '窗口上有弹窗，请先关闭再填写。')
      let items
      if (undo) {
        if (!previous?.length) throw Error('没有可撤销的记录。')
        items = previous.slice().reverse().map(({ key, after }) => ({ key, before: after, after: '' }))
        for (const item of items) {
          if (!Object.hasOwn(state.fields, item.key))
            throw Error('画面中未找到「' + labels[item.key] + '」输入栏，请保持该栏可见。')
          if (!sameText(state.fields[item.key], item.before))
            throw Error('写入后内容已被修改，已保护人工编辑。')
          if (!state.points[item.key])
            throw Error('未能定位「' + labels[item.key] + '」输入框，请保持该栏可见。')
        }
      } else {
        if (!fields || typeof fields !== 'object' || Array.isArray(fields) ||
            Object.keys(fields).some((k) => !KEYS.includes(k)))
          throw Error('仅能写入已勾选的病史与检查栏。')
        items = []
        for (const key of KEYS) {
          if (!Object.hasOwn(fields, key)) continue
          const after = fields[key]
          if (typeof after !== 'string' || !after.trim() || after.length > 3000 ||
              /[\x00-\x09\x0b-\x1f]/.test(after))
            throw Error('请核对字段文本。')
          if (after.includes('\n')) throw Error(labels[key] + '含换行。请改为单行，以免触发表单快捷键。')
          if (!Object.hasOwn(state.fields, key))
            throw Error('画面中未找到「' + labels[key] + '」输入栏，请保持该栏可见。')
          if (state.fields[key] !== '') {
            skipped.push(key)
            continue
          }
          if (!state.points[key]) throw Error('未能定位「' + labels[key] + '」输入框，请保持该栏可见。')
          items.push({ key, before: '', after })
        }
        if (!items.length) throw Error('没有可填写的空栏。')
      }
      for (const item of items) {
        if (stop) throw Error('已按要求暂停。')
        if (undo ? !sameText(state.fields[item.key], item.before) : state.fields[item.key] !== item.before)
          throw Error('原文发生变化，已停止操作。')
        notify({ key: item.key, undo })
        await wait(220)
        if (stop) throw Error('已停止。')
        const before = state
        await remote({
          op: 'fill', target, point: state.points[item.key], field: labels[item.key], text: item.after,
          clear: undo === true, system: true,
        })
        if (stop) throw Error('已停止，请核对最后一栏。')
        await wait(200)
        state = await inspect()
        if (state.blocked) throw Error(state.notice || '窗口上有弹窗，已停止。请核对最后一栏。')
        // Any other field that changed during this single write means the text
        // landed in the wrong field (e.g. the click missed its target). Report
        // it instead of only checking the field we meant to fill.
        const strays = () => KEYS.filter((k) => k !== item.key && Object.hasOwn(before.fields, k) &&
          Object.hasOwn(state.fields, k) && !sameText(state.fields[k], before.fields[k]))
        if (!sameText(state.fields[item.key], item.after) || strays().length) {
          // One slow repaint is harmless; a real mismatch must still stop us.
          await wait(500)
          state = await inspect()
        }
        if (state.blocked) throw Error(state.notice || '窗口上有弹窗，已停止。请核对最后一栏。')
        const changed = strays()
        if (changed.length) {
          const names = changed.map((k) => '「' + labels[k] + '」').join('、')
          throw Error('回读发现' + names + '也被改动，文字可能填错了栏。已停止，请核对' + names +
            '与「' + labels[item.key] + '」并勿重复输入。')
        }
        if (!sameText(state.fields[item.key], item.after))
          throw Error('回读不一致，已停止。请核对「' + labels[item.key] + '」并勿重复输入。')
        written.push(item.key)
        if (undo) previous.pop()
        else entry.push({ key: item.key, after: item.after })
        if (undo && !previous.length) history.pop()
      }
    } catch (e) {
      error = stop ? '已停止，请核对最后一栏。' : String(e.message).replace(/^Error:\s*/, '').slice(0, 190)
    } finally {
      if (!undo && entry.length) history.push(entry)
      busy = false
    }
    if (state && !error) state.undo = history.length > 0
    return { written, skipped, error, undo: history.length > 0, snapshot: error ? null : state }
  }
  return {
    inspect, batch,
    cancel() { stop = true },
    clear() { if (!busy) history = [] },
  }
}
module.exports = { createVisualDriver }
