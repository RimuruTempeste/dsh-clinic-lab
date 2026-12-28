'use strict'
const fs = require('node:fs'),
  path = require('node:path')

const languages = new Set(['auto', 'zh', 'en', 'yue', 'ja', 'ko'])
const asrModes = new Set(['local', 'dsh', 'api'])
const llmModes = new Set(['dsh', 'api'])
const deepseek = Object.freeze({
  id: 'deepseek-official',
  name: 'DeepSeek API',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
})
const localModelTypes = new Set(['sensevoice', 'whisper', 'paraformer', 'transducer', 'qwen3-asr'])
const providers = new Set(['cpu', 'cuda'])
const dtypes = new Set(['float32', 'float16', 'bfloat16'])

function builtinLocalProfile() {
  return {
    id: 'builtin-sensevoice',
    name: '内置 SenseVoiceSmall',
    modelType: 'sensevoice',
    modelDir: '',
    modelFile: 'model.int8.onnx',
    tokensFile: 'tokens.txt',
    language: 'zh',
    threads: 3,
    provider: 'cpu',
    useInverseTextNormalization: true,
    builtIn: true,
  }
}

function defaults() {
  return {
    version: 2,
    targetExePath: '',
    asr: {
      mode: 'local',
      localProfiles: [builtinLocalProfile()],
      activeLocalProfileId: 'builtin-sensevoice',
      profiles: [],
      activeProfileId: '',
    },
    llm: {
      mode: 'api',
      profiles: [{ ...deepseek }],
      activeProfileId: deepseek.id,
      temperature: 0.1,
    },
  }
}
const clone = (value) => JSON.parse(JSON.stringify(value))
const text = (value, max, fallback = '') =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback
const endpoint = (value) => {
  const url = text(value, 500)
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href.replace(/\/+$/, '') : ''
  } catch {
    return ''
  }
}
const profileId = (value, prefix) =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
    ? value
    : prefix + '-' + Date.now().toString(36)

function normalizeProfiles(list, kind) {
  const seen = new Set()
  return (Array.isArray(list) ? list : [])
    .map((raw) => {
      if (!raw || typeof raw !== 'object') return null
      let id = profileId(raw.id, kind)
      while (seen.has(id)) id = kind + '-' + Date.now().toString(36) + '-' + seen.size
      seen.add(id)
      const item = {
        id,
        name: text(raw.name, 60, '未命名供应商'),
        baseUrl: endpoint(raw.baseUrl),
        model: text(raw.model, 120),
      }
      if (kind === 'asr') {
        item.language = languages.has(raw.language) ? raw.language : 'auto'
      }
      item.apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim().slice(0, 4096) : ''
      item.clearKey = raw.clearKey === true
      return item
    })
    .filter(Boolean)
}

function normalizeLocalProfiles(list) {
  const seen = new Set()
  return (Array.isArray(list) ? list : [])
    .map((raw) => {
      if (!raw || typeof raw !== 'object') return null
      let id = profileId(raw.id, 'local-asr')
      while (seen.has(id)) id = 'local-asr-' + Date.now().toString(36) + '-' + seen.size
      seen.add(id)
      const tail = Number.parseInt(raw.tailPaddings, 10),
        item = {
          id,
          name: text(raw.name, 60, '未命名本地模型'),
          modelType: localModelTypes.has(raw.modelType) ? raw.modelType : 'sensevoice',
          modelDir: text(raw.modelDir, 1024),
          modelFile: text(raw.modelFile, 260, 'model.int8.onnx'),
          tokensFile: text(raw.tokensFile, 260, 'tokens.txt'),
          encoderFile: text(raw.encoderFile, 260, 'encoder.onnx'),
          decoderFile: text(raw.decoderFile, 260, 'decoder.onnx'),
          joinerFile: text(raw.joinerFile, 260, 'joiner.onnx'),
          pythonPath: text(raw.pythonPath, 1024),
          dtype: dtypes.has(raw.dtype) ? raw.dtype : 'float32',
          maxNewTokens: Math.max(64, Math.min(2048, Number.parseInt(raw.maxNewTokens, 10) || 512)),
          language: languages.has(raw.language) ? raw.language : 'zh',
          threads: Math.max(1, Math.min(16, Number.parseInt(raw.threads, 10) || 3)),
          provider: providers.has(raw.provider) ? raw.provider : 'cpu',
          useInverseTextNormalization: raw.useInverseTextNormalization !== false,
          task: raw.task === 'translate' ? 'translate' : 'transcribe',
          tailPaddings: Number.isFinite(tail) ? Math.max(-1, Math.min(5000, tail)) : 1000,
          builtIn: raw.builtIn === true && id === 'builtin-sensevoice',
        }
      return item
    })
    .filter(Boolean)
}

function writeJson(file, value) {
  const temporary = file + '.tmp'
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(temporary, file)
}

function create({ home, safeStorage }) {
  const file = path.join(home, 'settings.json'),
    secretFile = path.join(home, 'secrets.json')
  fs.mkdirSync(home, { recursive: true })

  function readJson(target, fallback) {
    try {
      return JSON.parse(fs.readFileSync(target, 'utf8'))
    } catch {
      return fallback
    }
  }
  function readSecrets() {
    const value = readJson(secretFile, { version: 1, values: {} })
    return value?.version === 1 && value.values && typeof value.values === 'object'
      ? value
      : { version: 1, values: {} }
  }
  function load() {
    const raw = readJson(file, {}),
      base = defaults()
    base.targetExePath = text(raw.targetExePath, 1024)
    const asr = raw.asr && typeof raw.asr === 'object' ? raw.asr : {},
      llm = raw.llm && typeof raw.llm === 'object' ? raw.llm : {}
    base.asr.mode = asrModes.has(asr.mode) ? asr.mode : base.asr.mode
    if (Array.isArray(asr.localProfiles)) {
      base.asr.localProfiles = normalizeLocalProfiles(asr.localProfiles)
    } else if (asr.local && typeof asr.local === 'object') {
      base.asr.localProfiles[0].language = languages.has(asr.local.language) ? asr.local.language : 'zh'
      base.asr.localProfiles[0].threads = Math.max(
        1,
        Math.min(16, Number.parseInt(asr.local.threads, 10) || 3),
      )
    }
    base.asr.activeLocalProfileId = base.asr.localProfiles.some((p) => p.id === asr.activeLocalProfileId)
      ? asr.activeLocalProfileId
      : base.asr.localProfiles[0]?.id || ''
    base.asr.profiles = normalizeProfiles(asr.profiles, 'asr')
    base.asr.activeProfileId = base.asr.profiles.some((p) => p.id === asr.activeProfileId)
      ? asr.activeProfileId
      : base.asr.profiles[0]?.id || ''
    // 旧版未配置过供应商时只有一个空的 DSH 默认项。保留用户已有的档案和显式选择。
    if (raw.version === 2 || llm.profiles?.length) {
      base.llm.mode = llmModes.has(llm.mode) ? llm.mode : base.llm.mode
      base.llm.profiles = normalizeProfiles(llm.profiles, 'llm')
    }
    base.llm.temperature = Math.max(
      0,
      Math.min(1, Number.isFinite(Number(llm.temperature)) ? Number(llm.temperature) : 0.1),
    )
    base.llm.activeProfileId = base.llm.profiles.some((p) => p.id === llm.activeProfileId)
      ? llm.activeProfileId
      : base.llm.profiles[0]?.id || ''
    return base
  }

  let state = load()
  const ref = (kind, id) => kind + ':' + id

  function encrypt(value) {
    if (!safeStorage?.isEncryptionAvailable?.()) throw Error('系统安全存储不可用，未保存 API 密钥。')
    return {
      cipher: safeStorage.encryptString(value).toString('base64'),
      hint: value.length > 8 ? '••••' + value.slice(-4) : '已保存',
    }
  }
  function decrypt(entry) {
    if (!entry?.cipher || !safeStorage?.decryptString) throw Error('无法读取已保存的 API 密钥。')
    return safeStorage.decryptString(Buffer.from(entry.cipher, 'base64'))
  }

  function publicSettings(capabilities = {}) {
    const secrets = readSecrets()
    const result = clone(state)
    for (const kind of ['asr', 'llm'])
      result[kind].profiles = result[kind].profiles.map((item) => ({
        ...item,
        hasKey: !!secrets.values[ref(kind, item.id)]?.cipher,
        keyHint: secrets.values[ref(kind, item.id)]?.hint || '',
      }))
    result.capabilities = clone(capabilities)
    return result
  }

  function save(input) {
    const next = clone(state),
      secrets = readSecrets(),
      pendingKeys = []
    if (Object.prototype.hasOwnProperty.call(input || {}, 'targetExePath'))
      next.targetExePath = text(input.targetExePath, 1024)
    for (const kind of ['asr', 'llm']) {
      const incoming = input?.[kind]
      if (!incoming || typeof incoming !== 'object') continue
      if (kind === 'asr') {
        if (asrModes.has(incoming.mode)) next.asr.mode = incoming.mode
        const localProfiles = normalizeLocalProfiles(incoming.localProfiles),
          localIds = new Set(localProfiles.map((item) => item.id))
        next.asr.localProfiles = localProfiles
        next.asr.activeLocalProfileId = localIds.has(incoming.activeLocalProfileId)
          ? incoming.activeLocalProfileId
          : localProfiles[0]?.id || ''
      } else {
        if (llmModes.has(incoming.mode)) next.llm.mode = incoming.mode
        const temperature = Number(incoming.temperature)
        if (Number.isFinite(temperature)) next.llm.temperature = Math.max(0, Math.min(1, temperature))
      }
      const profiles = normalizeProfiles(incoming.profiles, kind),
        ids = new Set(profiles.map((item) => item.id))
      for (const item of profiles) {
        const key = ref(kind, item.id)
        const previous = state[kind].profiles.find((p) => p.id === item.id)
        if (item.clearKey || (!item.apiKey && previous && previous.baseUrl !== item.baseUrl)) {
          delete secrets.values[key]
        } else if (item.apiKey) {
          pendingKeys.push([key, item.apiKey])
        }
        delete item.apiKey
        delete item.clearKey
      }
      for (const key of Object.keys(secrets.values))
        if (key.startsWith(kind + ':') && !ids.has(key.slice(kind.length + 1))) delete secrets.values[key]
      next[kind].profiles = profiles
      next[kind].activeProfileId = ids.has(incoming.activeProfileId)
        ? incoming.activeProfileId
        : profiles[0]?.id || ''
    }
    for (const [key, value] of pendingKeys) secrets.values[key] = encrypt(value)
    state = next
    writeJson(file, state)
    writeJson(secretFile, secrets)
    return publicSettings()
  }

  function resolveApi(kind, id = state[kind].activeProfileId, draft) {
    const saved = state[kind].profiles.find((item) => item.id === id)
    const profile = draft ? normalizeProfiles(draft.profiles, kind).find((p) => p.id === id) : saved
    if (!profile) throw Error('请先添加并选择 API 供应商。')
    if (!profile.baseUrl) throw Error('请填写有效的 API 地址（http 或 https）。')
    if (!profile.model) throw Error('请填写模型名称。')
    const entry =
      !profile.clearKey && saved?.baseUrl === profile.baseUrl && readSecrets().values[ref(kind, profile.id)]
    const apiKey = profile.apiKey || (entry ? decrypt(entry) : '')
    if (kind === 'llm' && new URL(profile.baseUrl).hostname === 'api.deepseek.com' && !apiKey)
      throw Error('请先在语言模型设置中填写 DeepSeek API Key。')
    const result = { ...clone(profile), apiKey }
    if (kind === 'llm') {
      const value = Number(draft?.temperature ?? state.llm.temperature)
      result.temperature = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.1
    }
    return result
  }

  function resolveLocal(id = state.asr.activeLocalProfileId) {
    const profile = state.asr.localProfiles.find((item) => item.id === id)
    if (!profile) throw Error('请先在 ASR 设置中添加并选择本地模型。')
    return clone(profile)
  }

  return {
    load: () => {
      state = load()
      return clone(state)
    },
    publicSettings,
    save,
    resolveApi,
    resolveLocal,
  }
}

module.exports = { create, deepseek }
