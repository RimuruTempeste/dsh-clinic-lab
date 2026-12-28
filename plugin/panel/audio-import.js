/* 真实录音导入的纯函数：浏览器与 Node 测试共用同一份实现。 */
;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module && module.exports) module.exports = api
  if (root) root.ClinicAudioImport = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const MAX_BYTES = 200 * 1024 * 1024
  const MAX_SECONDS = 180 * 60
  const SEGMENT_MIN_SECONDS = 0.1
  const SEGMENT_MAX_SECONDS = 40
  const HARD_MAX_SECONDS = 38
  const SAMPLE_RATE = 16000

  function decodeFailureCopy() {
    return {
      text: '这段录音打不开，可以换成 m4a、mp3 或 wav 再试',
      action: '换一个文件',
    }
  }

  function validateImportFile({ size = 0, duration = 0 } = {}) {
    if (Number(size) > MAX_BYTES)
      return { ok: false, text: '这段录音超过 200 MB，可以剪短后再试', action: '换一个文件' }
    if (Number(duration) > MAX_SECONDS)
      return { ok: false, text: '这段录音超过 3 小时，可以剪短后再试', action: '换一个文件' }
    return { ok: true, text: '', action: '' }
  }

  // 把解码后的所有声道逐样本平均成单声道；严禁只取左声道。
  function mixToMono(channels) {
    if (!Array.isArray(channels) || !channels.length) throw Error('没有可用的声音数据。')
    const length = channels[0]?.length || 0
    if (!length) return new Float32Array(0)
    if (channels.length === 1) return Float32Array.from(channels[0])
    const out = new Float32Array(length)
    const count = channels.length
    for (let c = 0; c < count; c++) {
      const data = channels[c]
      const n = Math.min(length, data.length)
      for (let i = 0; i < n; i++) out[i] += data[i] / count
    }
    return out
  }

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

  function rmsOf(samples, start, end) {
    let sum = 0
    for (let i = start; i < end; i++) {
      const v = samples[i]
      sum += v * v
    }
    return Math.sqrt(sum / Math.max(1, end - start))
  }

  function noisePercentile(history, ratio) {
    if (!history.length) return 0
    const sorted = history.slice().sort((a, b) => a - b)
    const index = clamp(Math.floor((sorted.length - 1) * ratio), 0, sorted.length - 1)
    return sorted[index]
  }

  // 流式 VAD 扫描器：只记录样本下标区间，不复制整段长录音。
  function createVadScanner(options = {}) {
    const sampleRate = Number(options.sampleRate) > 0 ? Number(options.sampleRate) : SAMPLE_RATE
    const frameMs = Number(options.frameMs) > 0 ? Number(options.frameMs) : 20
    const frameSize = Math.max(16, Math.round((sampleRate * frameMs) / 1000))
    const minThreshold = Number.isFinite(options.minThreshold) ? options.minThreshold : 0.008
    const hardThreshold = Number.isFinite(options.hardThreshold) ? options.hardThreshold : 0.045
    const noiseRatio = Number.isFinite(options.noiseRatio) ? options.noiseRatio : 2.5
    const noiseCap = Number.isFinite(options.noiseCap) ? options.noiseCap : 0.05
    const silenceFramesNeeded = Math.max(1, Math.round(((options.silenceSeconds ?? 0.55) * 1000) / frameMs))
    const minVoiceFrames = Math.max(1, Math.round(((options.minVoiceSeconds ?? SEGMENT_MIN_SECONDS) * 1000) / frameMs))
    const maxSeconds = clamp(
      Number(options.maxSeconds) > 0 ? Number(options.maxSeconds) : HARD_MAX_SECONDS,
      SEGMENT_MIN_SECONDS,
      SEGMENT_MAX_SECONDS,
    )
    const preRollFrames = Math.max(0, Math.round(((options.preRollSeconds ?? 0.2) * 1000) / frameMs))
    const postRollSamples = Math.max(0, Math.round((options.postRollSeconds ?? 0.2) * sampleRate))
    const warmFrames = Math.max(1, Math.round(12))

    let buffer = new Float32Array(0)
    let bufferStart = 0
    let nextOffset = null
    let history = []
    let preRoll = []
    let active = false
    let segStart = 0
    let lastVoiceEnd = 0
    let voiceFrames = 0
    let silenceFrames = 0

    function emit(endSample, out) {
      if (!active) return
      const end = Math.min(endSample, nextOffset ?? endSample)
      const duration = (end - segStart) / sampleRate
      if (voiceFrames >= minVoiceFrames && duration >= SEGMENT_MIN_SECONDS) {
        out.push({
          startSample: Math.max(0, segStart),
          endSample: Math.max(segStart + 1, end),
          start: Math.max(0, segStart) / sampleRate,
          end: Math.max(segStart + 1, end) / sampleRate,
        })
      }
    }

    function resetSegment() {
      active = false
      voiceFrames = 0
      silenceFrames = 0
    }

    function processFrame(samples, start, end) {
      const out = []
      const rms = rmsOf(samples, start, end)
      const frameStartAbs = start + bufferStart
      const frameEndAbs = end + bufferStart
      const warm = history.length < warmFrames
      history.push(rms)
      if (history.length > 50) history.shift()
      const threshold = warm
        ? hardThreshold
        : Math.max(minThreshold, Math.min(noiseCap, noisePercentile(history, 0.2)) * noiseRatio)
      const voiced = rms >= threshold

      if (voiced) {
        if (!active) {
          active = true
          segStart = preRoll.length ? preRoll[0] : frameStartAbs
          voiceFrames = 1
          silenceFrames = 0
        } else {
          voiceFrames++
          silenceFrames = 0
        }
        lastVoiceEnd = frameEndAbs
      } else if (active) {
        silenceFrames++
        if (silenceFrames >= silenceFramesNeeded) {
          emit(lastVoiceEnd + postRollSamples, out)
          resetSegment()
        }
      }

      if (preRollFrames > 0) {
        preRoll.push(frameStartAbs)
        while (preRoll.length > preRollFrames) preRoll.shift()
      }

      if (active && (frameEndAbs - segStart) / sampleRate >= maxSeconds) {
        emit(frameEndAbs, out)
        resetSegment()
        // 这一帧的尾部已经属于上一段；强切后不能再把同一段尾部当作下一段的预卷。
        preRoll = []
      }
      return out
    }

    function push(chunk, absoluteOffset) {
      if (!(chunk && chunk.length)) return []
      if (nextOffset === null) nextOffset = Number.isFinite(absoluteOffset) ? Math.max(0, absoluteOffset) : 0
      let data = chunk
      let base
      if (buffer.length) {
        data = new Float32Array(buffer.length + chunk.length)
        data.set(buffer, 0)
        data.set(chunk, buffer.length)
        base = bufferStart
      } else {
        base = Number.isFinite(absoluteOffset) ? Math.max(0, absoluteOffset) : nextOffset
      }
      bufferStart = base
      nextOffset = base + data.length
      const out = []
      let index = 0
      while (data.length - index >= frameSize) {
        const parts = processFrame(data, index, index + frameSize)
        if (parts.length) out.push(...parts)
        index += frameSize
      }
      buffer = index < data.length ? data.slice(index) : new Float32Array(0)
      bufferStart = base + data.length - buffer.length
      return out
    }

    function flush(totalLength) {
      const out = []
      if (active) {
        const endLimit = Number.isFinite(totalLength) ? totalLength : nextOffset ?? lastVoiceEnd
        emit(Math.min(endLimit, Math.max(lastVoiceEnd, segStart + 1)), out)
      }
      resetSegment()
      buffer = new Float32Array(0)
      bufferStart = 0
      nextOffset = null
      history = []
      preRoll = []
      return out
    }

    return { push, flush }
  }

  function scanVoiceSegments(samples, options = {}) {
    const scanner = createVadScanner(options)
    const out = []
    const step = Math.max(1, Math.round((options.chunkSeconds ?? 5) * (options.sampleRate || SAMPLE_RATE)))
    for (let i = 0; i < samples.length; i += step)
      out.push(...scanner.push(samples.subarray(i, Math.min(samples.length, i + step)), i))
    out.push(...scanner.flush(samples.length))
    return out
  }

  const HALLUCINATION_PATTERNS = [
    /^(?:谢谢|感谢|多谢)(?:大家|各位)?(?:观看|收看|收听|欣赏)$/,
    /^(?:请|欢迎)?(?:不吝)?(?:点赞|订阅|关注|转发|收藏|打赏)(?:和|、|及)?(?:订阅|转发|分享|点赞)?(?:支持)?(?:一下)?(?:吧|哦|谢谢)?$/,
    /^请不吝点赞订阅(?:转发打赏支持明镜与点点栏目)?$/,
    /^字幕(?:由|制作|翻译|志愿者|提供|by)/i,
    /^(?:字幕|翻译)(?:由|：|:)/,
    /^amara(?:\.org)?.*$/i,
    /^(?:thanks?|thank you)(?: for)? watching.*$/i,
    /^(?:订阅|关注)(?:我的|本)?频道(?:吧|谢谢)?$/,
    /^记得(?:点赞|订阅|关注|一键三连)(?:哦|吧|谢谢)?$/,
    /^一键三连(?:感谢支持)?$/,
  ]

  function squashForCheck(text) {
    return String(text || '')
      .normalize('NFKC')
      .replace(/[\s，,。.！!？?；;：:、"'“”‘’（）()【】\[\]《》<>—\-_~～·…]/g, '')
      .toLowerCase()
  }

  const FILLER_UNITS = ['谢谢观看', '感谢观看', '请不吝点赞订阅', '谢谢大家', '好的', '好吧', '谢谢', '订阅', '点赞', '嗯']
  function repeatedUnit(text) {
    const s = squashForCheck(text)
    if (s.length < 4) return false
    const max = Math.min(16, Math.floor(s.length / 3))
    for (let size = 1; size <= max; size++) {
      if (s.length % size !== 0) continue
      const unit = s.slice(0, size)
      let repeated = true
      for (let i = size; i < s.length; i += size)
        if (s.slice(i, i + size) !== unit) {
          repeated = false
          break
        }
      if (repeated) return true
    }
    return false
  }

  function isFillerRepeat(text) {
    const s = squashForCheck(text)
    if (!s) return false
    for (const unit of FILLER_UNITS) {
      if (s.length < unit.length * 3 || s.length % unit.length !== 0) continue
      if (unit.repeat(s.length / unit.length) === s) return true
    }
    return false
  }

  function splitSentences(text) {
    return String(text || '')
      .split(/(?<=[。！？!?；;\n])/)
      .map((part) => part.trim())
      .filter(Boolean)
  }

  function isHallucinationSentence(sentence) {
    const plain = squashForCheck(sentence)
    if (!plain) return true
    if (isFillerRepeat(sentence)) return true
    return HALLUCINATION_PATTERNS.some((re) => re.test(plain) || re.test(String(sentence).trim()))
  }

  function cleanTranscriptText(text) {
    const raw = String(text ?? '')
      .replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!raw) return ''
    const full = squashForCheck(raw)
    if (!full) return ''
    if (HALLUCINATION_PATTERNS.some((re) => re.test(full)) || isFillerRepeat(raw)) return ''
    // 按句、逗号等分隔逐段过滤；常见幻觉变体「谢谢观看，请不吝点赞订阅」
    // 即使没有句号也能整段剔除，混合在真实主诉后的幻觉不会带走真实内容。
    const pieces = raw.split(/([，,。！？!?；;\n]+)/)
    let out = ''
    let previousKept = ''
    for (let i = 0; i < pieces.length; i += 2) {
      const clause = pieces[i] || ''
      const delimiter = pieces[i + 1] || ''
      const plain = squashForCheck(clause)
      if (!plain || isHallucinationSentence(clause)) {
        out = out.replace(/[\s，,；;\n]+$/u, '')
        continue
      }
      // 患者真实的重复主诉只保留一遍，不能因为 ASR 重复输出就把症状整段删掉。
      if (plain === previousKept) {
        out = out.replace(/[\s，,；;\n]+$/u, '')
        continue
      }
      previousKept = plain
      out += clause + delimiter
    }
    return out.replace(/\s+/g, ' ').trim()
  }

  function isHallucination(text) {
    const raw = String(text ?? '').trim()
    return !!raw && cleanTranscriptText(raw) === ''
  }

  const pad = (n) => String(n).padStart(2, '0')
  function clockText(value) {
    const seconds = Math.max(0, Math.floor(Number(value) || 0))
    return pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60)
  }

  function formatProgress(elapsed, total) {
    const e = Math.max(0, Math.min(Number(elapsed) || 0, Number(total) || 0))
    return '正在听写 ' + clockText(e) + ' / ' + clockText(total)
  }

  async function runPool(items, worker, options = {}) {
    const list = Array.isArray(items) ? items : []
    const concurrency = clamp(Math.floor(Number(options.concurrency) || 2), 1, Math.max(1, Math.min(4, list.length || 1)))
    const results = new Array(list.length)
    const errors = new Array(list.length)
    let next = 0
    const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false
    async function lane() {
      while (true) {
        if (shouldStop()) return
        const index = next++
        if (index >= list.length) return
        try {
          results[index] = await worker(list[index], index)
        } catch (error) {
          errors[index] = error
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, () => lane()))
    return { results, errors }
  }

  function concurrencyFor(mode) {
    return mode === 'api' ? 2 : 3
  }

  return {
    MAX_BYTES,
    MAX_SECONDS,
    SEGMENT_MIN_SECONDS,
    SEGMENT_MAX_SECONDS,
    SAMPLE_RATE,
    decodeFailureCopy,
    validateImportFile,
    mixToMono,
    createVadScanner,
    scanVoiceSegments,
    cleanTranscriptText,
    isHallucination,
    formatProgress,
    clockText,
    runPool,
    concurrencyFor,
  }
})
