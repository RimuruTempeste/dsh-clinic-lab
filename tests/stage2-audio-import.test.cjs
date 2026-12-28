'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../plugin/lib/audio-import.cjs')

test('阶段二导入常量与人话错误：200MB / 3 小时边界与解码失败话术', () => {
  assert.equal(C.SAMPLE_RATE, 16000)
  assert.equal(C.MAX_BYTES, 200 * 1024 * 1024)
  assert.equal(C.MAX_SECONDS, 180 * 60)
  assert.deepEqual(JSON.parse(JSON.stringify(C.decodeFailureCopy())), {
    text: '这段录音打不开，可以换成 m4a、mp3 或 wav 再试',
    action: '换一个文件',
  })
  assert.equal(C.validateImportFile({ size: C.MAX_BYTES, duration: C.MAX_SECONDS }).ok, true)
  const big = C.validateImportFile({ size: C.MAX_BYTES + 1 })
  assert.equal(big.ok, false)
  assert.match(big.text, /200 MB/)
  assert.equal(big.action, '换一个文件')
  const long = C.validateImportFile({ size: 100, duration: C.MAX_SECONDS + 0.1 })
  assert.equal(long.ok, false)
  assert.match(long.text, /3 小时/)
  assert.equal(long.action, '换一个文件')
})

test('立体声按左右声道平均混单声道，不丢右声道；空声道报人话', () => {
  const mono = C.mixToMono([new Float32Array([1, 0, -1]), new Float32Array([0, 1, -1])])
  assert.deepEqual(Array.from(mono), [0.5, 0.5, -1])
  // 右声道有声音、左声道全 0 时仍能保留信息。
  const rightOnly = C.mixToMono([new Float32Array([0, 0]), new Float32Array([0.4, -0.4])])
  assert.ok(Math.abs(rightOnly[0] - 0.2) < 1e-6)
  assert.throws(() => C.mixToMono([]), /没有可用的声音数据/)
})

function tone(seconds, { rate = 16000, amp = 0.2, freq = 440 } = {}) {
  const out = new Float32Array(Math.round(seconds * rate))
  for (let i = 0; i < out.length; i++) out[i] = Math.sin((2 * Math.PI * freq * i) / rate) * amp
  return out
}

function silence(seconds, rate = 16000) {
  return new Float32Array(Math.round(seconds * rate))
}

test('流式 VAD：跳过静音、按停顿切出两段，并保留语音时间范围', () => {
  const samples = new Float32Array(16000 * 7)
  samples.set(tone(1.4), Math.round(16000 * 1.2))
  samples.set(tone(1.1), Math.round(16000 * 4.2))
  const segments = C.scanVoiceSegments(samples, { sampleRate: 16000, chunkSeconds: 2 })
  assert.equal(segments.length, 2)
  assert.ok(segments[0].start < 1.4 && segments[0].end > 2.5)
  assert.ok(segments[1].start < 4.4 && segments[1].end > 5.2)
  assert.equal(C.scanVoiceSegments(silence(3)).length, 0)
})

test('连续长语音在 0.1–40 秒限制内切开，不产生超长段', () => {
  const samples = tone(95)
  const segments = C.scanVoiceSegments(samples, { sampleRate: 16000, chunkSeconds: 4 })
  assert.ok(segments.length >= 3, '95 秒连续语音应至少切成 3 段')
  for (const seg of segments) {
    const duration = (seg.endSample - seg.startSample) / 16000
    assert.ok(duration >= 0.1 && duration <= 40.0001, '段长越界：' + duration)
  }
  const covered = segments.reduce((sum, seg) => sum + (seg.endSample - seg.startSample), 0)
  assert.ok(covered >= samples.length * 0.9, '长语音不能丢段：' + covered)
})

test('幻觉与重复 n-gram 过滤，混合句只删幻觉句', () => {
  for (const bad of [
    '谢谢观看',
    '请不吝点赞订阅',
    '请不吝点赞订阅，转发打赏支持明镜与点点栏目',
    '字幕由志愿者提供',
    '好的好的好的好的',
  ]) {
    assert.equal(C.cleanTranscriptText(bad), '', bad)
    assert.equal(C.isHallucination(bad), true, bad)
  }
  assert.equal(C.cleanTranscriptText('  '), '')
  assert.equal(C.cleanTranscriptText('左眼红了三天。谢谢观看'), '左眼红了三天。')
  assert.equal(C.isHallucination('左眼红了三天。'), false)
  assert.equal(C.cleanTranscriptText('眼压 16 mmHg。'), '眼压 16 mmHg。')
})

test('进度文案与并发数：本机 3、厂商接口 2', () => {
  assert.equal(C.formatProgress(200, 1125), '正在听写 03:20 / 18:45')
  assert.equal(C.formatProgress(9999, 1125), '正在听写 18:45 / 18:45')
  assert.equal(C.concurrencyFor('api'), 2)
  assert.equal(C.concurrencyFor('local'), 3)
  assert.equal(C.concurrencyFor('dsh'), 3)
})

test('并行工作池按输入序号回填结果、限制并发，取消后不取新任务', async () => {
  const delays = [35, 5, 20, 5, 15, 5]
  let active = 0
  let maxActive = 0
  const seen = []
  const { results, errors } = await C.runPool(
    delays,
    async (delay, index) => {
      active++
      maxActive = Math.max(maxActive, active)
      seen.push(index)
      await new Promise((resolve) => setTimeout(resolve, delay))
      active--
      return 'r' + index
    },
    { concurrency: 3 },
  )
  assert.deepEqual(Array.from(results), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5'])
  assert.equal(errors.filter(Boolean).length, 0)
  assert.ok(maxActive <= 3 && maxActive >= 2)
  assert.equal(seen.length, 6)

  let stop = false
  const stopped = await C.runPool(
    [1, 2, 3, 4],
    async (n) => {
      if (n === 2) stop = true
      return n
    },
    { concurrency: 1, shouldStop: () => stop },
  )
  assert.deepEqual(Array.from(stopped.results.slice(0, 2)), [1, 2])
})