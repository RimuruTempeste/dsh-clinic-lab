'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { extract, normalizeModel } = require('../plugin/lib/speech.cjs')
const dialogues = require('./fixtures/dialogues.json')
test('改口说的是亲属时撤下主诉，明确更正过敏史后保留前后两句', () => {
  const who = extract('患者：我右眼疼了三天。患者：不对，是我弟弟。')
  assert.equal(who.fields.chief, '')
  assert.ok(who.pending.length)
  const fixed = extract('患者：没有过敏史。患者：说错了，我对头孢过敏。')
  assert.equal(fixed.fields.allergy, '对头孢过敏。')
  assert.deepEqual(
    fixed.sources.allergy.map((x) => x.id),
    [1, 2],
  )
  const unclear = extract('患者：眼痛。医生：哪只眼？患者：左边。医生：多久了？患者：好像三天。')
  assert.equal(unclear.fields.chief, '左眼痛。')
  assert.match(unclear.pending[0].reason, /持续时间/)
})
test('相同短答引用对应问句和片段，不能仅凭文本取第一次出现', () => {
  const d = extract('医生：有头痛吗？患者：没有。医生：有药物过敏史吗？患者：没有。')
  assert.deepEqual(
    d.sources.allergy.map((x) => x.id),
    [3, 4],
  )
  assert.equal(d.fields.allergy, '否认药物过敏史。')
})
test('新口语、短答和数字使用各自上下文', () => {
  const d = extract('患者：右眼一直疼。医生：多久了？患者：五天。')
  assert.equal(d.fields.chief, '右眼痛5天。')
  assert.deepEqual(
    d.sources.chief.map((x) => x.id),
    [1, 2, 3],
  )
  assert.equal(extract('患者：左眼有点疼，已经两个星期了。').fields.chief, '左眼痛2个星期。')
  assert.match(extract('患者：两只眼睛一直流眼泪，差不多一个月了。').fields.chief, /双眼流泪1个月/)
  assert.match(extract('患者：那个路牌要走近才分得清。').fields.chief, /路牌/)
  const exam = extract('医生：今天裸眼视力右眼0.2，左眼0.7，眼压右眼15左眼19毫米汞柱。').fields.exam
  assert.match(exam, /眼压：R 15，L 19 mmHg/)
  assert.match(exam, /裸眼视力：R 0.2，L 0.7/)
})
test('反应与明确否认相矛盾时保留来源，不能自动写过敏史', () => {
  const d = extract('患者：否认药物过敏史。患者：青霉素打了起疙瘩。')
  assert.equal(d.fields.allergy, '')
  assert.ok(d.pending.some((p) => p.reason.includes('用药反应') && p.sources.length === 2))
})
test('模型复核可建议替换、撤回，拒绝不完整证据与跨人引用', () => {
  const source = '患者：右眼痛三天。'
  const review = (text, value, q) =>
    normalizeModel({ fields: { chief: value }, evidence: { chief: [q] } }, text, { chief: '原草稿' })
  const ok = review(source, '右眼痛三天。', '右眼痛三天。')
  assert.equal(ok.suggestions[0].before, '原草稿')
  assert.equal(ok.suggestions[0].sources[0].role, '患者')
  assert.equal(review('医生：主诉：撤回。', '', '主诉：撤回。').suggestions[0].value, '')
  for (const [text, val, q] of [
    [source, '左眼痛三天。', '右眼痛三天。'],
    [source, '右眼痛三天。', '右眼痛'],
    [source, '', '右眼痛三天。'],
    ['家属：右眼痛三天。', '右眼痛三天。', '右眼痛三天。'],
    ['患者：我孙子右眼痛三天。', '我孙子右眼痛三天。', '我孙子右眼痛三天。'],
    ['患者：没有右眼痛。', '右眼痛。', '没有右眼痛。'],
    [source + '患者：左眼痛三天。', '右眼痛三天。', '右眼痛三天。'],
  ])
    assert.equal(review(text, val, q).suggestions, undefined)
})
const cases = [
  [/左眼.*不清/, /上个?月/, /公交/, /两天/, /!不清2天/],
  [/昨.*早.*右眼|右眼.*昨.*早/, /晚.*漏/, /待:药名/, /!白盖/],
  [/双眼干涩3周/, /体健/, /否认药物过敏/, /!隐形/],
  [/左眼.*红/, /右眼.*粘/, /青霉素.*疙瘩/, /!孙子|上礼拜/],
  [/右眼.*痛/, /怕光/, /待:镜片/],
  [/左眼.*黑影/, /闪光/, /右眼换过晶体/, /!右眼.*黑影/],
  [/电焊/, /双眼.*刺痛/, /!眼膏/],
  [/双眼.*痒/, /十来天/, /鼻炎/, /待:药名/, /待:过敏/, /!喘|氯雷/],
  [/看近.*重影/, /遮.*消失/, /换镜前/],
  [/换座位/, /板书/, /待:学校筛查/, /!四点八|4\.8/],
  [/右眼.*弯/, /十来天/, /血糖高六年多/, /!十二年|七点二|17\.2/],
  [/视力.*R 0\.4.*L 0\.8/, /眼压.*R 16.*L 18 mmHg/, /!24|二十四/],
  [/左眼.*胀/, /模糊/, /待:时间/, /!三点|五点半/],
  [/左上睑.*包/, /上个?月/, /两天.*红痛/, /!下睑/],
  [/右眼.*迎风流泪/, /一个月.*室内/, /!右眼.*十年前/],
  [/右眼.*溅/, /待:左眼/, /待:成分/, /待:冲洗时长/, /!双眼.*溅/],
  [/待:眼别/, /!右眼|左眼|遮过|遮盖训练/],
  [/左眼.*变形/, /右眼.*注射/, /左眼黄斑区可见视网膜前膜/, /右眼图像质量欠佳/, /!320|三百二/],
]
for (const [i, checks] of cases.entries())
  test('多人问诊 ' + (i + 1), () => {
    const input = dialogues[i].join('\n')
    const a = extract(input),
      b = extract(a.turns)
    assert.deepEqual(b, a)
    const result = Object.values(b.fields).join(' ')
    const pending = b.pending.map((x) => x.reason).join(' ')
    for (const r of checks) {
      if (r.source.startsWith('!')) assert.doesNotMatch(result, new RegExp(r.source.slice(1)))
      else if (r.source.startsWith('待:')) assert.match(pending, new RegExp(r.source.slice(2)))
      else assert.match(result, r)
    }
    for (const [key, v] of Object.entries(b.fields)) {
      if (v) assert.ok(b.sources[key].length)
      for (const s of b.sources[key]) {
        const turn = b.turns.find((t) => t.id === s.id)
        assert.ok(turn.text.includes(s.quote))
        assert.ok(['患者', '医生'].includes(turn.role))
        assert.doesNotMatch(s.quote, /孙子|俺小孙/)
      }
    }
    for (const item of b.pending) assert.ok(item.sources.length)
  })
test('家属原标签与修改角色往返', () => {
  const d = extract('家属：我右眼痛两天了。')
  assert.equal(extract(d.turns).fields.chief, '')
  d.turns[0].role = '患者'
  const result = extract(d.turns)
  assert.equal(result.fields.chief, '右眼痛2天。')
  assert.equal(result.turns[0].label, '家属')
  assert.deepEqual(
    extract('父亲：左眼痛。母亲：右眼痛。护士：眼压右19左18。').turns.map((t) => t.role),
    ['家属', '家属', '护士'],
  )
})
test('变更眼别、数值和语序，排除他人、疑问及否定', () => {
  assert.match(extract('患者：光线一强就痛，左眼啦。').fields.chief, /左眼.*痛/)
  assert.match(extract('医生：裸眼视力左眼零点六，右眼0.3。').fields.exam, /R 0.3.*L 0.6/)
  for (const text of [
    '患者：我的孙女右眼疼两天。',
    '患者：我没有右眼疼痛。',
    '护士：右眼疼吗？',
    '患者：我不怕光，也没有眼痛。',
    '患者：我没有鼻炎。',
    '医生：上次裸眼视力左眼0.9。',
  ]) {
    assert.ok(
      Object.values(extract(text).fields).every((x) => !x),
      text,
    )
  }
})
