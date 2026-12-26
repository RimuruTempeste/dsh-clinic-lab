'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { create, deepseek } = require('../plugin/lib/settings.cjs')
const { chat } = require('../plugin/lib/providers.cjs')
const { prompt, parse } = require('../plugin/lib/proofread.cjs')
const { normalizeModel } = require('../plugin/lib/speech.cjs')
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')

test('DeepSeek 默认档案与空密钥，切换配置时密钥隔离，测试不落盘', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'proofread-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const opts = {
    home,
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    },
  }
  const fresh = create(opts)
  assert.deepEqual(fresh.load().llm.profiles, [deepseek])
  fs.writeFileSync(
    path.join(home, 'settings.json'),
    JSON.stringify({ version: 1, llm: { mode: 'dsh', profiles: [] } }),
  )
  const store = create(opts)
  const draft = store.publicSettings().llm
  assert.equal(draft.mode, 'api')
  assert.equal(draft.activeProfileId, deepseek.id)
  assert.throws(() => store.resolveApi('llm'), /API Key/)
  draft.temperature = 0.25
  draft.profiles[0].apiKey = 'fake-key-not-real'
  const probe = store.resolveApi('llm', draft.activeProfileId, draft)
  assert.equal(probe.apiKey, 'fake-key-not-real')
  assert.throws(() => store.resolveApi('llm'), /API Key/)
  draft.profiles.push({ id: 'local', name: 'local', model: 'demo', baseUrl: 'http://localhost:11434/v1' })
  store.save({ llm: draft })
  assert.equal(store.resolveApi('llm').temperature, 0.25)
  assert.ok(!JSON.stringify(store.publicSettings()).includes('fake-key-not-real'))
  const switched = store.publicSettings().llm
  switched.activeProfileId = 'local'
  store.save({ llm: switched })
  assert.equal(create(opts).resolveApi('llm').apiKey, '')
  assert.equal(create(opts).resolveApi('llm', deepseek.id).apiKey, 'fake-key-not-real')
  switched.profiles[0].baseUrl = 'http://localhost:9000'
  assert.equal(store.resolveApi('llm', deepseek.id, switched).apiKey, '')
  store.save({ llm: switched })
  assert.equal(store.resolveApi('llm', deepseek.id).apiKey, '')
})
test('官方接口请求路径、鉴权、JSON 和温度，其他兼容服务不附带专有参数', async () => {
  for (const baseUrl of [deepseek.baseUrl, 'http://127.0.0.1:11434/v1']) {
    const answer = await chat({
      ...deepseek,
      baseUrl,
      structured: true,
      temperature: 0.3,
      apiKey: 'test',
      messages: [],
      fetchImpl: async (url, opts) => {
        const body = JSON.parse(opts.body)
        assert.equal(url, baseUrl + '/chat/completions')
        assert.equal(opts.headers.Authorization, 'Bearer test')
        assert.equal(body.model, 'deepseek-flash')
        assert.equal(body.temperature, 0.3)
        if (baseUrl === deepseek.baseUrl) {
          assert.deepEqual(body.response_format, { type: 'json_object' })
          assert.deepEqual(body.thinking, { type: 'disabled' })
        } else {
          assert.equal(body.thinking, undefined)
          assert.equal(body.response_format, undefined)
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"corrections":[]}' } }] }))
      },
    })
    assert.equal(answer, '{"corrections":[]}')
  }
})
test('逐句核对原文，拒绝错位、重复、空文本和插入角色，保留原句', () => {
  const turns = [
    { id: 2, role: '医生', text: '今天测眼呀。', samples: 'PRIVATE_AUDIO', patientNo: 'PRIVATE_ID' },
  ]
  const suggestion = { id: 2, before: turns[0].text, after: '今天测眼压。', reason: '同音词' }
  assert.doesNotMatch(prompt(turns), /PRIVATE/)
  assert.equal(parse({ corrections: [suggestion] }, turns).corrections[0].after, suggestion.after)
  assert.equal(turns[0].text, suggestion.before)
  for (const delta of [{ id: 1 }, { before: '测眼呀。' }, { after: '' }, { after: '患者：头痛。' }]) {
    assert.equal(parse({ corrections: [{ ...suggestion, ...delta }] }, turns).rejected, 1)
  }
  assert.equal(parse({ corrections: [suggestion, suggestion] }, turns).rejected, 2)
  assert.throws(() => parse('bad', turns), /未修改/)
})
test('禁止直接采纳眼别、否定、数值、时长及单位的改动', () => {
  for (const [before, after] of [
    ['右眼痛', '左眼痛'],
    ['没有眼痛', '眼痛'],
    ['左眼16', '左眼18'],
    ['3天', '3周'],
    ['17', '17 mmHg'],
    ['右眼16左眼18', '右眼18左眼16'],
  ]) {
    const r = parse({ corrections: [{ id: 1, before, after }] }, [{ id: 1, text: before }])
    assert.ok(r.corrections[0].flags.length, before)
  }
})
test('六栏均能引用完整口述补充，模型不直接写入', () => {
  const terms = {
    chief: '主诉：眼痛',
    present: '现病史：昨晚起右眼痛',
    past: '既往史：近视',
    allergy: '过敏史：青霉素过敏',
    exam: '查体：结膜充血',
    tests: '辅助检查结果：图像质量欠佳',
  }
  const fields = {},
    evidence = {},
    current = {}
  const turns = Object.entries(terms).map(([key, line], i) => {
    fields[key] = line.split('：')[1]
    evidence[key] = [line]
    current[key] = ''
    return { id: i + 1, role: '医生', text: line }
  })
  const result = normalizeModel({ fields, evidence }, turns, current)
  assert.deepEqual(
    result.suggestions.map((s) => s.key),
    Object.keys(terms),
  )
  assert.ok(Object.values(current).every((s) => s === ''))
})
