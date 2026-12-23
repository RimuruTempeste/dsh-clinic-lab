'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { embed, createCluster } = require('../plugin/lib/speaker.cjs')

test('空输入、静音、恒定值、过短、非有限声音均不分组', () => {
  for (const value of [
    null,
    [],
    new Float32Array(1000),
    new Float32Array(32000),
    new Float32Array(32000).fill(0.15),
    new Float32Array(32000).fill(NaN),
  ]) {
    assert.equal(embed(value), null)
  }
})
test('不确定片段不初始化或改变说话人', () => {
  const c = createCluster()
  for (const x of [undefined, null, [], [0, 0], [Infinity, 0], [3, NaN], [1, '1']]) {
    assert.equal(c.assign(x), '未区分')
  }
  assert.equal(c.assign([5, 0, 0]), '说话人1')
  assert.equal(c.assign([1, 2, 0]), '未区分')
  assert.equal(c.assign([0, 2, 0]), '说话人2')
  assert.equal(c.assign([0, 0]), '未区分')
  assert.equal(c.assign([1, 1, 0]), '未区分')
  assert.equal(c.assign([0, 0, 1]), '未区分')
  assert.equal(c.assign([10, 0.5, 0]), '说话人1')
  assert.equal(c.assign([0, 5, 0]), '说话人2')
})
test('每次接诊从头分组，标签不代表角色', () => {
  const a = createCluster(),
    b = createCluster()
  const x = [1, 0],
    y = [0, 1]
  assert.equal(a.assign(x), '说话人1')
  assert.equal(a.assign(y), '说话人2')
  assert.equal(b.assign(y), '说话人1')
  assert.equal(b.assign(x), '说话人2')
})

// 本地集成测试。需要已装 CAM++、中文系统合成声音和 ffmpeg，不读取真人录音。
// CLINICLAB_TTS_TEST=1 node --test tests/speaker.test.cjs
const enabled = process.platform === 'darwin' && process.env.CLINICLAB_TTS_TEST === '1'
test('可选集成测试，两个中文合成声交替分段', { skip: enabled ? false : '按需在 macOS 上启用' }, (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cliniclab-tts-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const voices = ['Tingting', 'Eddy (Chinese (China mainland))']
  const texts = [
    '您看东西不清楚有多长时间了？',
    '两只眼睛视物不清大约三个半月。',
    '以前的身体怎么样，有没有药物过敏史？',
    '我以前身体挺好的，没有药物过敏史。',
  ]
  const c = createCluster()
  texts.forEach((line, i) => {
    const file = path.join(temp, 'tts-' + i + '.aiff')
    execFileSync('/usr/bin/say', ['-v', voices[i % 2], '-o', file, line], { timeout: 15000 })
    const raw = execFileSync(
      'ffmpeg',
      ['-loglevel', 'error', '-i', file, '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'],
      { timeout: 5000 },
    )
    const vector = embed(new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4))
    assert.ok(Array.isArray(vector))
    assert.equal(vector.length, 192)
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-6)
    assert.equal(c.assign(vector), '说话人' + ((i % 2) + 1))
  })
})
