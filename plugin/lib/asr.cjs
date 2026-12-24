'use strict'
const { runtime } = require('../../runtime/paths.cjs'),
  fs = require('node:fs'),
  path = require('node:path')
const recognizers = new Map()

function fileIn(directory, file) {
  if (path.isAbsolute(file)) return file
  return path.join(directory || path.join(runtime, 'models'), file)
}
function requiredFile(file, label) {
  if (!fs.existsSync(file)) throw Error('本地 ASR 的' + label + '不存在：' + file)
  return file
}
function buildRecognizerConfig(profile) {
  if (!profile || typeof profile !== 'object') throw Error('尚未选择本地 ASR 模型。')
  const type = profile.modelType,
    directory = profile.modelDir ? path.resolve(profile.modelDir) : path.join(runtime, 'models'),
    common = {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        numThreads: Math.max(1, Math.min(16, Number.parseInt(profile.threads, 10) || 3)),
        provider: profile.provider === 'cuda' ? 'cuda' : 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    },
    modelConfig = common.modelConfig
  if (type === 'sensevoice') {
    modelConfig.senseVoice = {
      model: requiredFile(fileIn(directory, profile.modelFile || 'model.int8.onnx'), '模型文件'),
      language: profile.language || 'zh',
      useInverseTextNormalization: profile.useInverseTextNormalization === false ? 0 : 1,
    }
    modelConfig.tokens = requiredFile(fileIn(directory, profile.tokensFile || 'tokens.txt'), '词表文件')
  } else if (type === 'paraformer') {
    modelConfig.paraformer = {
      model: requiredFile(fileIn(directory, profile.modelFile || 'model.onnx'), '模型文件'),
    }
    modelConfig.tokens = requiredFile(fileIn(directory, profile.tokensFile || 'tokens.txt'), '词表文件')
  } else if (type === 'whisper') {
    const tail = Number.parseInt(profile.tailPaddings, 10)
    modelConfig.whisper = {
      encoder: requiredFile(fileIn(directory, profile.encoderFile || 'encoder.onnx'), 'Encoder 文件'),
      decoder: requiredFile(fileIn(directory, profile.decoderFile || 'decoder.onnx'), 'Decoder 文件'),
      language: profile.language || 'zh',
      task: profile.task === 'translate' ? 'translate' : 'transcribe',
      tailPaddings: Number.isFinite(tail) ? Math.max(-1, Math.min(5000, tail)) : 1000,
    }
  } else if (type === 'transducer') {
    modelConfig.transducer = {
      encoder: requiredFile(fileIn(directory, profile.encoderFile || 'encoder.onnx'), 'Encoder 文件'),
      decoder: requiredFile(fileIn(directory, profile.decoderFile || 'decoder.onnx'), 'Decoder 文件'),
      joiner: requiredFile(fileIn(directory, profile.joinerFile || 'joiner.onnx'), 'Joiner 文件'),
    }
    modelConfig.tokens = requiredFile(fileIn(directory, profile.tokensFile || 'tokens.txt'), '词表文件')
  } else throw Error('不支持的本地 ASR 模型类型：' + String(type))
  return common
}

async function recognize(samples, profile) {
  if (!(samples instanceof Float32Array) || samples.length > 16000 * 40 || samples.length < 1600)
    throw Error('音频应为 0.1 至 40 秒的单声道 16 kHz 分段')
  const config = buildRecognizerConfig(profile),
    key = JSON.stringify(config)
  let recognizer = recognizers.get(key)
  if (!recognizer) {
    const { OfflineRecognizer } = require(path.join(runtime, 'node_modules', 'sherpa-onnx-node'))
    recognizer = new OfflineRecognizer(config)
    recognizers.set(key, recognizer)
  }
  const stream = recognizer.createStream()
  // Copy into a native-owned buffer. Electron renderer buffers cannot be kept by a native addon.
  stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(samples) })
  const result = await recognizer.decodeAsync(stream)
  return (result.text || '').replace(/<\|[^>]*?\|>/g, '').trim()
}
module.exports = { recognize, buildRecognizerConfig }
if (process.parentPort)
  process.parentPort.on('message', async ({ data: { id, samples, onlySpeaker, group, local } }) => {
    try {
      const text = onlySpeaker ? '' : await recognize(samples, local)
      let vector = []
      if (group)
        try {
          vector = require('./speaker.cjs').embed(samples)
        } catch {}
      process.parentPort.postMessage({ id, value: { text, vector } })
    } catch (e) {
      process.parentPort.postMessage({ id, error: e.message })
    }
  })
