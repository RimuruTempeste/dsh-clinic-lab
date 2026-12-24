'use strict'
const marker = 'CLINIC_AUTOFILL:'
const decode = (text) => {
  const failed = String(text || '').match(/CLINIC_AUTOFILL_ERROR:([A-Za-z0-9+/=]+)/)
  if (failed) throw Error(Buffer.from(failed[1], 'base64').toString('utf8'))
  const found = String(text || '').match(/CLINIC_AUTOFILL:([A-Za-z0-9+/=]+)/)
  if (!found) throw Error('电脑操作服务没有返回可校验结果。')
  return JSON.parse(Buffer.from(found[1], 'base64').toString('utf8'))
}
const wrap = (fn, params) =>
  'await (async()=>{try{const value=await (' +
  fn.toString() +
  ')(cua,' +
  JSON.stringify(params) +
  ');inspect("CLINIC_AUTOFILL:"+Buffer.from(JSON.stringify(value)).toString("base64"))}catch(e){inspect("CLINIC_AUTOFILL_ERROR:"+Buffer.from(String(e.message||e)).toString("base64"))}})()'

async function listApps(cua) {
  return (await cua.listApps())
    .filter((app) => app && (app.displayName || app.name))
    .map((app) => ({
      id: String(app.identity || app.id || app.pid || app.displayName),
      identity: app.identity || null,
      pid: app.pid || null,
      displayName: String(app.displayName || app.name),
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
}

async function observe(cua, params) {
  const apps = await cua.listApps(),
    appInfo = apps.find((app) => String(app.identity || app.id || app.pid) === String(params.identity))
  if (!appInfo) throw Error('目标应用已经关闭或不可见。')
  const app = await cua.getApp(appInfo.identity || appInfo.id)
  let windows = (await app.getWindows()).filter((win) => win.isOnScreen && win.title)
  if (params.windowId) windows = windows.filter((win) => String(win.windowId) === String(params.windowId))
  if (windows.length !== 1) throw Error('目标应用没有唯一可识别的可见窗口，请先关闭多余窗口。')
  const windowInfo = windows[0],
    win = await app.getWindow(windowInfo.windowId),
    tree = await win.getAccessibilityTree({ maxElements: 2400, maxDepth: 45 }),
    capabilities = await cua.getCapabilities(),
    image = await win.getScreenshot(),
    fs = await import('node:fs')
  return {
    target: {
      identity: String(appInfo.identity || appInfo.id),
      displayName: String(appInfo.displayName || appInfo.name),
      windowId: String(windowInfo.windowId),
      title: String(windowInfo.title),
      systemInput: !!capabilities.systemInput,
    },
    tree,
    screenshot: {
      data: fs.readFileSync(image.path).toString('base64'),
      width: image.width,
      height: image.height,
    },
  }
}

function parseLines(tree) {
  return String(tree).split('\n').map((line, index) => {
    const id = line.match(/\[([^\]]+)\]/)?.[1] || '',
      type = line.match(/^\s*- \[[^\]]+\] ([A-Za-z]+)/)?.[1] || '',
      automationId = line.match(/automationId=("(?:[^"\\]|\\.)*")/)?.[1],
      name = [...line.matchAll(/ ("(?:[^"\\]|\\.)*")/g)].map((m) => {
        try {
          return JSON.parse(m[1])
        } catch {
          return ''
        }
      }),
      writable = /valueWritable=true/.test(line)
    return {
      index,
      id,
      type,
      line,
      automationId: automationId ? JSON.parse(automationId) : '',
      names: name.filter(Boolean),
      writable,
    }
  })
}
const normalize = (value) => String(value || '').replace(/[\s　:：]+/g, '')
const synonyms = {
  chief: ['主诉'],
  present: ['现病史'],
  past: ['既往史'],
  allergy: ['过敏史'],
  exam: ['体格检查', '专科检查'],
  tests: ['辅助检查结果', '辅助检查'],
}
function deterministicPlan(tree, fields) {
  const lines = parseLines(tree),
    rows = []
  for (const key of Object.keys(synonyms)) {
    if (!Object.hasOwn(fields || {}, key)) continue
    const candidates = lines
      .filter((item) => ['Edit', 'Document', 'AXTextArea', 'AXTextField'].includes(item.type))
      .filter((item) => item.names.some((name) => synonyms[key].some((alias) => normalize(name) === normalize(alias))))
    const unique = candidates.length === 1 ? candidates[0] : null
    if (!unique)
      rows.push({
        key,
        label: synonyms[key][0],
        value: fields[key],
        strategy: 'manual',
        reason: candidates.length > 1 ? '匹配到多个候选控件' : '未找到唯一控件',
      })
    else if (!unique.writable || unique.type === 'Document')
      rows.push({
        key,
        label: synonyms[key][0],
        value: fields[key],
        strategy: 'manual',
        targetLabel: unique.names[0],
        reason: '辅助功能树只提供文本模式，无法可靠设值并回读',
        selector: { automationId: unique.automationId, type: unique.type, name: unique.names[0] },
      })
    else
      rows.push({
        key,
        label: synonyms[key][0],
        value: fields[key],
        strategy: 'setValue',
        targetLabel: unique.names[0],
        selector: { automationId: unique.automationId, type: unique.type, name: unique.names[0] },
      })
  }
  return rows
}
function validateLlmPlan(raw, tree, fields) {
  let plan
  try {
    plan = typeof raw === 'string' ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) : raw
  } catch {
    throw Error('模型没有返回有效 JSON。')
  }
  if (!Array.isArray(plan?.rows)) throw Error('模型计划缺少 rows。')
  const lines = parseLines(tree),
    allowed = new Set(Object.keys(synonyms)),
    rows = []
  for (const item of plan.rows) {
    if (!allowed.has(item?.key) || !Object.hasOwn(fields, item.key)) continue
    const sel = item.selector || {},
      matches = lines.filter(
        (line) =>
          ['Edit', 'Document', 'AXTextArea', 'AXTextField'].includes(line.type) &&
          (sel.automationId
            ? line.automationId === String(sel.automationId)
            : line.type === sel.type && line.names.includes(sel.name)),
      )
    if (matches.length !== 1) {
      rows.push({
        key: item.key,
        label: synonyms[item.key][0],
        value: fields[item.key],
        strategy: 'manual',
        reason: '模型选择器不能唯一验证',
      })
      continue
    }
    const match = matches[0]
    rows.push({
      key: item.key,
      label: synonyms[item.key][0],
      value: fields[item.key],
      strategy: match.writable && match.type !== 'Document' && item.strategy === 'setValue' ? 'setValue' : 'manual',
      targetLabel: match.names[0],
      reason: item.reason || '',
      selector: { automationId: match.automationId, type: match.type, name: match.names[0] },
    })
  }
  return rows
}

function currentValue(line) {
  const m = line.match(/(?: = | value=)("(?:[^"\\]|\\.)*")/)
  return m ? JSON.parse(m[1]).replace(/\r\n/g, '\n') : ''
}
function findControl(tree, selector) {
  const lines = parseLines(tree).filter(
    (item) =>
      ['Edit', 'Document', 'AXTextArea', 'AXTextField'].includes(item.type) &&
      (selector.automationId
        ? item.automationId === String(selector.automationId)
        : item.type === selector.type && item.names.includes(selector.name)),
  )
  if (lines.length !== 1) throw Error('控件无法唯一核对：' + (selector.name || selector.automationId))
  return lines[0]
}
async function apply(cua, params) {
  const { target, rows, fields } = params,
    apps = await cua.listApps(),
    appInfo = apps.find((app) => String(app.identity || app.id || app.pid) === String(target.identity))
  if (!appInfo) throw Error('目标应用已经关闭。')
  const app = await cua.getApp(appInfo.identity || appInfo.id),
    windows = (await app.getWindows()).filter(
      (win) => win.isOnScreen && String(win.windowId) === String(target.windowId) && win.title === target.title,
    )
  if (windows.length !== 1) throw Error('目标窗口标题或标识已经变化。')
  const win = await app.getWindow(windows[0].windowId),
    applied = [],
    manual = []
  for (const row of rows || []) {
    if (!Object.hasOwn(fields, row.key)) continue
    if (row.strategy === 'visualType') {
      if (!target.systemInput) throw Error('DSH 系统键盘输入未启用，请先在 DSH 电脑操作设置中开启系统输入后再执行。')
      const coordinate = row.coordinate
      if (
        !coordinate ||
        !Number.isFinite(coordinate.x) ||
        !Number.isFinite(coordinate.y) ||
        coordinate.x < 0 ||
        coordinate.x > 999 ||
        coordinate.y < 0 ||
        coordinate.y > 999
      )
        throw Error('视觉字段坐标无效：' + row.label)
      const before = await win.getScreenshot()
      await win.click([Math.round(coordinate.x), Math.round(coordinate.y)], {
        relative: true,
        useSystemInput: true,
      })
      await win.pressKey('a', ['Control'], { useSystemInput: true })
      await win.paste(row.value)
      await new Promise((resolve) => setTimeout(resolve, 260))
      const after = await win.getScreenshot()
      applied.push({
        key: row.key,
        label: row.label,
        targetLabel: row.targetLabel || '视觉校准位置',
        verification: 'visual-change',
        before: fs.readFileSync(before.path).toString('base64'),
        after: fs.readFileSync(after.path).toString('base64'),
        coordinate,
        screenshot: { width: after.width, height: after.height },
      })
      continue
    }
    if (row.strategy !== 'setValue') {
      manual.push({ key: row.key, label: row.label, reason: row.reason || '需要人工填写' })
      continue
    }
    if (row.value !== fields[row.key]) throw Error('填写计划内容与原报告不一致。')
    let tree = await win.getAccessibilityTree({ maxElements: 2400, maxDepth: 45 }),
      control = findControl(tree, row.selector)
    if (!control.writable) throw Error('控件不支持可靠设值：' + row.label)
    if (currentValue(control.line) !== '') throw Error('控件已有内容，已保护原文：' + row.label)
    await win.setValue(control.id, row.value)
    tree = await win.getAccessibilityTree({ maxElements: 2400, maxDepth: 45 })
    control = findControl(tree, row.selector)
    if (currentValue(control.line) !== row.value) throw Error('回读不一致，已停止：' + row.label)
    applied.push({ key: row.key, label: row.label, targetLabel: row.targetLabel })
  }
  return { applied, manual }
}
module.exports = {
  marker,
  listAppsCode: wrap(listApps, {}),
  observeCode: (params) => wrap(observe, params),
  applyCode: (params) => wrap(apply, params),
  decode,
  deterministicPlan,
  validateLlmPlan,
  parseLines,
}
