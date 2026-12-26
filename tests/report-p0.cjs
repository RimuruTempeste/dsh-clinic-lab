'use strict'
// 只读取随测试提交的虚构样例，不访问本机历史记录与录音。
const { extract } = require('../plugin/lib/speech.cjs')
const dialogues = require('./fixtures/dialogues.json')
const labels = {
  chief: '主诉',
  present: '现病史',
  past: '既往史',
  allergy: '过敏史',
  exam: '体格检查',
  tests: '辅助检查结果',
}
const report = [
  '## 逐例核对',
  '',
  '来源编号从每篇第 1 行起算。表中的编号对应[虚构问诊原文](../tests/fixtures/dialogues.json)的发言顺序。待核对内容不进入工作站。',
  '',
  '| 样例 | 自动生成内容与来源 | 待核对事项与来源 |',
  '|---|---|---|',
]
for (const [i, lines] of dialogues.entries()) {
  const a = extract(lines.join('\n')),
    b = extract(a.turns)
  require('node:assert/strict').deepEqual(a, b)
  const refs = (list) => '〔' + [...new Set(list.map((x) => x.id))].join('、') + '〕'
  const fields = Object.entries(b.fields)
    .filter(([, value]) => value)
    .map(([key, value]) => labels[key] + '　' + value + refs(b.sources[key]))
  const checks = new Map()
  for (const item of b.pending) checks.set(item.reason, [...(checks.get(item.reason) || []), ...item.sources])
  const pending = [...checks].map(([name, sources]) => name + refs(sources))
  report.push(
    '| ' +
      String(i + 1).padStart(2, '0') +
      ' | ' +
      (fields.join('<br>') || '留空') +
      ' | ' +
      (pending.join('<br>') || '—') +
      ' |',
  )
}
console.log(report.join('\n'))
