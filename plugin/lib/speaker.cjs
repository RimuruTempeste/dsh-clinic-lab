'use strict'

// CAM++ 中文说话人向量。仅分组本次接诊的单人语音片段，不推断医患身份。
// 源模型 https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common
// 上游模型卡标注 Apache-2.0。sherpa-onnx 转换版的 URL 和摘要见 runtime/speaker.json。
const path = require('node:path')
const { runtime } = require('../../runtime/paths.cjs')
const { matches } = require('../../runtime/models.cjs')
const asset = require('../../runtime/speaker.json')
const rate = 16000
const unknown = '未区分'
let extractor

function normalize(vector) {
  if (
    (!Array.isArray(vector) && !(vector instanceof Float32Array)) ||
    vector.length < 2 ||
    vector.length > 4096
  )
    return null
  let ss = 0
  for (const x of vector) {
    if (!Number.isFinite(x)) return null
    ss += x * x
  }
  if (!Number.isFinite(ss) || ss < 1e-12) return null
  const norm = Math.sqrt(ss)
  return Array.from(vector, (x) => x / norm)
}

function enoughAudio(samples) {
  if (!(samples instanceof Float32Array) || samples.length < rate * 1.2 || samples.length > rate * 40)
    return false
  // 排除静音、恒定值及过短片段。调用方仍需先做语音活动检测。
  let active = 0
  const frame = 320
  for (let p = 0; p + frame <= samples.length; p += frame) {
    let sum = 0,
      power = 0
    for (let k = p; k < p + frame; k++) {
      const x = samples[k]
      if (!Number.isFinite(x)) return false
      sum += x
      power += x * x
    }
    if (power / frame - (sum / frame) ** 2 > 0.002 ** 2) active++
  }
  return active >= 36 && active * frame >= samples.length * 0.2
}

function embed(samples) {
  if (!enoughAudio(samples)) return null
  try {
    if (!extractor) {
      const model = path.join(runtime, 'models', asset.name)
      if (!matches(model, asset)) return null
      const { SpeakerEmbeddingExtractor } = require(path.join(runtime, 'node_modules', 'sherpa-onnx-node'))
      extractor = new SpeakerEmbeddingExtractor({ model, provider: 'cpu', numThreads: 2, debug: 0 })
    }
    const stream = extractor.createStream()
    stream.acceptWaveform({ sampleRate: rate, samples: new Float32Array(samples) })
    stream.inputFinished()
    if (!extractor.isReady(stream)) return null
    // Electron 沙箱不允许把 native 管理的内存挂接到 V8。
    const vector = extractor.compute(stream, false)
    return vector && vector.length === extractor.dim ? normalize(vector) : null
  } catch {
    // 模型、运行库或输入异常不能阻断普通转写。
    return null
  }
}

function cosine(a, b) {
  return a.reduce((sum, x, i) => sum + x * b[i], 0)
}

function createCluster() {
  // 每次接诊新建。仅保留两个中心向量，不写磁盘，也不支持跨接诊匹配。
  const centers = []
  function assign(vector) {
    const v = normalize(vector)
    if (!v || (centers.length && centers[0].length !== v.length)) return unknown
    if (centers.length === 0) {
      centers.push(v)
      return '说话人1'
    }
    const a = cosine(centers[0], v)
    if (centers.length === 1 && a < 0.24) {
      centers.push(v)
      return '说话人2'
    }
    const b = centers.length === 2 ? cosine(centers[1], v) : -1
    const best = Math.max(a, b)
    // 双阈值和最小间隔只用于仿真实验，真实设备、噪声和人群需另行验证。
    // 只有一个参考声线时，不能用另一个中心排除相似声音，故更严格。
    if (best < (centers.length === 1 ? 0.75 : 0.6) || Math.abs(a - b) < 0.2) return unknown
    const index = a >= b ? 0 : 1
    if (best > 0.75) {
      const old = centers[index]
      centers[index] = normalize(old.map((x, i) => 0.86 * x + 0.14 * v[i])) || old
    }
    return '说话人' + (index + 1)
  }
  return { assign }
}

module.exports = { embed, createCluster }
