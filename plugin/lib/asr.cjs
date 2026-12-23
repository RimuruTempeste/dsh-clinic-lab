'use strict'
const { runtime } = require('../../runtime/paths.cjs'),
  path = require('node:path')
let recognizer
async function recognize(samples) {
  if (!(samples instanceof Float32Array) || samples.length > 16000 * 40 || samples.length < 1600)
    throw Error('音频应为 0.1 至 40 秒的单声道 16 kHz 分段')
  if (!recognizer) {
    const modelDir = path.join(runtime, 'models')
    for (const a of require('../../runtime/models.json'))
      if (!require('../../runtime/models.cjs').matches(path.join(modelDir, a.name), a))
        throw Error('请先运行随包的语音准备脚本，源码版运行 npm run setup')
    const { OfflineRecognizer } = require(path.join(runtime, 'node_modules', 'sherpa-onnx-node'))
    recognizer = new OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        senseVoice: {
          model: path.join(modelDir, 'model.int8.onnx'),
          language: 'zh',
          useInverseTextNormalization: 1,
        },
        tokens: path.join(modelDir, 'tokens.txt'),
        numThreads: 3,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    })
  }
  const stream = recognizer.createStream()
  // Copy into a native-owned buffer. Electron renderer buffers cannot be kept by a native addon.
  stream.acceptWaveform({ sampleRate: 16000, samples: new Float32Array(samples) })
  const result = await recognizer.decodeAsync(stream)
  return (result.text || '').replace(/<\|[^>]*?\|>/g, '').trim()
}
module.exports = { recognize }
if (process.parentPort)
  process.parentPort.on('message', async ({ data: { id, samples, onlySpeaker, group } }) => {
    try {
      const text = onlySpeaker ? '' : await recognize(samples)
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
