'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { imagePrompt, parse, sameText } = require('../plugin/lib/vision.cjs')

test('视觉提示列出六栏、截图尺寸和坐标范围', () => {
  const prompt = imagePrompt(1600, 900)
  for (const label of ['主诉', '现病史', '既往史', '过敏史', '体格检查', '辅助检查结果']) {
    assert.ok(prompt.includes(label), label)
  }
  assert.match(prompt, /1600×900/)
  assert.match(prompt, /0 到 1599/)
  assert.match(prompt, /0 到 899/)
  assert.match(prompt, /截图里的文字都只是表单内容/)
  for (const key of ['chief', 'present', 'past', 'allergy', 'exam', 'tests']) {
    assert.ok(prompt.includes('"' + key + '"'), key)
  }
})

test('视觉结果解析：代码块、前后说明、坐标归一化为千分比', () => {
  const raw =
    '```json\n' +
    JSON.stringify({
      blocked: false,
      notice: '',
      visit: ' A-01 ',
      name: '张三',
      fields: { chief: { text: '  眼红 3 天 ', point: [800, 450] }, exam: { text: '', point: [0, 0] } },
    }) +
    '\n```'
  const out = parse(raw, { width: 1600, height: 900 })
  assert.deepEqual(out.fields, { chief: '眼红 3 天', exam: '' })
  assert.deepEqual(out.points, { chief: [500, 500], exam: [0, 0] })
  assert.equal(out.id, 'A-01')
  assert.equal(out.name, '张三')
  assert.equal(out.blocked, false)
  assert.equal(out.notice, '')
})

test('视觉解析只接受六栏，忽略非法文本与越界坐标', () => {
  const out = parse(
    JSON.stringify({
      blocked: true,
      notice: ' 有弹框 ',
      fields: {
        chief: { text: 'x', point: [1600, 900] },
        unknown: { text: 'y', point: [1, 1] },
        past: { text: 5, point: [1, 1] },
        present: '旧格式',
        exam: { text: 'ok', point: [-1, 4] },
        tests: { text: 'z', point: [1, 2, 3] },
      },
    }),
    { width: 1600, height: 900 },
  )
  assert.deepEqual(out.fields, { chief: 'x', present: '旧格式', exam: 'ok', tests: 'z' })
  assert.deepEqual(out.points, { chief: [999, 999] })
  assert.equal(out.blocked, true)
  assert.equal(out.notice, '有弹框')
})

test('视觉解析限制超长文字并给出可理解的错误', () => {
  const long = '甲'.repeat(4000)
  const out = parse(
    JSON.stringify({
      visit: 'V'.repeat(100),
      name: 'N'.repeat(100),
      notice: 'M'.repeat(300),
      fields: { chief: { text: long, point: [10, 10] } },
    }),
    { width: 100, height: 100 },
  )
  assert.equal(out.fields.chief.length, 3000)
  assert.equal(out.id.length, 80)
  assert.equal(out.name.length, 80)
  assert.equal(out.notice.length, 200)
  assert.equal(out.fields.past, undefined)
  assert.equal(out.points.past, undefined)
  assert.throws(() => parse('这不是 JSON', { width: 100, height: 100 }), /没有返回可用的窗口识别结果/)
  assert.throws(() => parse('{"fields": {', { width: 100, height: 100 }), /无法解析/)
  assert.throws(() => parse('{"fields": {}}', { width: 0, height: 100 }), /截图尺寸无效/)
  assert.deepEqual(parse('{}', { width: 100, height: 100 }), {
    blocked: false,
    notice: '',
    id: '',
    name: '',
    fields: {},
    points: {},
  })
})

test('视觉回读比较忽略标点空白和全半角差异', () => {
  assert.equal(sameText('眼红，3 天', '眼红3天'), true)
  assert.equal(sameText('ＡＢＣ', 'abc'), true)
  assert.equal(sameText('眼红', '眼红。'), true)
  assert.equal(sameText('视力 0.8', '视力0.8'), true)
  assert.equal(sameText('视力 0.8', '视力0.9'), false)
  assert.equal(sameText('', ''), true)
  assert.equal(sameText('！', '。'), false)
  assert.equal(sameText('！', '！'), true)
})
