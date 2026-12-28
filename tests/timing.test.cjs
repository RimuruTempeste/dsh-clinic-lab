'use strict'

// Owner F：契约 §4 拟人写入时间参数与 planTiming 估算单测（Owner C 实现）。
// C 尚未落地 TIMING/planTiming 时，本文件清晰失败（assert 消息指明待办），不抛 TypeError 崩溃。
const test = require('node:test')
const assert = require('node:assert/strict')
const controls = require('../plugin/lib/controls.cjs')

const EXPECTED_TIMING = {
  scrollPauseMin: 80,
  scrollPauseMax: 180,
  preTypeMin: 80,
  preTypeMax: 180,
  postTypeMin: 80,
  postTypeMax: 180,
  chunkMin: 1,
  chunkMax: 3,
  keyDelayMin: 20,
  keyDelayMax: 35,
  punctuationPauseMin: 50,
  punctuationPauseMax: 120,
  fieldGapMin: 120,
  fieldGapMax: 220,
  highlightMs: 500,
  staleInputMs: 1000,
  yieldWaitMin: 500,
  yieldWaitMax: 800,
  totalBudgetMs: 8000,
  typicalMinMs: 3000,
  typicalMaxMs: 7000,
  fastChunkMs: 50,
}

test('TIMING 各字段与契约 §4 一致（毫秒）', () => {
  const TIMING = controls.TIMING
  assert.ok(TIMING && typeof TIMING === 'object', 'controls.cjs 尚未导出 TIMING（Owner C 待落地契约 §4）')
  for (const [key, value] of Object.entries(EXPECTED_TIMING)) {
    assert.equal(TIMING[key], value, `TIMING.${key} 应为契约值 ${value}`)
  }
  // 范围关系自洽
  for (const base of ['scrollPause', 'preType', 'postType', 'punctuationPause', 'fieldGap', 'yieldWait']) {
    assert.ok(TIMING[base + 'Min'] <= TIMING[base + 'Max'], base + ' min/max 顺序错误')
  }
  assert.ok(TIMING.chunkMin <= TIMING.chunkMax)
  assert.ok(TIMING.typicalMinMs < TIMING.typicalMaxMs <= TIMING.totalBudgetMs)
})

function planMs(input, mode) {
  const planTiming = controls.planTiming
  assert.equal(typeof planTiming, 'function', 'controls.cjs 尚未导出 planTiming(text, mode)（Owner C 待落地契约 §4.9）')
  const candidates = []
  try {
    candidates.push(planTiming(input, mode))
  } catch (e) {
    candidates.push({ __error: e })
  }
  if (Array.isArray(input)) {
    try {
      candidates.push(planTiming(input, mode))
    } catch (e) {
      candidates.push({ __error: e })
    }
  }
  for (const r of candidates) {
    if (!r || r.__error) continue
    const ms =
      typeof r === 'number'
        ? r
        : r.totalMs ?? r.total ?? r.ms ?? r.durationMs ?? r.estimateMs ?? r.budgetMs
    if (Number.isFinite(ms)) return { ms, raw: r }
  }
  const detail = candidates.map((c) => (c && c.__error ? c.__error.message : JSON.stringify(c))).join(' | ')
  throw new Error('planTiming 返回值无法识别为毫秒数（支持 number 或 {totalMs|total|ms|durationMs}）：' + detail)
}

// 构造约 n 个汉字、带标点的一栏文本（标点另计，贴近真实病历）。
function makeBar(n) {
  const base = '右眼疼痛畏光流泪视物模糊左眼胀'
  let s = ''
  while (s.length < n) s += base
  s = s.slice(0, n)
  return s.replace(/(.{10})/g, '$1，').replace(/，$/, '。')
}
// 契约按“栏”估算：字符串按一栏，字符串数组按多栏；6 栏必须传数组。
const sixBars = (perBar) => Array.from({ length: 6 }, () => makeBar(perBar))

test('planTiming 典型 6 栏×20–60 字总耗时落在 3000–7000ms', () => {
  for (const perBar of [20, 40, 60]) {
    const bars = sixBars(perBar)
    const { ms, raw } = planMs(bars)
    assert.equal(raw.fields, 6, '应按 6 个栏位估算')
    assert.ok(ms >= 3000 && ms <= 7000, `6 栏×${perBar} 字估算 ${ms}ms 超出 3000–7000ms`)
  }
})

test('planTiming 总字数 >300 自动提速且估算上限 8000ms', () => {
  for (const perBar of [60, 80]) {
    const bars = sixBars(perBar)
    const chars = bars.join('').replace(/[，。]/g, '').length
    assert.ok(chars > 300, `6 栏×${perBar} 字应 >300，实际 ${chars}`)
    const { ms, raw } = planMs(bars)
    assert.equal(raw.adaptive, true, '>300 字应进入 adaptive 压缩模式')
    assert.ok(ms >= 3000, `估算 ${ms}ms 异常偏低`)
    assert.ok(ms <= 8000, `>300 字估算 ${ms}ms 超过契约上限 8000ms`)
  }
})

test('fast 模式（快速写入/减弱动态效果）生效：每 50ms 提交 1–3 字小段且不超预算', () => {
  const bars = sixBars(40)
  const byMode = controls.planTiming(bars, 'fast')
  assert.equal(byMode.fast, true, "mode='fast' 应置 fast=true")
  assert.equal(byMode.mode, 'fast')
  const byOption = controls.planTiming(bars, undefined, { fast: true })
  assert.equal(byOption.fast, true, 'options.fast=true 应生效')
  const byReduced = controls.planTiming(bars, undefined, { reducedMotion: true })
  assert.equal(byReduced.fast, true, 'prefers-reduced-motion 应映射 fast')
  // 契约 §4.6：快速模式每 50ms 提交 1–3 字的小段。
  for (const field of byMode.schedule) {
    for (const chunk of field.chunks || []) {
      assert.ok(chunk.delayMs <= controls.TIMING.fastChunkMs, `fast 块间隔 ${chunk.delayMs}ms 应 ≤50ms`)
      assert.ok(Array.from(chunk.text).length <= 3, 'fast 每段不得超过 3 字')
    }
  }
  assert.ok(byMode.totalMs <= 8000, `fast 估算 ${byMode.totalMs}ms 超过 8000ms`)
})

test('标点/分句停顿被计入估算（标点停顿常量存在且估算随标点增加）', () => {
  const TIMING = controls.TIMING
  assert.ok(TIMING && TIMING.punctuationPauseMin >= 50 && TIMING.punctuationPauseMax <= 120)
  const plain = '右眼疼痛畏光流泪视物模糊左眼胀'.repeat(8).slice(0, 120)
  const punctuated = plain.replace(/(.{10})/g, '$1，').replace(/，$/, '。')
  const a = planMs(plain).ms
  const b = planMs(punctuated).ms
  assert.ok(b >= a, `带标点估算 ${b}ms 不应低于无标点 ${a}ms（标点停顿未建模？）`)
})

test('Esc 停止粒度：循环内等待切片不超过 200ms（planTiming 给出切片时逐片校验）', () => {
  const TIMING = controls.TIMING
  assert.ok(TIMING, 'TIMING 未导出')
  // 块间按键间隔与标点停顿是写入循环内的等待切片，必须 ≤200ms，才能保证 Esc 200ms 内可见停止。
  assert.ok(TIMING.keyDelayMax <= 200, 'keyDelayMax 超过 200ms')
  assert.ok(TIMING.punctuationPauseMax <= 200, 'punctuationPauseMax 超过 200ms')
  assert.ok(TIMING.scrollPauseMax <= 200, 'scrollPauseMax 超过 200ms')
  assert.ok(TIMING.preTypeMax <= 200 && TIMING.postTypeMax <= 200)
  // fieldGap 为栏间等待（契约 120–220ms），实现上必须切成 ≤200ms 小片并在片间检查 stop。
  assert.equal(TIMING.fieldGapMax, 220)
  const { raw } = planMs(sixBars(40))
  const waits = []
  // 现行 planTiming 结构：schedule[].{headMs,tailMs,scrollMs,chunks[].delayMs}
  for (const field of raw?.schedule || []) {
    for (const key of ['headMs', 'tailMs', 'scrollMs', 'gapMs']) {
      if (Number.isFinite(field?.[key])) waits.push(field[key])
    }
    for (const chunk of field?.chunks || []) {
      if (Number.isFinite(chunk?.delayMs)) waits.push(chunk.delayMs)
    }
  }
  assert.ok(waits.length > 0, 'planTiming 未给出可检查的等待切片（schedule[].chunks[].delayMs）')
  for (const w of waits) assert.ok(w <= 200, `存在 ${w}ms 等待切片，Esc 无法在 200ms 内停止`)
  // 真实停止延迟由 write-safety.test.cjs 的 cancel() 行为测试兜底（实测约 50ms）。
})
