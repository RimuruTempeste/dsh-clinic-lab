'use strict'

// Owner F：验收 10 + 契约 §1.3。
// 18 段虚构问诊样例位于 tests/fixtures/dialogues.json（examples/ 下仅有 demo.txt 短样例）。
// 改造前基线于 2026-12-28 在未改动的 speech.cjs 上实测（node 直接跑 extract）：
//   18 段合计 40 个非空栏次、441 个汉字（含标点的字符串长度）；逐案 n=非空栏数 / chars=六栏字符总数：
//   1:2/43  2:1/14  3:4/28  4:3/34  5:2/14  6:3/23  7:2/22  8:3/20  9:2/29
//   10:2/22 11:3/31 12:1/35 13:2/18 14:2/25 15:2/24 16:2/16 17:0/0  18:4/43
// 新整理管线不得低于该产出下限（D 若仅新增 uncertain 标记而不删栏，应保持；若主动删栏需在回报中说明）。
// 家属/护士转述永远不得成为六栏来源；家属发言进 pending 待核对。
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { extract } = require('../plugin/lib/speech.cjs')
const dialogues = require('./fixtures/dialogues.json')

const BASELINE = [
  [2, 43], [1, 14], [4, 28], [3, 34], [2, 14], [3, 23], [2, 22], [3, 20], [2, 29],
  [2, 22], [3, 31], [1, 35], [2, 18], [2, 25], [2, 24], [2, 16], [0, 0], [4, 43],
]

function summarize(result) {
  const fields = result.fields || {}
  const keys = Object.keys(fields).filter((k) => fields[k] && String(fields[k]).trim())
  const chars = keys.reduce((sum, k) => sum + String(fields[k]).length, 0)
  return { keys, chars }
}

test('18 段虚构问诊：六栏产出不劣于改造前基线（40 栏次 / 441 字）', () => {
  assert.equal(dialogues.length, 18, 'fixtures/dialogues.json 应为 18 段')
  let totalN = 0
  let totalChars = 0
  dialogues.forEach((conv, i) => {
    const result = extract(conv.join('\n'))
    const { keys, chars } = summarize(result)
    const [baseN, baseChars] = BASELINE[i]
    totalN += keys.length
    totalChars += chars
    assert.ok(
      keys.length >= baseN,
      `第 ${i + 1} 段非空栏数 ${keys.length} 低于基线 ${baseN}（${keys.join(',')}）`,
    )
    assert.ok(
      chars >= baseChars,
      `第 ${i + 1} 段六栏字数 ${chars} 低于基线 ${baseChars}`,
    )
    // 每栏有证据，且证据来自患者/医生（既有 conversation.test.cjs 也覆盖，这里做回归兜底）。
    for (const key of keys) {
      const sources = result.sources?.[key] || []
      assert.ok(sources.length > 0, `第 ${i + 1} 段 ${key} 缺少原话来源`)
      for (const s of sources) {
        assert.ok(['患者', '医生'].includes(s.role), `第 ${i + 1} 段 ${key} 来源角色异常：${s.role}`)
      }
    }
  })
  assert.ok(totalN >= 40, `合计栏次 ${totalN} 低于基线 40`)
  assert.ok(totalChars >= 441, `合计字数 ${totalChars} 低于基线 441`)
})

test('18 段虚构问诊：家属/护士转述不自动写入，家属发言进入待核对', () => {
  dialogues.forEach((conv, i) => {
    const text = conv.join('\n')
    const hasFamily = /(?:^|\n)(?:家属|父亲|母亲|爸爸|妈妈|儿子|女儿)[:：]/.test(text)
    const result = extract(text)
    const familySources = Object.values(result.sources || {})
      .flat()
      .filter((s) => s.role === '家属' || s.role === '护士')
    assert.equal(
      familySources.length,
      0,
      `第 ${i + 1} 段六栏来源中出现家属/护士发言，违反“家属转述不自动写入”`,
    )
    if (hasFamily) {
      assert.ok(
        (result.pending || []).some((p) => p.kind === '家属' || /家属|父亲|母亲/.test(p.reason || '')),
        `第 ${i + 1} 段含家属发言但 pending 未标记家属待核对`,
      )
    }
  })
})

test('家属转述显式样例：只进待核对，改写角色为患者后才可整理', () => {
  const family = extract('家属：我右眼痛了三天。')
  assert.equal(family.fields.chief, '')
  assert.ok((family.pending || []).some((p) => p.kind === '家属'))

  const turns = family.turns.map((t) => ({ ...t }))
  assert.equal(turns[0].role, '家属')
  turns[0].role = '患者'
  const fixed = extract(turns)
  assert.match(fixed.fields.chief, /右眼痛3天/)
})
