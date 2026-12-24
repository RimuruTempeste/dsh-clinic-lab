'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { create } = require('../plugin/lib/settings.cjs')

test('ASR 与 LLM 供应商可切换，密钥加密保存且不进入公共配置', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-settings-')),
    safeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from('sealed:' + value),
      decryptString: (value) => value.toString().replace(/^sealed:/, ''),
    }
  try {
    const store = create({ home: root, safeStorage })
    store.save({
      asr: {
        mode: 'api',
        localProfiles: [
          {
            id: 'builtin-sensevoice',
            name: '内置模型',
            modelType: 'sensevoice',
            modelDir: '',
            language: 'auto',
            threads: 20,
            provider: 'cpu',
            builtIn: true,
          },
          {
            id: 'whisper-local',
            name: '本地 Whisper',
            modelType: 'whisper',
            modelDir: 'C:/models/whisper',
            encoderFile: 'encoder.onnx',
            decoderFile: 'decoder.onnx',
            language: 'zh',
            threads: 4,
            provider: 'cuda',
            task: 'transcribe',
            tailPaddings: 1000,
          },
          {
            id: 'qwen-local',
            name: '本地 Qwen3',
            modelType: 'qwen3-asr',
            modelDir: 'C:/models/qwen3-asr',
            pythonPath: 'C:/runtime/python.exe',
            language: 'zh',
            threads: 8,
            provider: 'cpu',
            dtype: 'float32',
            maxNewTokens: 512,
          },
        ],
        activeLocalProfileId: 'whisper-local',
        profiles: [
          {
            id: 'groq',
            name: 'Groq',
            baseUrl: 'https://api.groq.com/openai/v1/',
            model: 'whisper-large-v3-turbo',
            language: 'zh',
            apiKey: 'asr-secret-1234',
          },
        ],
        activeProfileId: 'groq',
      },
      llm: {
        mode: 'api',
        temperature: 2,
        profiles: [
          {
            id: 'local',
            name: '本地模型',
            baseUrl: 'http://127.0.0.1:11434/v1',
            model: 'qwen2.5:7b',
            apiKey: 'llm-secret-5678',
          },
        ],
        activeProfileId: 'local',
      },
    })
    const visible = store.publicSettings()
    assert.equal(visible.asr.localProfiles[0].threads, 16)
    assert.equal(visible.asr.localProfiles[0].language, 'auto')
    assert.equal(visible.asr.localProfiles[1].modelType, 'whisper')
    assert.equal(visible.asr.localProfiles[1].provider, 'cuda')
    assert.equal(visible.asr.localProfiles[2].modelType, 'qwen3-asr')
    assert.equal(visible.asr.localProfiles[2].pythonPath, 'C:/runtime/python.exe')
    assert.equal(visible.asr.localProfiles[2].dtype, 'float32')
    assert.equal(visible.asr.activeLocalProfileId, 'whisper-local')
    assert.equal(visible.llm.temperature, 1)
    assert.equal(visible.asr.profiles[0].hasKey, true)
    assert.equal(JSON.stringify(visible).includes('asr-secret-1234'), false)
    assert.equal(fs.readFileSync(path.join(root, 'settings.json'), 'utf8').includes('secret'), false)
    assert.equal(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8').includes('asr-secret-1234'), false)
    assert.equal(store.resolveApi('asr').apiKey, 'asr-secret-1234')
    assert.equal(store.resolveApi('llm').apiKey, 'llm-secret-5678')

    const cleared = visible.asr.profiles[0]
    store.save({
      asr: {
        ...visible.asr,
        profiles: [{ ...cleared, apiKey: '', clearKey: true }],
      },
    })
    assert.equal(store.publicSettings().asr.profiles[0].hasKey, false)
    assert.equal(store.resolveApi('asr').apiKey, '')
    assert.equal(store.resolveLocal().name, '本地 Whisper')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('没有系统安全存储时拒绝保存明文 API Key', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-settings-'))
  try {
    const store = create({ home: root, safeStorage: { isEncryptionAvailable: () => false } })
    assert.throws(
      () =>
        store.save({
          asr: {
            profiles: [{ id: 'a', name: 'A', baseUrl: 'https://example.com/v1', model: 'm', apiKey: 'secret' }],
          },
        }),
      /安全存储/,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
