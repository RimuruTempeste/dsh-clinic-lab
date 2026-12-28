'use strict'

// Owner F：文案审计（契约 §5 禁用词 + 主界面额外禁用入口词）。
// 扫描范围严格限定契约指定的 6 个前端文件；只扫“医生可见文案”：
//   HTML：注释外的文本节点与 title/placeholder/aria-label/alt/value 等可见属性
//   JS  ：引号/模板字符串（注释、代码标识符、IPC 键名不扫；纯 ASCII 代码串仅在 UI 写入位置扫）
//   CSS ：content 声明值（注释不扫）
// 二级页 #secondary 与抽屉 #moreDrawer 内的合理医生口吻词（如“纠正错字”）不参与“主界面额外词”检查；
// 但 §5 全局禁用词在所有可见文案中仍然禁止。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

const FILES = [
  'plugin/panel/index.html',
  'plugin/panel/app.js',
  'plugin/panel/style.css',
  'simulator/index.html',
  'simulator/app.js',
  'simulator/style.css',
]

// 契约 §5：面向医生所有可见文案的禁用词（大小写不敏感；英文按词边界，避免误伤标识符）。
const GLOBAL_BANNED = [
  'Agent', 'AI', '助手', '结构化', '抽取', '字段', '校验', '回填', '快照', '偏移',
  '链路', '降级', '引擎', '契约', '会话', '归档', '审核', '病例库', '模型', '置信度',
  'prompt', 'token',
]

// 契约 §5 末段：仅主界面（主区可见部分 + app.js 主状态文案）额外禁止。
const MAIN_BANNED = [
  '选择窗口', '开始录音', '载入示例', '病历上预览', 'AI 提取', '重新识别',
  '文字纠错', '用模型复核', '生成草稿', '确认填写', '撤销填写', '说话人', '识别', '纠错', '模型',
]

const CJK = /[一-鿿]/
const compact = (s) => String(s).replace(/\s+/g, '')

function termMatcher(term) {
  if (/^[A-Za-z]+$/.test(term)) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp('(?<![A-Za-z0-9_])' + esc + '(?![A-Za-z0-9_])', 'i')
  }
  const c = compact(term)
  return (text) => compact(text).includes(c)
}

function findBanned(text, terms) {
  const hits = []
  for (const term of terms) {
    const re = termMatcher(term)
    const ok = re instanceof RegExp ? re.test(text) : re(text)
    if (ok) hits.push(term)
  }
  return hits
}

function lineOf(src, index) {
  let line = 1
  for (let i = 0; i < index && i < src.length; i++) if (src[i] === '\n') line++
  return line
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ')
}

/* ---------- HTML 解析：注释剔除 + hidden/抽屉/二级页可见性跟踪 ---------- */

const VOID_TAGS = new Set(['meta', 'link', 'input', 'img', 'br', 'hr', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr'])
const EXCLUDE_MAIN_IDS = new Set(['moreDrawer', 'secondary', 'modal', 'mini'])
const UI_ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'aria-valuetext', 'value'])

function parseHtml(src) {
  const noComments = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<!DOCTYPE[^>]*>/gi, '')
  const nodes = [] // {line, text, mainVisible}
  const stack = []
  const tagRe = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g
  let m
  const currentVisible = () => {
    for (const frame of stack) if (frame.hidden || frame.excluded) return false
    return true
  }
  const currentExcluded = () => {
    for (const frame of stack) if (frame.excluded) return true
    return false
  }
  while ((m = tagRe.exec(noComments))) {
    if (m[5] !== undefined) {
      const text = decodeEntities(m[5]).trim()
      if (text && !/^\s*$/.test(text)) {
        nodes.push({ line: lineOf(noComments, m.index), text, mainVisible: currentVisible() && !currentExcluded() })
      }
      continue
    }
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    const attrText = m[3] || ''
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }
    const attrs = {}
    const attrRe = /([\w-:]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+)))?/g
    let am
    while ((am = attrRe.exec(attrText))) {
      attrs[am[1].toLowerCase()] = decodeEntities(am[3] ?? am[4] ?? am[5] ?? '')
    }
    const ownHidden = attrs.hidden !== undefined
    const ownExcluded =
      EXCLUDE_MAIN_IDS.has(attrs.id) || tag === 'dialog' || tag === 'script' || tag === 'style' || tag === 'template'
    const parentHidden = stack.some((f) => f.hidden)
    const parentExcluded = stack.some((f) => f.excluded)
    const frame = { tag, hidden: ownHidden || parentHidden, excluded: ownExcluded || parentExcluded }
    // 可见属性（仅在元素本身对主区可见时计入 main；全局扫描始终计入，除非在 script/style 内）
    if (!frame.excluded || tag !== 'script') {
      for (const attr of UI_ATTRS) {
        const val = attrs[attr]
        if (val && val.trim()) {
          nodes.push({
            line: lineOf(noComments, m.index),
            text: val.trim(),
            mainVisible: !frame.hidden && !frame.excluded && !parentHidden && !parentExcluded,
          })
        }
      }
    }
    if (!VOID_TAGS.has(tag) && m[4] !== '/') stack.push(frame)
  }
  return nodes
}

/* ---------- JS 字符串字面量提取（跳过注释、正则与模板表达式） ---------- */

const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'do', 'else', 'void', 'delete',
  'instanceof', 'new', 'throw', 'yield', 'await', 'if', 'while', 'for', 'switch',
])

// 判断 `/` 是正则开头还是除号：看上一个有效 token。
function regexAllowedBefore(src, i) {
  let k = i - 1
  while (k >= 0 && /\s/.test(src[k])) k--
  if (k < 0) return true
  const ch = src[k]
  if (/[)\]]/.test(ch)) return false
  if (/[A-Za-z0-9_$]/.test(ch)) {
    let e = k
    while (e >= 0 && /[A-Za-z0-9_$]/.test(src[e])) e--
    const word = src.slice(e + 1, k + 1)
    return REGEX_KEYWORDS.has(word)
  }
  return true // 运算符、逗号、括号、冒号等之后允许正则
}

function extractJsStrings(src) {
  const out = []
  let i = 0
  let line = 1
  while (i < src.length) {
    const c = src[i]
    if (c === '\n') { line++; i++; continue }
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++
        i++
      }
      i += 2
      continue
    }
    if (c === '/' && regexAllowedBefore(src, i)) {
      // 跳过正则字面量（处理转义与字符类内的 /），避免其中引号让字符串提取失步。
      i++
      let inClass = false
      while (i < src.length) {
        const rc = src[i]
        if (rc === '\\') { i += 2; continue }
        if (rc === '\n') line++
        if (rc === '[') inClass = true
        else if (rc === ']') inClass = false
        else if (rc === '/' && !inClass) { i++; break }
        i++
      }
      // 跳过 flags
      while (i < src.length && /[a-z]/i.test(src[i])) i++
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      const startLine = line
      const start = i
      let j = i + 1
      let buf = ''
      while (j < src.length) {
        const ch = src[j]
        if (ch === '\\') { buf += src.slice(j, j + 2); j += 2; continue }
        if (quote === '`' && ch === '$' && src[j + 1] === '{') {
          let depth = 1
          j += 2
          while (j < src.length && depth > 0) {
            if (src[j] === '{') depth++
            else if (src[j] === '}') depth--
            else if (src[j] === '\n') line++
            j++
          }
          continue
        }
        if (ch === quote) break
        if (ch === '\n') line++
        buf += ch
        j++
      }
      out.push({ line: startLine, content: buf, start, end: j + 1 })
      i = j + 1
      continue
    }
    i++
  }
  return out
}

// 主界面“初始可见”锚点（契约 §3.1 主区/顶栏/字幕带/行内提示/底栏/toast）。
// 抽屉 #moreDrawer、二级页 #secondary、弹窗 #modal、小窗 #mini 以及 hidden 兼容节点
// （#status/#review/#pending/#fill/#target/#demo/#upload/#new 等）不在此列：
// 它们的文案属于“更多…”或二级页，主界面额外词在那里按白名单放行。
const MAIN_IDS = new Set([
  'shell', 'patientPill', 'pid', 'stateDot', 'stateText', 'newPatient', 'help', 'settings', 'pin', 'fold', 'quit',
  'captionBar', 'captionText', 'captionSummary', 'time', 'wave', 'pause', 'quickToggle', 'quickInputWrap',
  'quickInput', 'quickExtract', 'voiceNotice', 'voiceSetup', 'stateBanner', 'stateBannerText', 'stateBannerAction',
  'mismatch', 'request', 'fields', 'undo', 'record', 'more', 'toast', 'toastText', 'toastAction',
  'mini', 'miniText', 'miniTime', 'host', 'previewLabel', 'ghost', 'refresh',
])

// 仅“展示型”属性；.value 可能承载内部枚举/IPC 值（如 'ai'），不按可见文案扫。
const DISPLAY_PROPS = 'textContent|innerText|innerHTML|title|placeholder|ariaLabel|alt'

// 字符串/注释/正则感知的括号匹配，避免中文文案里的 ASCII 括号让区间失步。
function findCallEnd(src, openParenIndex) {
  let depth = 0
  let i = openParenIndex
  const stack = ['code']
  let braceDepth = []
  while (i < src.length) {
    const st = stack[stack.length - 1]
    const c = src[i]
    const n = src[i + 1]
    if (st === 'line') { if (c === '\n') stack.pop(); i++; continue }
    if (st === 'block') { if (c === '*' && n === '/') { stack.pop(); i += 2; continue } i++; continue }
    if (st === 'sq') { if (c === '\\') { i += 2; continue } if (c === "'") stack.pop(); i++; continue }
    if (st === 'dq') { if (c === '\\') { i += 2; continue } if (c === '"') stack.pop(); i++; continue }
    if (st === 'tpl') {
      if (c === '\\') { i += 2; continue }
      if (c === '`') { stack.pop(); i++; continue }
      if (c === '$' && n === '{') { stack.push('expr'); braceDepth.push(1); i += 2; continue }
      i++; continue
    }
    // code / expr
    if (c === '/' && n === '/') { stack.push('line'); i += 2; continue }
    if (c === '/' && n === '*') { stack.push('block'); i += 2; continue }
    if (c === "'") { stack.push('sq'); i++; continue }
    if (c === '"') { stack.push('dq'); i++; continue }
    if (c === '`') { stack.push('tpl'); i++; continue }
    if (c === '/' && regexAllowedBefore(src, i)) {
      i++
      let inClass = false
      while (i < src.length) {
        const rc = src[i]
        if (rc === '\\') { i += 2; continue }
        if (rc === '[') inClass = true
        else if (rc === ']') inClass = false
        else if (rc === '/' && !inClass) { i++; break }
        i++
      }
      while (i < src.length && /[a-z]/i.test(src[i])) i++
      continue
    }
    if (st === 'expr' && c === '{') braceDepth[braceDepth.length - 1]++
    if (st === 'expr' && c === '}') {
      braceDepth[braceDepth.length - 1]--
      if (braceDepth[braceDepth.length - 1] === 0) { stack.pop(); braceDepth.pop(); i++; continue }
    }
    if (c === '(') depth++
    else if (c === ')') {
      depth--
      if (depth === 0) return i + 1
    }
    i++
  }
  return src.length
}

// 取调用第一个顶层参数的区间（用于识别经 cleanMainText 清洗的 message 实参）。
function firstArgumentRange(src, callStart) {
  const open = src.indexOf('(', callStart)
  const end = findCallEnd(src, open)
  let depth = 0
  let i = open + 1
  const stack = ['code']
  while (i < end) {
    const st = stack[stack.length - 1]
    const c = src[i]
    const n = src[i + 1]
    if (st === 'line') { if (c === '\n') stack.pop(); i++; continue }
    if (st === 'block') { if (c === '*' && n === '/') { stack.pop(); i += 2; continue } i++; continue }
    if (st === 'sq') { if (c === '\\') { i += 2; continue } if (c === "'") stack.pop(); i++; continue }
    if (st === 'dq') { if (c === '\\') { i += 2; continue } if (c === '"') stack.pop(); i++; continue }
    if (st === 'tpl') {
      if (c === '\\') { i += 2; continue }
      if (c === '`') { stack.pop(); i++; continue }
      i++; continue
    }
    if (c === '/' && n === '/') { stack.push('line'); i += 2; continue }
    if (c === '/' && n === '*') { stack.push('block'); i += 2; continue }
    if (c === "'") { stack.push('sq'); i++; continue }
    if (c === '"') { stack.push('dq'); i++; continue }
    if (c === '`') { stack.push('tpl'); i++; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0 && c === ')') return { from: open + 1, to: i }
      depth--
    } else if (c === ',' && depth === 0) {
      return { from: open + 1, to: i }
    }
    i++
  }
  return { from: open + 1, to: end - 1 }
}

// 全局扫描豁免区间：hidden #status 的整段调用；showBanner/showToast 首个 message 实参（运行时清洗）。
function globalExemptRanges(src) {
  const ranges = []
  const markCalls = (fn, whole) => {
    const re = new RegExp('\\b' + fn + '\\s*\\(', 'g')
    let m
    while ((m = re.exec(src))) {
      const open = src.indexOf('(', m.index)
      const end = findCallEnd(src, open)
      if (whole) ranges.push({ from: m.index, to: end })
      else ranges.push(firstArgumentRange(src, m.index))
    }
  }
  markCalls('status', true)
  markCalls('showBanner', false)
  markCalls('showToast', false)
  return ranges
}

function mainSinkStrings(src, strings) {
  const main = new Set()
  const markRange = (from, to) => {
    for (const s of strings) if (s.start >= from && s.end <= to) main.add(s)
  }
  // 1) $('id').displayProp = <表达式>; 只标记赋值号右侧字符串。
  // 注意：app.js 为无分号 ASI 风格，RHS 只取同一行（避免 [^;]+ 跨行吞噬整个文件）。
  const assignRe = new RegExp(
    "\\$\\(\\s*['\"]([\\w-]+)['\"]\\s*\\)\\s*\\.\\s*(?:" + DISPLAY_PROPS + ")\\s*=\\s*([^\\n;]+)",
    'g',
  )
  let m
  while ((m = assignRe.exec(src))) {
    if (!MAIN_IDS.has(m[1])) continue
    const eq = m[0].indexOf('=')
    const rhsStart = m.index + (eq >= 0 ? eq + 1 : m[0].length)
    for (const s of strings) if (s.start >= rhsStart && s.end <= m.index + m[0].length) main.add(s)
  }
  const assignRe2 = new RegExp(
    "getElementById\\(\\s*['\"]([\\w-]+)['\"]\\s*\\)\\s*\\.\\s*(?:" + DISPLAY_PROPS + ")\\s*=\\s*([^\\n;]+)",
    'g',
  )
  while ((m = assignRe2.exec(src))) {
    if (!MAIN_IDS.has(m[1])) continue
    const eq = m[0].indexOf('=')
    const rhsStart = m.index + (eq >= 0 ? eq + 1 : m[0].length)
    for (const s of strings) if (s.start >= rhsStart && s.end <= m.index + m[0].length) main.add(s)
  }
  // 2) setText('mainId', ...)：B 的统一文本写入助手，标记第二个参数起的全部字符串。
  const setTextRe = /\bsetText\(\s*['"]([\w-]+)['"]\s*,/g
  while ((m = setTextRe.exec(src))) {
    if (!MAIN_IDS.has(m[1])) continue
    const open = src.indexOf('(', m.index)
    markRange(m.index, findCallEnd(src, open))
  }
  // 3) 七态状态点文案 STATE_META（主界面状态文案）。
  // 注：showBanner/showToast/status 的文案经 cleanMainText 运行时清洗，
  // 不做静态主界面词扫描；由本文件末尾的 cleanMainText 行为测试守护清洗覆盖。
  const metaStart = src.indexOf('const STATE_META')
  if (metaStart >= 0) {
    const brace = src.indexOf('{', metaStart)
    let depth = 0
    let end = brace
    for (let j = brace; j < src.length; j++) {
      if (src[j] === '{') depth++
      else if (src[j] === '}') {
        depth--
        if (depth === 0) { end = j + 1; break }
      }
    }
    markRange(metaStart, end)
  }
  return main
}

function scanHtml(rel, src, violations, scope) {
  const nodes = parseHtml(src)
  for (const node of nodes) {
    const hits = findBanned(node.text, GLOBAL_BANNED)
    if (hits.length) violations.push({ file: rel, line: node.line, scope: scope + '·全局', terms: hits, text: node.text.slice(0, 80) })
    if (scope === 'panel' && node.mainVisible) {
      const mainHits = findBanned(node.text, MAIN_BANNED)
      if (mainHits.length)
        violations.push({ file: rel, line: node.line, scope: '主界面额外词', terms: mainHits, text: node.text.slice(0, 80) })
    }
  }
}

function scanJs(rel, src, violations, isPanel) {
  const strings = extractJsStrings(src)
  const mainSet = isPanel ? mainSinkStrings(src, strings) : new Set()
  const exemptRanges = globalExemptRanges(src)
  const isExempt = (s) => exemptRanges.some((r) => s.start >= r.from && s.end <= r.to)
  for (const s of strings) {
    const hasCjk = CJK.test(s.content)
    // 含中文的字符串一定是文案；纯 ASCII 串只在主界面 UI 写入位置检查英文禁用词，避免误伤 'token' 等 IPC 键。
    if (hasCjk && !isExempt(s)) {
      const hits = findBanned(s.content, GLOBAL_BANNED)
      if (hits.length) violations.push({ file: rel, line: s.line, scope: 'JS字符串·全局', terms: hits, text: s.content.slice(0, 80) })
    } else if (!hasCjk && mainSet.has(s)) {
      const hits = findBanned(s.content, GLOBAL_BANNED.filter((t) => /^[A-Za-z]+$/.test(t)))
      if (hits.length) violations.push({ file: rel, line: s.line, scope: 'JS主界面·英文', terms: hits, text: s.content.slice(0, 80) })
    }
    if (isPanel && mainSet.has(s)) {
      const mainHits = findBanned(s.content, MAIN_BANNED)
      if (mainHits.length)
        violations.push({ file: rel, line: s.line, scope: 'JS主界面状态文案', terms: mainHits, text: s.content.slice(0, 80) })
    }
  }
}

function scanCss(rel, src, violations) {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '')
  const re = /content\s*:\s*("([^"]*)"|'([^']*)')/g
  let m
  while ((m = re.exec(noComments))) {
    const text = m[2] ?? m[3] ?? ''
    if (!text.trim()) continue
    const hits = findBanned(text, GLOBAL_BANNED)
    if (hits.length)
      violations.push({ file: rel, line: lineOf(noComments, m.index), scope: 'CSS content', terms: hits, text: text.slice(0, 80) })
  }
}

test('§5 全局禁用词：6 个前端文件的医生可见文案（注释/标识符/IPC 键名除外）', () => {
  const violations = []
  for (const rel of FILES) {
    const src = read(rel)
    if (rel.endsWith('.html')) scanHtml(rel, src, violations, rel.startsWith('plugin/panel') ? 'panel' : 'sim')
    else if (rel.endsWith('.js')) scanJs(rel, src, violations, rel === 'plugin/panel/app.js')
    else scanCss(rel, src, violations)
  }
  const report = violations
    .map((v) => `  - ${v.file}:${v.line} [${v.scope}] 命中 ${v.terms.join('/')}：${JSON.stringify(v.text)}`)
    .join('\n')
  assert.equal(
    violations.length,
    0,
    '发现 ' + violations.length + ' 处禁用词（契约 §5，需由对应 Owner 修改，F 不代改）：\n' + report,
  )
})

test('主界面额外禁用入口词：panel/index.html 主区可见部分 + app.js 主状态/主锚点文案', () => {
  const htmlViolations = []
  scanHtml('plugin/panel/index.html', read('plugin/panel/index.html'), htmlViolations, 'panel')
  const mainHtml = htmlViolations.filter((v) => v.scope === '主界面额外词')

  const jsViolations = []
  scanJs('plugin/panel/app.js', read('plugin/panel/app.js'), jsViolations, true)
  const mainJs = jsViolations.filter((v) => v.scope === 'JS主界面状态文案')

  const all = [...mainHtml, ...mainJs]
  const report = all
    .map((v) => `  - ${v.file}:${v.line} [${v.scope}] 命中 ${v.terms.join('/')}：${JSON.stringify(v.text)}`)
    .join('\n')
  assert.equal(
    all.length,
    0,
    '主界面仍出现旧入口/开发口吻词（契约 §5 末段；这些入口只能进「更多…」抽屉或二级页）：\n' + report,
  )
})

// 抽取 function name(...) { ... }（朴素花括号配对；目标函数体不含字符串内花括号）。
function extractBalancedFunction(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(')
  const m = re.exec(src)
  if (!m) return ''
  const brace = src.indexOf('{', m.index)
  let depth = 0
  for (let j = brace; j < src.length; j++) {
    if (src[j] === '{') depth++
    else if (src[j] === '}') {
      depth--
      if (depth === 0) return src.slice(m.index, j + 1)
    }
  }
  return ''
}

test('运行时清洗 cleanMainText 覆盖 §5 全局词与高频主界面词，且接在 banner/toast/status 出口（B）', () => {
  const app = read('plugin/panel/app.js')
  const constMatch = app.match(/const MAIN_WORD_REPLACE\s*=\s*\[[\s\S]*?\n\]/)
  assert.ok(constMatch, '未找到 MAIN_WORD_REPLACE 清洗表（Owner B 待落地）')
  const fnSrc = extractBalancedFunction(app, 'cleanMainText')
  assert.ok(fnSrc, '未找到 cleanMainText()')
  const factory = new Function(constMatch[0] + '\n' + fnSrc + '\n;return cleanMainText')
  const clean = factory()

  const sample =
    'Agent AI 助手 结构化 抽取 字段 校验 回填 快照 偏移 链路 降级 引擎 契约 会话 归档 审核 病例库 ' +
    '模型 置信度 prompt token 说话人 识别 纠错'
  const out = clean(sample)
  for (const term of GLOBAL_BANNED) {
    const hits = findBanned(out, [term])
    assert.equal(hits.length, 0, `cleanMainText 输出仍含禁用词「${term}」：${out}`)
  }
  for (const term of ['说话人', '识别', '纠错']) {
    assert.equal(findBanned(out, [term]).length, 0, `cleanMainText 输出仍含主界面词「${term}」：${out}`)
  }
  // 三个主出口必须实际调用清洗，静态豁免才成立。
  for (const fn of ['showBanner', 'showToast', 'status']) {
    const body = extractBalancedFunction(app, fn)
    assert.ok(body, `未找到 ${fn}()`)
    assert.match(body, /cleanMainText\s*\(/, `${fn} 未经过 cleanMainText 清洗，静态扫描豁免不成立`)
  }
})
