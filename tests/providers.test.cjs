'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { endpoint, transcribe, chat } = require('../plugin/lib/providers.cjs')

test('供应商地址自动补全标准路径', () => {
  assert.equal(endpoint('https://api.example.com/v1/', '/chat/completions'), 'https://api.example.com/v1/chat/completions')
  assert.equal(
    endpoint('https://api.example.com/v1/audio/transcriptions', '/audio/transcriptions'),
    'https://api.example.com/v1/audio/transcriptions',
  )
  assert.throws(() => endpoint('file:///secret', '/chat/completions'), /http/)
})

test('ASR 与 LLM 兼容接口读取常见供应商返回格式', async () => {
  let audioRequest, chatRequest
  const fakeFetch = async (url, options) => {
    if (url.endsWith('/audio/transcriptions')) {
      audioRequest = options
      return new Response(JSON.stringify({ text: '双眼视物不清。' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    chatRequest = options
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  const text = await transcribe({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'secret',
    model: 'asr-1',
    language: 'zh',
    audio: Buffer.from('RIFF'),
    fetchImpl: fakeFetch,
  })
  assert.equal(text, '双眼视物不清。')
  assert.equal(audioRequest.headers.Authorization, 'Bearer secret')
  assert.ok(audioRequest.body instanceof FormData)
  const reply = await chat({
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'secret',
    model: 'llm-1',
    messages: [{ role: 'user', content: '只回复 OK' }],
    fetchImpl: fakeFetch,
  })
  assert.equal(reply, '{"ok":true}')
  assert.equal(JSON.parse(chatRequest.body).model, 'llm-1')
})
