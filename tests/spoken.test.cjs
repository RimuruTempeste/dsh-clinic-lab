'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { extract, normalizeModel, buildPrompt } = require('../plugin/lib/speech.cjs')

const dialogue =
  '坐眼看着湖。\n什么时候起的？就这两天嘛。哎，也不对，上个月赶场就有点了。\n那这两天有什么变化？看那个公交车，八路隔三路，我要凑拢了才分得清。您挡住左眼光，用右眼看呢？有没有疼过？没的。'
const meds = '哎呦，是前天，昨天早上点了，晚上没点成。'
test('未区分角色编辑往返不改变原文，第三人及口令不能写进病史', () => {
  assert.equal(extract('未区分：我看东西有点糊。').turns[0].text, '我看东西有点糊。')
  for (const text of ['他昨天说头疼。', '您说眼睛疼不疼。', '帮我查一下参考书里关于眼胀的描述。']) {
    assert.deepEqual(Object.values(extract(text).fields).filter(Boolean), [], text)
  }
})
test('非标准口语可保留原句，不从多条陈述中任选眼别', () => {
  const d = extract('我这两天眼角有点刺刺的。右眼换过晶体。')
  assert.equal(d.fields.chief, '我这两天眼角有点刺刺的。')
  assert.equal(d.fields.past, '右眼换过晶体。')
  const mixed = extract('右眼换过晶体。左眼做过手术。')
  assert.equal(mixed.fields.past, '')
  assert.equal(mixed.pending[0].sources.length, 2)
})
test('连续问答保留对应片段，改口不写成两天，也不把遮盖试验当作症状眼别', () => {
  const d = extract(dialogue)
  assert.match(d.fields.chief, /公交线路/)
  assert.match(d.fields.present, /上个月.*靠近/)
  assert.doesNotMatch(JSON.stringify(d.fields), /左眼|右眼|两天|疼|痛/)
  assert.deepEqual(
    d.sources.present.map((s) => s.id),
    [2, 3],
  )
  for (const ref of d.sources.present) {
    assert.equal(ref.role, '未区分')
    assert.ok(d.turns[ref.id - 1].text.includes(ref.quote))
  }
})
test('口语分句不依赖文件名、角色标签或固定声音', () => {
  assert.equal(extract('哪里不舒服，左眼疼了三天。').fields.chief, '左眼痛3天。')
  assert.match(extract('我最近看东西有点糊。').fields.chief, /视物不清/)
  assert.match(extract('看那个路标，我要走近才能看清。').fields.present, /靠近.*路标/)
  assert.match(extract('今天早上滴过，晚上忘了滴。').fields.present, /忘了滴/)
})
test('两种转写均保留点药记录，带出原句供回听，药瓶与眼别不推断', () => {
  for (const text of [
    meds,
    '昨晚咱们住我家呀，你还叫我回去拿，我没找到哦哟，是前天昨天早上点了，晚上没点成。',
  ]) {
    const d = extract(text + '\n左早点了哪只眼？右眼名字吗？')
    assert.deepEqual(Object.values(d.fields).filter(Boolean), ['昨天早上点了，晚上没点成。'])
    assert.equal(d.sources.present[0].quote, text)
  }
})
test('问题、他人用药、否认与明确的家属发言不生成候选', () => {
  for (const text of [
    '家属：我看站牌，靠近才看得清。',
    '看那个字幕，走近才看得清？',
    '他昨天早上点了，晚上没点成。',
    '昨天早上点了，晚上没点成吗？',
    '我爸看路标，要走近才看得清。',
    '不是昨天早上点了，晚上没点成。',
  ]) {
    assert.deepEqual(Object.values(extract(text).fields).filter(Boolean), [], text)
  }
})
function model(input, fields, extra = {}) {
  const evidence = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, [v]]))
  return normalizeModel({ fields, evidence: { ...evidence, ...extra } }, input)
}
test('未标角色的模型提取只带转写，校验连续引文，过滤简短否定答语', () => {
  assert.doesNotMatch(buildPrompt(dialogue, { chief: '手改内容' }), /手改内容/)
  const result = model(dialogue, {
    chief: '看那个公交车，八路隔三路，我要凑拢了才分得清',
    present: '上个月赶场就有点了',
    past: '没的。',
  })
  assert.deepEqual(
    result.suggestions.map((s) => s.key),
    ['chief', 'present'],
  )
  assert.equal(result.suggestions[0].sources[0].id, 3)
  assert.match(result.warnings.join(''), /既往史未通过/)
})
test('模型原话与本地一致时显示核对结果，混有前后矛盾日期的建议不覆盖本地', () => {
  const present = '昨天早上点了，晚上没点成。'
  assert.deepEqual(model(meds, { present }, { present: [meds] }).agreed, ['present'])
  const result = model(meds, { present: '是前天，昨天早上点了，晚上没点成。' })
  assert.equal(result.fields.present, present)
  assert.ok(!result.suggestions?.length)
  assert.match(result.warnings.join(''), /现病史未通过/)
})
test('禁止模型裁去否定、引用问题、错归家属、添加数值及未确认的检查', () => {
  for (const [text, key, value] of [
    ['我没有左眼痛。', 'chief', '左眼痛'],
    ['左眼痛？', 'chief', '左眼痛'],
    ['我爸说，右眼疼了三天。', 'chief', '右眼疼了三天'],
    ['我左眼痛两天。', 'chief', '我左眼痛三天'],
    ['眼压20。', 'exam', '眼压20'],
    ['我左眼痛。', 'tests', '我左眼痛'],
  ]) {
    assert.ok(!model(text, { [key]: value }).suggestions?.length, text)
  }
})
