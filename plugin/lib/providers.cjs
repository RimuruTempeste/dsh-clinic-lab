'use strict'

const fs = require('node:fs')
const path = require('node:path')

// Per-request usage log for the ClinicLab API calls (chat/vision/extract/proofread).
// One JSON line per request that reports `usage` (or fails). Override the path with
// CLINIC_USAGE_LOG. Default: <workspace>/.tmp/clinic-usage.jsonl.
function usageLogPath() {
  return process.env.CLINIC_USAGE_LOG || path.join(__dirname, '..', '..', '..', '.tmp', 'clinic-usage.jsonl')
}

function logUsage(entry) {
  try {
    const file = usageLogPath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8')
  } catch {
    // Logging must never break a model request.
  }
}

function endpoint(baseUrl, suffix) {
  const url = new URL(String(baseUrl))
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('API 地址必须使用 http 或 https。')
  const pathname = url.pathname.replace(/\/+$/, '')
  if (!pathname.endsWith(suffix)) url.pathname = pathname + suffix
  url.hash = ''
  return url.href
}

async function responseJson(response) {
  const body = await response.text()
  let value
  try {
    value = body ? JSON.parse(body) : {}
  } catch {
    if (response.ok) return { text: body.trim() }
  }
  if (!response.ok) {
    const message =
      value?.error?.message ||
      value?.message ||
      value?.error_description ||
      value?.error ||
      body.slice(0, 240) ||
      '请求失败'
    throw Error('供应商返回 HTTP ' + response.status + '：' + String(message).slice(0, 240))
  }
  return value || {}
}

function headers(apiKey) {
  return apiKey ? { Authorization: 'Bearer ' + apiKey } : {}
}

async function transcribe({ baseUrl, apiKey, model, language = 'zh', audio, fetchImpl = fetch, signal }) {
  const form = new FormData()
  form.append('file', new Blob([audio], { type: 'audio/wav' }), 'clinic.wav')
  form.append('model', model)
  if (language && language !== 'auto') form.append('language', language)
  const response = await fetchImpl(endpoint(baseUrl, '/audio/transcriptions'), {
    method: 'POST',
    headers: headers(apiKey),
    body: form,
    signal: signal || AbortSignal.timeout(60000),
  })
  const value = await responseJson(response)
  const text =
    typeof value === 'string'
      ? value
      : value.text || value.transcription || value.result || value.data?.text || value.output?.text || ''
  return String(text).trim()
}

async function chat({
  baseUrl,
  apiKey,
  model,
  messages,
  temperature = 0.1,
  structured = false,
  maxTokens = 4000,
  fetchImpl = fetch,
  signal,
  purpose = 'chat',
}) {
  const url = endpoint(baseUrl, '/chat/completions')
  const official = new URL(url).origin === 'https://api.deepseek.com'
  const startedAt = new Date().toISOString()
  const started = Date.now()
  let value
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { ...headers(apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(official ? { thinking: { type: 'disabled' } } : {}),
        ...(official && structured ? { response_format: { type: 'json_object' } } : {}),
        stream: false,
      }),
      signal: signal || AbortSignal.timeout(90000),
    })
    value = await responseJson(response)
  } catch (error) {
    logUsage({
      at: startedAt, purpose, model, endpoint: new URL(url).origin, maxTokens, structured,
      ok: false, elapsedMs: Date.now() - started, error: String(error?.message || error).slice(0, 300),
    })
    throw error
  }
  if (value && value.usage) {
    logUsage({
      at: startedAt, purpose, model, endpoint: new URL(url).origin, maxTokens, structured,
      ok: true, elapsedMs: Date.now() - started, usage: value.usage,
      responseId: value.id || null, finishReason: value.choices?.[0]?.finish_reason || null,
    })
  }
  const content =
    value.choices?.[0]?.message?.content ?? value.output?.text ?? value.output_text ?? value.text ?? ''
  const text = Array.isArray(content)
    ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('')
    : String(content)
  if (!text.trim()) throw Error('模型没有返回文字。')
  return text.trim()
}

function silenceWav(milliseconds = 300) {
  const samples = Math.max(1600, Math.round((milliseconds / 1000) * 16000)),
    buffer = Buffer.alloc(44 + samples * 2)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(buffer.length - 8, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(16000, 24)
  buffer.writeUInt32LE(32000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(samples * 2, 40)
  return buffer
}

module.exports = { endpoint, transcribe, chat, silenceWav }
