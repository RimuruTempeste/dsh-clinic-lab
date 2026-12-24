'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { buildReport } = require('../plugin/lib/report.cjs')
const { createDocx } = require('../plugin/lib/docx.cjs')
const { deterministicPlan } = require('../plugin/lib/autofill.cjs')

test('报告预览只接受六个允许字段并生成 Word DOCX', () => {
  const report = buildReport({
    visit: 'DEMO-001',
    state: { id: 'DEMO-001', name: '模拟甲', fields: {} },
    fields: { chief: '双眼视物不清。', exam: '右眼 1.0。', diagnosis: '不会进入报告' },
  })
  assert.deepEqual(Object.keys(report.fields), ['chief', 'exam'])
  assert.equal(JSON.stringify(report).includes('不会进入报告'), false)
  const docx = createDocx(report)
  assert.equal(docx.subarray(0, 2).toString(), 'PK')
  assert.ok(docx.includes(Buffer.from('word/document.xml')))
  assert.ok(docx.includes(Buffer.from('门诊病历（仿真预览）')))
})

test('自动填写计划区分可设值控件与只支持文本的段落控件', () => {
  const tree = [
    '- [1] Edit valueWritable=true "患者姓名" = "" automationId="100"',
    '- [2] Edit valueWritable=true "体格检查" = "" automationId="115"',
    '- [3] Document valueWritable=unknown "主诉" = "" automationId="111" patterns=["Text"]',
    '- [4] Button "保存" automationId="304"',
  ].join('\n')
  const rows = deterministicPlan(tree, { chief: '双眼不适。', exam: '右眼 1.0。' })
  assert.equal(rows.find((row) => row.key === 'chief').strategy, 'manual')
  assert.equal(rows.find((row) => row.key === 'exam').strategy, 'setValue')
})
