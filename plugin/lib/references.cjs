'use strict'

// 本地逐段检索。仅输出连续原文和来源，不生成诊断、治疗或自动填表内容。
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { TextDecoder } = require('node:util')

const MiB = 1024 * 1024
const MAX_BYTES = 16 * MiB
const MAX_TEXT = 8 * MiB
const MAX_LIBRARY = 32 * MiB
const BUILTIN = 'demo-eye-v1'
const BOOK_FILE = /^clinicbook-([a-f0-9]{32})\.json$/
const cache = new Map()
const heading =
  /^(?:#{1,6}\s+(.+)|第[零〇一二三四五六七八九十百千两\d]+[章节篇部卷][ \t　、.．：:]*.{0,70})$/u

function resolvePDF() {
  const override = process.env.CLINICLAB_PDFTOTEXT
  const name = process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext'
  const dirs = (process.env.PATH || '')
    .split(path.delimiter)
    .concat('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin')
  const options = override
    ? [override]
    : dirs.filter((d) => path.isAbsolute(d)).map((d) => path.join(d, name))
  return options.find((file) => {
    if (!path.isAbsolute(file) || path.basename(file).toLowerCase() !== name) return false
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return fs.statSync(file).isFile()
    } catch {
      return false
    }
  })
}

// PDF 只读入内存，不写入临时目录，不把上传名称交给命令行。
function pdfText(file) {
  const exe = resolvePDF()
  if (!exe) throw Error('未找到 Poppler 的 pdftotext。请先配置该程序，或导入 UTF-8 文本。')
  return new Promise((resolve, reject) => {
    const proc = execFile(
      exe,
      ['-enc', 'UTF-8', '-eol', 'unix', '-', '-'],
      { windowsHide: true, timeout: 20000, maxBuffer: MAX_TEXT, encoding: 'utf8' },
      (err, stdout) => {
        if (err) return reject(Error('PDF 无法解析。请检查文件是否加密、损坏或提取文本超过 8 MiB。'))
        if (!/\p{L}/u.test(stdout)) return reject(Error('PDF 没有可检索的文字。扫描件请先离线 OCR 并核对。'))
        resolve(stdout)
      },
    )
    proc.stdin.on('error', () => {
      /* 解析器提前退出时，以上回调负责报告错误。 */
    })
    proc.stdin.end(file)
  })
}

function decode(file) {
  const bom = file.readUInt16BE(0)
  const formats = bom === 0xfffe ? ['utf-16le'] : bom === 0xfeff ? ['utf-16be'] : ['utf-8', 'gb18030']
  for (const name of formats) {
    try {
      return new TextDecoder(name, { fatal: true }).decode(file)
    } catch {
      /* 尝试下一个编码。 */
    }
  }
  throw Error('文本编码无法识别，请另存为 UTF-8。')
}

// PDF 只标文件物理页。纯文本只认换页符或显式页码，不根据段落猜书页。
function paginate(input, format) {
  const body = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  let pageType = 'text'
  let pages
  if (format === 'pdf' || body.includes('\f')) {
    pageType = format === 'pdf' ? 'pdf' : 'formfeed'
    pages = body
      .replace(/\f[ \n\t]*$/, '')
      .split('\f')
      .map((s, i) => ({ page: i + 1, text: s.trim() }))
  } else {
    const markers = []
    for (const marker of body.matchAll(/^[ \t]*<!--[ \t]*page[ \t]*:[ \t]*(\d{1,6})[ \t]*-->[ \t]*$/gim)) {
      markers.push(marker)
      if (markers.length > 4000) throw Error('每本最多导入 4000 页，请按卷拆分。')
    }
    if (!markers.length) pages = [{ page: null, text: body.trim() }]
    else {
      pageType = 'marked'
      pages = []
      if (body.slice(0, markers[0].index).trim())
        pages.push({ page: null, text: body.slice(0, markers[0].index).trim() })
      const seen = new Set()
      for (let i = 0; i < markers.length; i++) {
        const m = markers[i]
        const number = Number(m[1])
        if (number < 1 || seen.has(number)) throw Error('文本中的页码标记应为不重复的正整数。')
        seen.add(number)
        pages.push({ page: number, text: body.slice(m.index + m[0].length, markers[i + 1]?.index).trim() })
      }
    }
  }
  if (pages.length > 4000) throw Error('每本最多导入 4000 页，请按卷拆分。')
  if (!pages.some((p) => /\p{L}/u.test(p.text))) throw Error('没有找到可检索的文字。')
  return { pages, pageType }
}

function clean(value, max = 120) {
  return typeof value === 'string'
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, '')
        .trim()
        .slice(0, max)
    : ''
}

function meta(b) {
  return {
    id: b.id,
    title: b.title,
    edition: b.edition,
    source: b.source,
    format: b.format,
    builtin: b.id === BUILTIN,
    pages: b.pages.length,
    pageType: b.pageType,
    emptyPages: b.pages.filter((p) => !p.text).length,
  }
}

function files(dir) {
  if (!dir || !fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && BOOK_FILE.test(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .sort()
}

function load(filename, id) {
  const stat = fs.lstatSync(filename)
  if (!stat.isFile() || stat.size > MAX_TEXT + MiB) throw Error('资料文件格式异常。')
  const fingerprint = stat.ino + '-' + stat.mtimeMs + '-' + stat.size
  const saved = cache.get(filename)
  if (saved?.fingerprint === fingerprint) return saved.book
  const text = fs.readFileSync(filename, 'utf8')
  let b
  if (id === BUILTIN) {
    b = {
      id,
      title: '眼科问诊记录练习册（仿真）',
      edition: '自编演示版 1.0',
      source: path.basename(filename),
      format: 'md',
      ...paginate(text, 'md'),
    }
  } else {
    try {
      b = JSON.parse(text)
    } catch {
      throw Error('资料索引损坏，请重新导入。')
    }
    if (
      b?.id !== id ||
      !Array.isArray(b.pages) ||
      !b.pages.length ||
      !['title', 'edition', 'source'].every((k) => typeof b[k] === 'string') ||
      !b.pages.every((p) => typeof p?.text === 'string' && (p.page === null || Number.isInteger(p.page)))
    ) {
      throw Error('资料索引格式错误，请重新导入。')
    }
  }
  if (cache.size >= 64) cache.clear()
  cache.set(filename, { fingerprint, book: b })
  return b
}

function library(dir) {
  const demoPath = path.join(__dirname, '..', 'references', '问诊记录练习册.md')
  const out = [load(demoPath, BUILTIN)]
  for (const file of files(dir)) out.push(load(file, path.basename(file).match(BOOK_FILE)[1]))
  return out
}

function listBooks(dir) {
  return library(dir).map(meta)
}

function getPage(id, page, dir) {
  const book = library(dir).find((b) => b.id === id)
  if (!book) throw Error('未找到这本资料。')
  const row = book.pages.find((p) => p.page === page)
  if (!row) throw Error('未找到原文对应的页面。')
  return { ...meta(book), ...row }
}

async function importBook({ filename, base64, title, edition } = {}, dir) {
  if (!dir || typeof dir !== 'string') throw Error('请先配置本机资料目录。')
  const source = clean(path.basename(String(filename || '').replace(/\\/g, '/')), 240)
  const ext = path.extname(source)
  const format = ext.slice(1).toLowerCase()
  if (!['txt', 'md', 'pdf'].includes(format)) throw Error('仅支持 TXT、MD 和带文字层的 PDF。')
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_BYTES / 3) * 4 + 256)
    throw Error('每本资料不得超过 16 MiB。')
  const content = base64.replace(/^data:[^,]{0,160};base64,/i, '').trim()
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(content) || content.length % 4 === 1)
    throw Error('上传内容不完整，请重新选择文件。')
  const data = Buffer.from(content, 'base64')
  if (data.length < 2 || data.length > MAX_BYTES) throw Error('资料内容为空或超过 16 MiB。')
  const isPdf = data.subarray(0, 5).toString('ascii') === '%PDF-'
  if (isPdf !== (format === 'pdf')) throw Error('文件格式与扩展名不一致。')
  const id = createHash('sha256').update(data).digest('hex').slice(0, 32)
  const file = path.join(dir, 'clinicbook-' + id + '.json')
  if (fs.existsSync(file)) return { ...meta(load(file, id)), duplicate: true }

  const body = isPdf ? await pdfText(data) : decode(data)
  if (/[\x00-\x08\x0B\x0E-\x1F]/.test(body)) throw Error('文件含有非文本数据，请先转为纯文本。')
  if (Buffer.byteLength(body) > MAX_TEXT) throw Error('每本文本最多 8 MiB，请分卷导入。')
  const b = {
    id,
    source,
    title: clean(title) || clean(path.basename(source, ext)) || '未命名资料',
    edition: clean(edition, 80) || '版本未注明',
    format,
    ...paginate(body, format),
  }
  const output = JSON.stringify(b)
  const bytes = Buffer.byteLength(output)
  const existing = files(dir)
  if (fs.existsSync(file)) return { ...meta(load(file, id)), duplicate: true }
  if (
    bytes > MAX_TEXT + MiB ||
    existing.length >= 50 ||
    existing.reduce((n, f) => n + fs.statSync(f).size, bytes) > MAX_LIBRARY
  )
    throw Error('本地资料已达容量上限（50 本或索引 32 MiB），请先清理不用的资料。')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, '.import-' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(tmp, output, { flag: 'wx', mode: 0o600 })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
  return { ...meta(b), duplicate: false }
}

function removeBook(id, dir) {
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) || !dir) throw Error('只能移除已导入的本地资料。')
  const filename = path.join(dir, 'clinicbook-' + id + '.json')
  if (!fs.existsSync(filename)) return false
  if (!fs.lstatSync(filename).isFile()) throw Error('资料路径无效。')
  fs.unlinkSync(filename)
  cache.delete(filename)
  return true
}

function norm(input) {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(\p{Script=Han})\s+(?=\p{Script=Han})/gu, '$1')
    .replace(/\s+/gu, ' ')
}

// 只对检索词和索引做标准化。原文片段始终按原页面字符位置截取。
function terms(query) {
  const raw = norm(String(query || '').slice(0, 512)).trim()
  const words = new Map()
  function put(str, weight) {
    if (words.size < 72) words.set(str, Math.max(weight, words.get(str) || 0))
  }
  const stripped = raw.replace(
    /患者|病人|医生|参考书|查找|帮我|哪些|一下|什么|请问|是否|相关|记录为|我想|如何/g,
    ' ',
  )
  for (const match of stripped.matchAll(/\p{Script=Han}+|[a-z]{2,}/gu)) {
    const phrase = match[0]
    if (/^[a-z]/.test(phrase)) {
      put(phrase, 1.5)
      continue
    }
    const chars = [...phrase]
    if (chars.length === 1 && raw === phrase) put(phrase, 1)
    if (chars.length > 2 && chars.length <= 20) put(phrase, 2.4)
    for (let i = 1; i < chars.length; i++) put(chars[i - 1] + chars[i], 1)
  }
  if (raw.includes('看不清') || raw.includes('视物模糊')) put('视物不清', 0.7)
  if (raw.includes('视物不清')) {
    put('看不清', 0.7)
    put('视物模糊', 0.7)
  }
  const modifiers = new Set(['左眼', '右眼', '双眼', '检查', '症状', '病史', '记录', '眼部', '明显'])
  return [...words].map(([word, weight]) => ({
    word,
    weight,
    df: 0,
    english: /^[a-z]/.test(word),
    modifier: words.size > 1 && modifiers.has(word),
  }))
}

function sections(text) {
  const groups = []
  for (const m of text.matchAll(/^[ \t]{0,8}[#第].{0,114}$/gm)) {
    const title = m[0].trim()
    const found = heading.exec(title)
    if (found) groups.push({ at: m.index, section: found[1] || title })
  }
  if (groups[0]?.at !== 0) groups.unshift({ at: 0, section: '正文' })
  return groups
}

// 重叠切片使长段落边界上的检索词不会丢失。每次仅评分命中的片段。
function chunks(book) {
  if (book.chunks) return book.chunks
  const all = []
  for (const row of book.pages) {
    const groups = sections(row.text)
    for (let i = 0; i < groups.length; i++) {
      const { at, section } = groups[i]
      const end = groups[i + 1]?.at ?? row.text.length
      const headingNorm = norm(section)
      for (let start = at; start < end;) {
        let stop = Math.min(end, start + 230)
        if (stop < end) {
          const part = row.text.slice(start, stop)
          const boundary = Math.max(
            part.lastIndexOf('。'),
            part.lastIndexOf('\n'),
            part.lastIndexOf('！'),
            part.lastIndexOf('？'),
          )
          if (boundary > 135) stop = start + boundary + 1
          if (/[\uDC00-\uDFFF]/.test(row.text[stop])) stop--
        }
        const piece = row.text.slice(start, stop)
        const snippet = piece.trim()
        const offset = start + piece.length - piece.trimStart().length
        if (snippet) all.push({ row, section, headingNorm, offset, snippet, body: norm(snippet), at, end })
        if (stop >= end) break
        start = stop - 24
        if (/[\uDC00-\uDFFF]/.test(row.text[start])) start--
      }
    }
  }
  book.chunks = all
  return all
}

function count(body, t) {
  let n = 0,
    pos = 0
  while (n < 10 && (pos = body.indexOf(t.word, pos)) !== -1) {
    const boundary = pos + t.word.length
    if (!t.english || (!/[a-z]/.test(body[pos - 1] || '') && !/[a-z]/.test(body[boundary] || ''))) n++
    pos = boundary
  }
  return n
}

// 浮窗优先显示包含命中词的正文段落，保留完整上下文供核对。
function excerpt(c, hits) {
  let best = { snippet: c.snippet, offset: c.offset, score: 0 }
  for (const paragraph of c.snippet.matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g)) {
    const snippet = paragraph[0].replace(/^#{1,6}[ \t]+/, '').trim()
    if (!snippet) continue
    const body = norm(snippet)
    let score = 0
    for (const { t } of hits) if (count(body, t)) score += t.idf * t.weight
    if (body === c.headingNorm) score *= 0.4
    if (score > best.score)
      best = { score, snippet, offset: c.offset + paragraph.index + paragraph[0].indexOf(snippet) }
  }
  return best
}

function search(query, { dir, limit = 4 } = {}) {
  const tokens = terms(query)
  const k = Math.max(0, Math.min(12, Math.trunc(Number(limit))))
  if (!tokens.length || !k) return []
  const matches = []
  const hasSpecific = tokens.some((t) => !t.modifier)
  let N = 0,
    totalLength = 0
  for (const book of library(dir)) {
    for (const c of chunks(book)) {
      N++
      totalLength += c.body.length
      const hits = []
      for (const t of tokens) {
        const f = count(c.body, t)
        if (f > 0) {
          t.df++
          hits.push({ t, f })
        }
      }
      if (hits.length && (!hasSpecific || hits.some((hit) => !hit.t.modifier)))
        matches.push({ c, book, hits })
    }
  }
  if (!matches.length) return []
  const avgLength = totalLength / N
  for (const t of tokens) t.idf = Math.log(1 + (N - t.df + 0.5) / (t.df + 0.5))
  // BM25 + 章节标题加权，优先匹配全词和短语。
  for (const item of matches) {
    const penalty = 1.2 * (0.25 + (0.75 * item.c.body.length) / avgLength)
    let score = 0
    for (const { t, f } of item.hits) {
      score +=
        t.idf * t.weight * ((2.2 * f) / (f + penalty)) * (item.c.headingNorm.includes(t.word) ? 1.35 : 1)
    }
    item.score = score * (item.book.id === BUILTIN ? 0.45 : 1)
  }
  matches.sort((a, b) => b.score - a.score)
  const results = []
  const seen = new Set()
  for (const { c, book, score, hits } of matches) {
    if (results.length >= k || score < 0.08 * matches[0].score) break
    const key = [book.id, c.row.page, c.at, Math.floor((c.offset - c.at) / 3000)].join('/')
    if (seen.has(key)) continue
    seen.add(key)
    const begin = c.end - c.at > 6000 ? Math.max(c.at, c.offset - 1200) : c.at
    const end = c.end - c.at > 6000 ? Math.min(c.end, c.offset + c.snippet.length + 1200) : c.end
    const { snippet, offset } = excerpt(c, hits)
    results.push({
      ...meta(book),
      section: c.section,
      page: c.row.page,
      snippet,
      text: c.row.text.slice(begin, end).trim(),
      offset,
      score: Number(score.toFixed(5)),
    })
  }
  return results
}

module.exports = {
  search,
  importBook,
  listBooks,
  getPage,
  removeBook,
  MAX_BYTES,
  pdfAvailable: () => !!resolvePDF(),
}
