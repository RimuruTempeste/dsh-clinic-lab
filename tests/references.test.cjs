'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const {
  listBooks,
  search,
  importBook,
  getPage,
  removeBook,
  pdfAvailable,
} = require('../plugin/lib/references.cjs')

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cliniclab-books-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const upload = (filename, body, meta) => ({ filename, base64: Buffer.from(body).toString('base64'), ...meta })

test('自编练习册按问题命中相应原文、章节与标记页，未命中不补写', () => {
  const books = listBooks()
  assert.equal(books.length, 1)
  assert.ok(books[0].builtin && books[0].title.includes('仿真'))
  for (const [q, page] of [
    ['双眼视物不清3个半月', 1],
    ['过敏史', 2],
    ['眼压', 3],
    ['nct', 3],
    ['葡萄膜炎', 4],
  ]) {
    const [hit] = search(q)
    assert.equal(hit.page, page)
    assert.equal(hit.pageType, 'marked')
    assert.ok(hit.section && hit.score > 0)
    const current = getPage(hit.id, hit.page)
    assert.equal(current.text.slice(hit.offset, hit.offset + hit.snippet.length), hit.snippet)
    assert.ok(hit.text.includes(hit.snippet))
  }
  for (const q of ['', '  ', 'CT', 'xyzzy', '洗衣粉']) assert.deepEqual(search(q), [])
  assert.equal(search('现病史和眼压 过敏史', { limit: 1 }).length, 1)
  assert.deepEqual(search('眼压', { limit: 0 }), [])
})

test('TXT、MD 保留上传名称、版本与原文，限制路径并按内容去重', async (t) => {
  const dir = folder(t)
  const body = '# 前言\r\n仿真记录演练。\r\n## 双人核对\r\n测试用字段「褐色棋子」在本段。'
  const arg = upload('../资料/问诊范本.MD', body, { title: '校对用手册', edition: '演示第一版' })
  const info = await importBook(arg, dir)
  assert.equal(info.title, arg.title)
  assert.equal(info.source, '问诊范本.MD')
  assert.equal(info.edition, arg.edition)
  assert.equal(info.builtin, false)
  assert.equal((await importBook(arg, dir)).duplicate, true)
  assert.equal(listBooks(dir).length, 2)
  assert.equal(fs.readdirSync(dir).length, 1)
  assert.match(fs.readdirSync(dir)[0], /^clinicbook-[a-f0-9]{32}\.json$/)
  const [hit] = search('褐色棋子', { dir })
  assert.equal(hit.section, '双人核对')
  assert.equal(hit.page, null)
  assert.equal(hit.text, '## 双人核对\n测试用字段「褐色棋子」在本段。')
  assert.equal(getPage(info.id, null, dir).text, body.replace(/\r/g, ''))
  assert.throws(() => removeBook('../book', dir))
  assert.throws(() => removeBook('demo-eye-v1', dir))
  assert.equal(removeBook(info.id, dir), true)
  assert.equal(removeBook(info.id, dir), false)
  assert.deepEqual(search('褐色棋子', { dir }), [])
})

test('UTF-16、显式页码、换页符与长段落边界均保留来源', async (t) => {
  const dir = folder(t)
  const txt =
    '\uFEFF序言\n<!-- page: 37 -->\n第二章 标本编码\n' + '甲'.repeat(214) + '红色风车' + '乙'.repeat(7500)
  await importBook(upload('练习题.txt', Buffer.from(txt, 'utf16le')), dir)
  await importBook(upload('演示.txt', '首页\f\f白色水壶'), dir)
  const [hit] = search('红色风车', { dir })
  assert.equal(hit.section, '第二章 标本编码')
  assert.equal(hit.page, 37)
  assert.ok(hit.snippet.includes('红色风车'))
  assert.ok(hit.text.includes(hit.snippet))
  const [hit2] = search('白色水壶', { dir })
  assert.equal(hit2.page, 3)
  assert.equal(hit2.emptyPages, 1)
})

test('拒绝非文本、错误扩展名、异常页码及编码，无残留文件', async (t) => {
  const dir = folder(t)
  for (const item of [
    upload('空.txt', ''),
    upload('空.md', '#  '),
    upload('错误.exe', '执行命令'),
    upload('伪装.pdf', '这不是 PDF'),
    upload('伪装.txt', '%PDF-1.0'),
    upload('二进制.txt', '\0文件'),
    upload('重复.txt', '<!-- page: 3 -->\n资料\n<!-- page: 3 -->\n重复'),
    { filename: '错误.txt', base64: '????' },
  ])
    await assert.rejects(importBook(item, dir))
  assert.deepEqual(fs.readdirSync(dir), [])
})

// 内存构造测试页，避免把临床材料、外部文件或第三方 PDF 作为测试依赖。
function makePDF(lines) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      lines.length +
      ' /Kids [' +
      lines.map((_, i) => 4 + i * 2 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (const line of lines) {
    const stream = 'BT /F1 12 Tf 20 100 Td (' + line + ') Tj ET\n'
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 250] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (objects.length + 2) +
        ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    )
  }
  let doc = '%PDF-1.4\n'
  let xref = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n'
  for (let i = 0; i < objects.length; i++) {
    xref += String(doc.length).padStart(10, '0') + ' 00000 n \n'
    doc += i + 1 + ' 0 obj\n' + objects[i] + '\nendobj\n'
  }
  return (
    doc +
    xref +
    'trailer\n<< /Root 1 0 R /Size ' +
    (objects.length + 1) +
    ' >>\nstartxref\n' +
    doc.length +
    '\n%%EOF\n'
  )
}

test('PDF 保留物理页，跳过空白页并拒绝无文字层文件', { skip: !pdfAvailable() }, async (t) => {
  const dir = folder(t)
  const info = await importBook(upload('仿真导入.pdf', makePDF(['First', '', 'Autumn Test'])), dir)
  assert.equal(info.pages, 3)
  assert.equal(info.emptyPages, 1)
  const [hit] = search('autumn', { dir })
  assert.equal(hit.page, 3)
  assert.equal(hit.pageType, 'pdf')
  assert.equal(hit.text, 'Autumn Test')
  await assert.rejects(importBook(upload('空白.pdf', makePDF(['', ''])), dir), /OCR/)
})

test('缺少 PDF 工具时给出明确提示，TXT 仍可独立使用', async (t) => {
  const dir = folder(t)
  const old = process.env.CLINICLAB_PDFTOTEXT
  try {
    process.env.CLINICLAB_PDFTOTEXT = path.join(dir, '不存在')
    await assert.rejects(importBook(upload('文档.pdf', makePDF(['Work'])), dir), /Poppler/)
    await importBook(upload('文档.txt', '练习文档'), dir)
    assert.equal(search('练习文档', { dir })[0].title, '文档')
  } finally {
    if (old === undefined) delete process.env.CLINICLAB_PDFTOTEXT
    else process.env.CLINICLAB_PDFTOTEXT = old
  }
})
