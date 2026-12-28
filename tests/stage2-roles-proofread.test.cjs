'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const speaker = require('../plugin/lib/speaker.cjs')
const proofread = require('../plugin/lib/proofread.cjs')

test('内容角色兜底：提问/指令归医生，症状/病史归患者，家属转述单列', () => {
  const cases = [
    ['你哪里不舒服？', '医生'],
    ['疼了几天了？', '医生'],
    ['去查个眼压。', '医生'],
    ['睁大眼睛往上看。', '医生'],
    ['有没有药物过敏？', '医生'],
    ['我看不清东西。', '患者'],
    ['眼睛疼了三天。', '患者'],
    ['没有药物过敏。', '患者'],
    ['我孙子眼睛红了两天。', '家属'],
    ['他眼睛痒了两天。', '家属'],
    ['嗯。', '未区分'],
  ]
  for (const [text, expected] of cases) {
    assert.equal(speaker.inferRoleByContent(text), expected, text)
  }
})

test('双人聚类可靠时映射医生/患者；不确定内容按说话人映射；家属不被覆盖', () => {
  const turns = [
    { id: 1, text: '你哪里不舒服？', speaker: '说话人1' },
    { id: 2, text: '我看不清，眼睛疼了三天。', speaker: '说话人2' },
    { id: 3, text: '嗯。', speaker: '说话人2' },
    { id: 4, text: '去查个眼压。', speaker: '说话人1' },
    { id: 5, text: '我妈眼睛也看不清。', speaker: '说话人2' },
  ]
  const out = speaker.assignRoles(turns)
  assert.deepEqual(out.map((t) => t.role), ['医生', '患者', '患者', '医生', '家属'])
  assert.equal(out[2].speaker, '说话人2')
})

test('三簇或聚类信号不足时退回内容判定，不把整篇标成未区分', () => {
  const out = speaker.assignRoles([
    { id: 1, text: '你哪里不舒服？', speaker: '说话人1' },
    { id: 2, text: '我看不清。', speaker: '说话人2' },
    { id: 3, text: '疼了三天。', speaker: '说话人3' },
    { id: 4, text: '今天天气不错。', speaker: '说话人4' },
  ])
  assert.deepEqual(out.map((t) => t.role), ['医生', '患者', '患者', '未区分'])
})

test('无说话人标记也能用内容分出医生/患者/家属', () => {
  const out = speaker.assignRoles([
    { id: 1, text: '多久了？', speaker: '未区分' },
    { id: 2, text: '右眼红了两天。', speaker: '未区分' },
    { id: 3, text: '我妈妈眼睛痒。', speaker: '未区分' },
  ])
  assert.deepEqual(out.map((t) => t.role), ['医生', '患者', '家属'])
})

test('敏感 token 保护：眼别、数值单位、药名的改动候选全部标风险', () => {
  const turns = [
    { id: 1, text: '左眼红了三天。' },
    { id: 2, text: '右眼眼压 16 mmHg。' },
    { id: 3, text: '点过左氧氟沙星滴眼液。' },
  ]
  const flagsOf = (after) => {
    const parsed = proofread.parse({
      corrections: [{ id: 1, before: turns[0].text, after, reason: '同音' }],
    }, turns)
    return parsed.corrections[0]?.flags || []
  }
  assert.ok(flagsOf('右眼红了三天。').includes('眼别'))
  const parsed = proofread.parse({
    corrections: [
      { id: 2, before: turns[1].text, after: '右眼眼压 18 mmHg。' },
      { id: 3, before: turns[2].text, after: '点过左氧氟沙星眼膏。' },
    ],
  }, turns)
  assert.ok(parsed.corrections[0].flags.includes('数值或单位'))
  assert.ok(parsed.corrections[1].flags.some((flag) => flag === '药名' || flag === '数值或单位'))
})

test('普通同音错字可改且不触发风险；提示词明确要求保留眼别/数字/单位/药名', () => {
  const turns = [{ id: 1, text: '测一下眼呀。' }]
  const parsed = proofread.parse({
    corrections: [{ id: 1, before: '测一下眼呀。', after: '测一下眼压。', reason: '同音字' }],
  }, turns)
  assert.equal(parsed.corrections.length, 1)
  assert.deepEqual(parsed.corrections[0].flags, [])

  const prompt = proofread.prompt(turns)
  assert.match(prompt, /眼别/)
  assert.match(prompt, /mmHg/)
  assert.match(prompt, /药名/)
})