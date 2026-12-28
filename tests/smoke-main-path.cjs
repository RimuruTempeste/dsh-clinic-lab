'use strict'

// 真实 Electron 主路径冒烟：启动完整桌面端，自动打开仿真页，走「键入文字 → 整理 → 预览 → 写入 → 撤销 → Esc → 新接诊」。
// 用法：node tests/smoke-main-path.cjs
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const assert = require('node:assert/strict')
const runtime = require('../runtime/paths.cjs')
const isolated = require('./isolated-env.cjs')()

const FIELDS = ['chief', 'present', 'past', 'allergy', 'exam', 'tests']
const QUICK = [
  '患者：右眼疼痛伴视物模糊三天了，早上起来眼红流泪，看东西不清楚。',
  '患者：三天前开始右眼疼，昨天加重，伴流眼泪，没有外伤，点了左氧氟沙星眼药水。',
  '患者：以前有高血压五年，控制还可以，没有糖尿病，没做过眼部手术。',
  '患者：没有药物过敏，也没有食物过敏，打针吃药都没有不舒服。',
  '医生：查体右眼结膜充血，角膜透明，前房清，眼压右眼十六，左眼十八。',
  '医生：辅助检查结果，视力右眼零点六，左眼零点八，眼B超未见异常。',
].join('\n')
const LONG = {
  chief: '右眼疼痛伴视物模糊三天，晨起眼红流泪，看东西不清楚，没有外伤史。',
  present: '三天前开始右眼疼痛，晨起流泪眼红，昨天症状加重，看东西模糊，没有外伤史。',
  past: '以前有高血压五年，平时吃药控制还可以，没有糖尿病，也没有做过眼部手术。',
  allergy: '没有药物过敏史，也没有食物过敏史，打针吃药以后没有不舒服，没有输血史。',
  exam: '右眼结膜充血，角膜透明，前房清，瞳孔圆，眼压右眼十六，左眼十八毫米汞柱。',
  tests: '视力右眼零点六，左眼零点八，眼B超未见明显异常，OCT检查黄斑形态基本正常。',
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// 若真实键鼠碰巧触发“让位”，像医生一样点「继续」，并返回是否发生了让位。
async function resumeIfYielded(panel) {
  return panel.eval(`
    const banner = document.getElementById('stateBanner')
    if (!banner || banner.hidden) return false
    const text = document.getElementById('stateBannerText').textContent
    if (!/已让位/.test(text)) return false
    const btn = [...document.querySelectorAll('#stateBanner button')].find(b => /继续/.test(b.textContent))
    if (!btn) return false
    btn.click()
    return true
  `)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => {
          try {
            resolve(JSON.parse(body))
          } catch (error) {
            reject(error)
          }
        })
      })
      .on('error', reject)
  })
}
class CDP {
  constructor(url) {
    this.url = url
    this.id = 0
    this.waiting = new Map()
    this.events = []
  }
  async open() {
    this.ws = new WebSocket(this.url)
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve
      this.ws.onerror = () => reject(Error('CDP 连接失败：' + this.url))
    })
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (!msg.id) {
        if (msg.method === 'Runtime.exceptionThrown')
          this.events.push(msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'error')
        return
      }
      if (!this.waiting.has(msg.id)) return
      const { resolve, reject } = this.waiting.get(msg.id)
      this.waiting.delete(msg.id)
      if (msg.error) reject(Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }
  call(method, params = {}) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression) {
    const result = await this.call('Runtime.evaluate', {
      expression: `(async()=>{${expression}})()`,
      awaitPromise: true,
      returnByValue: true,
    })
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本异常')
    return result.result?.value
  }
  close() {
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(fn, timeout = 10000, label = '条件', interval = 40) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(interval)
  }
  throw Error('等待超时：' + label + (last instanceof Error ? '（' + last.message + '）' : ''))
}

async function main() {
  // 隔离数据目录，复制本机听写设置但关闭语言整理服务，避免冒烟触发外部请求。
  const realHome = path.join(process.env.LOCALAPPDATA || '', 'ClinicLab')
  let settings = {}
  try {
    settings = JSON.parse(fs.readFileSync(path.join(realHome, 'settings.json'), 'utf8'))
  } catch {
    settings = {}
  }
  settings.llm = { mode: 'api', profiles: [], activeProfileId: '' }
  fs.writeFileSync(path.join(isolated.home, 'settings.json'), JSON.stringify(settings, null, 2))

  const port = await freePort()
  const child = spawn(
    runtime.electron,
    ['--remote-debugging-port=' + port, '--remote-allow-origins=*', '--mute-audio', runtime.entry],
    { env: isolated.env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr += chunk.toString()))
  const clients = []
  try {
    let targets = []
    await waitFor(
      async () => {
        try {
          targets = await getJson(`http://127.0.0.1:${port}/json/list`)
          return targets.some((t) => t.url.includes('/panel/index.html')) && targets.some((t) => t.url.includes('/simulator/index.html'))
        } catch {
          return false
        }
      },
      20000,
      '浮窗与仿真页启动',
      120,
    )
    const panelTarget = targets.find((t) => t.url.includes('/panel/index.html'))
    const simTarget = targets.find((t) => t.url.includes('/simulator/index.html'))
    const panel = new CDP(panelTarget.webSocketDebuggerUrl)
    const sim = new CDP(simTarget.webSocketDebuggerUrl)
    await Promise.all([panel.open(), sim.open()])
    clients.push(panel, sim)
    await panel.call('Runtime.enable')
    await sim.call('Runtime.enable')

    await waitFor(
      async () =>
        (await panel.eval(`return document.querySelector('#shell')?.dataset.state === 'idle' && !!window.clinic`)) &&
        (await sim.eval(`return document.getElementById('patient')?.value === 'DEMO-001'`)),
      12000,
      '打开即待命并绑定 DEMO-001',
    )
    const initial = await panel.eval(`
      const visible = el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' }
      return {
        pid: document.getElementById('pid').textContent,
        state: document.getElementById('shell').dataset.state,
        buttons: [...document.querySelectorAll('button')].filter(b => visible(b) && !b.closest('header')).map(b => b.id || b.textContent.trim()),
        text: document.getElementById('shell').innerText,
      }
    `)
    assert.equal(initial.state, 'idle')
    assert.match(initial.pid, /模拟甲|DEMO-001/)
    assert.ok(initial.buttons.length <= 6, '首屏可见按钮超过 6 个：' + initial.buttons.join(','))
    const banned = /Agent|\bAI\b|助手|结构化|抽取|字段|校验|回填|快照|偏移|链路|降级|引擎|契约|会话|归档|审核|病例库|模型|置信度|prompt|token/i
    const cleaned = initial.text.replace(/仅限仿真资料/g, '')
    assert.equal(banned.test(cleaned), false, '主界面出现禁用词：' + (cleaned.match(banned) || [])[0])
    for (const term of ['选择窗口', '开始录音', '病历上预览', '确认填写', '撤销填写', '生成草稿', '文字纠错'])
      assert.equal(cleaned.includes(term), false, '主界面仍出现旧入口：' + term)
    console.log('1. 打开即待命：自动绑定', initial.pid, '；首屏可见按钮', initial.buttons.length, '个 →', initial.buttons.join(' / '))

    // 二级页面与弹层的医生可见文案同样做禁用词扫描（抽屉、帮助、设置、问诊原文、参考书）。
    const scanText = async (label, selector) => {
      const text = await panel.eval(`const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.innerText : ''`)
      assert.ok(text.trim().length > 0, label + ' 未渲染出内容')
      const cleaned = text.replace(/仅限仿真资料/g, '')
      const hit = cleaned.match(banned)
      assert.equal(hit, null, label + ' 出现禁用词：' + (hit || [])[0])
    }
    await panel.eval(`document.getElementById('more').click(); return true`)
    await scanText('更多抽屉', '#moreDrawer')
    await panel.eval(`document.getElementById('moreClose').click(); document.getElementById('help').click(); return true`)
    await waitFor(async () => await panel.eval(`return document.getElementById('modal').open && !!document.querySelector('.help-section')`), 3000, '帮助弹层打开')
    await scanText('使用帮助', '#modal')
    await panel.eval(`document.getElementById('dismiss').click(); document.getElementById('settings').click(); return true`)
    await waitFor(async () => await panel.eval(`return document.getElementById('modal').open && !!document.querySelector('.settings-tabs')`), 5000, '设置弹层打开')
    await scanText('设置', '#modal')
    await panel.eval(`document.getElementById('dismiss').click(); document.getElementById('more').click(); document.getElementById('moreNotes').click(); return true`)
    await waitFor(async () => await panel.eval(`return !document.getElementById('secondary').hidden && !document.getElementById('notes').hidden`), 3000, '问诊原文二级页打开')
    await scanText('问诊原文', '#secondary')
    await panel.eval(`document.getElementById('secondaryBack').click(); document.getElementById('more').click(); document.getElementById('moreBooks').click(); return true`)
    await waitFor(async () => await panel.eval(`return !document.getElementById('secondary').hidden && !document.getElementById('books').hidden`), 3000, '参考书二级页打开')
    await scanText('参考书', '#secondary')
    await panel.eval(`document.getElementById('secondaryBack').click(); return true`)
    console.log('1b. 二级页与弹层文案扫描通过：抽屉 / 使用帮助 / 设置 / 问诊原文 / 参考书')

    // 快捷文字输入 → 自动整理 → 自动预览
    await panel.eval(`
      document.getElementById('quickToggle').click()
      document.getElementById('quickInput').value = ${JSON.stringify(QUICK)}
      document.getElementById('quickExtract').click()
      return true
    `)
    await waitFor(
      async () => (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'ready',
      10000,
      '文字整理进入待写入',
    )
    await waitFor(
      async () => (await sim.eval(`return document.querySelectorAll('textarea.clinic-preview').length`)) === 6,
      3000,
      '仿真页自动绿色预览',
    )
    const uncertain = await panel.eval(`return document.querySelectorAll('#fields .is-uncertain').length`)
    assert.equal(uncertain, 0, '明确写了医生/患者角色的样例不应标黄')
    const preview = await sim.eval(`return [...document.querySelectorAll('textarea.clinic-preview')].map(x => ({id:x.id, ph:x.placeholder}))`)
    assert.equal(preview.length, 6)
    console.log('2. 结束整理后草稿自动出现，仿真页自动浅绿预览 6 栏，无“生成草稿/预览”点击')

    // 换成 6 栏 30–45 字文本，验证拟人写入节奏
    await panel.eval(`
      const values = ${JSON.stringify(LONG)}
      for (const [k, v] of Object.entries(values)) {
        const box = document.getElementById('draft-' + k)
        box.value = v
        box.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return true
    `)
    await waitFor(
      async () => (await panel.eval(`const b=document.getElementById('record'); return !b.disabled && /写入病历/.test(b.textContent)`)),
      3000,
      '写入病历按钮可用',
    )
    await sleep(400)
    const previewLong = await sim.eval(`return document.getElementById('chief').placeholder`)
    assert.ok(previewLong.startsWith('右眼疼痛'), '改草稿后预览未自动刷新：' + previewLong)

    const t0 = Date.now()
    await panel.eval(`document.getElementById('record').click(); return true`)
    let seenWriting = false
    let writtenAt = 0
    let sawPartial = false
    let minConcurrent = 99
    let firstObserved = ''
    let yieldPaused = 0
    let yieldStart = 0
    let yieldCount = 0
    const progressTexts = new Set()
    let finalState = ''
    for (let i = 0; i < 300; i++) {
      const p = await panel.eval(`return { state: document.getElementById('shell').dataset.state, text: document.getElementById('stateText').textContent }`)
      if (seenWriting && p.state !== 'writing') {
        finalState = p.state
        writtenAt = Date.now()
        break
      }
      if (p.state === 'writing') {
        seenWriting = true
        progressTexts.add(p.text)
        if (await resumeIfYielded(panel)) {
          yieldCount++
          if (!yieldStart) yieldStart = Date.now()
        } else if (yieldStart) {
          yieldPaused += Date.now() - yieldStart
          yieldStart = 0
        }
        const values = await sim.eval(`return Object.fromEntries(${JSON.stringify(FIELDS)}.map(k => [k, document.getElementById(k).value]))`)
        const nonEmpty = FIELDS.filter((k) => values[k]).length
        if (sawPartial) minConcurrent = Math.min(minConcurrent, nonEmpty)
        for (const k of FIELDS) {
          if (values[k] && values[k].length < LONG[k].length) {
            sawPartial = true
            if (!firstObserved) firstObserved = k + ':' + values[k].length + '/' + LONG[k].length
          }
        }
      }
      await sleep(40)
    }
    if (!finalState) console.log('write loop debug:', await panel.eval(`return { state: document.getElementById('shell').dataset.state, banner: document.getElementById('stateBanner').hidden ? '' : document.getElementById('stateBannerText').textContent, btn: document.getElementById('record').textContent, disabled: document.getElementById('record').disabled }`), panel.events.slice(-3))
    assert.equal(finalState, 'written', '写入未正常完成，最终状态 ' + finalState)
    const elapsed = writtenAt - t0 - yieldPaused
    if (yieldCount) console.log('  （本次真实键鼠触发让位 ' + yieldCount + ' 次，已自动点「继续」，耗时已扣除让位等待）')
    const finalValues = await sim.eval(`return Object.fromEntries(${JSON.stringify(FIELDS)}.map(k => [k, document.getElementById(k).value]))`)
    for (const k of FIELDS) assert.equal(finalValues[k], LONG[k], k + ' 回读不一致')
    assert.equal(await sim.eval(`return document.getElementById('diagnosis').value + '|' + document.getElementById('plan').value`), '|')
    assert.ok(sawPartial, '没有观察到逐字出现（首见：' + firstObserved + '）')
    assert.ok(minConcurrent <= 2, '六栏几乎同时出现，不是逐栏写入（部分输入时已有 ' + minConcurrent + ' 栏非空）')
    assert.ok(elapsed >= 3000 && elapsed <= 7000, `6 栏 30–45 字实测 ${elapsed}ms，不在 3000–7000ms`)
    assert.ok([...progressTexts].some((t) => /正在写入\s*\d+\s*\/\s*6\s*栏/.test(t)), '顶栏未出现“正在写入 N / 6 栏”')
    await sleep(200)
    const writeStatus = await sim.eval(`return document.getElementById('writeStatus').textContent`)
    assert.match(writeStatus, /已写入 6 栏/)
    const toast = await panel.eval(`return { hidden: document.getElementById('toast').hidden, text: document.getElementById('toastText').textContent, action: document.getElementById('toastAction').textContent }`)
    assert.equal(toast.hidden, false)
    assert.match(toast.text, /已写入 6 栏/)
    assert.match(toast.action, /撤销/)
    console.log('3. 拟人写入实测', elapsed + 'ms', '；逐字可见（首见 ' + firstObserved + '）；进度', [...progressTexts].filter((t) => /正在写入/.test(t)).slice(0, 3).join(' → '), '；仿真页状态：', writeStatus)

    // toast 一键撤销
    await panel.eval(`document.getElementById('toastAction').click(); return true`)
    await waitFor(
      async () =>
        (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'ready' &&
        (await sim.eval(`return ${JSON.stringify(FIELDS)}.every(k => document.getElementById(k).value === '')`)),
      8000,
      '一键撤销 6 栏',
    )
    console.log('4. 写完 toast 一键撤销：6 栏全部清空并回到待写入')

    // 写入后人工改一栏，撤销必须整批拒绝
    await panel.eval(`document.getElementById('record').click(); return true`)
    await waitFor(
      async () => (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'written',
      10000,
      '第二次写入完成',
      80,
    )
    await sim.eval(`const b=document.getElementById('chief'); b.value='医生手动改过'; b.dispatchEvent(new Event('input',{bubbles:true})); return true`)
    await sleep(150)
    await panel.eval(`document.getElementById('undo').click(); return true`)
    await waitFor(
      async () => (await panel.eval(`return document.getElementById('stateBanner').hidden ? '' : document.getElementById('stateBannerText').textContent`)).includes('保护人工修改'),
      3000,
      '拒绝撤销提示',
    )
    const kept = await sim.eval(`return Object.fromEntries(${JSON.stringify(FIELDS)}.map(k => [k, document.getElementById(k).value]))`)
    assert.equal(kept.chief, '医生手动改过')
    for (const k of FIELDS.slice(1)) assert.equal(kept[k], LONG[k], '拒绝撤销时不应清空其他栏')
    console.log('5. 写入后人工改过：撤销被整批拒绝，已写入栏保持不动')

    // 重新开始 → 键入短文本 → 写入中按 Esc，200ms 内停下，停在当前位置；撤销已完整写入栏
    await panel.eval(`document.getElementById('new').click(); return true`)
    await waitFor(async () => (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'idle', 4000, '新接诊回到待命')
    // 换一名患者（空白病历）来验证写入中 Esc；这里直接清空仿真页六栏模拟新患者空病历。
    await sim.eval(`for (const k of ${JSON.stringify(FIELDS)}) { const el = document.getElementById(k); el.value = ''; el.dispatchEvent(new Event('input',{bubbles:true})) } return true`)
    await sleep(250)
    await panel.eval(`
      document.getElementById('quickToggle').click()
      document.getElementById('quickInput').value = ${JSON.stringify(QUICK)}
      document.getElementById('quickExtract').click()
      return true
    `)
    await waitFor(async () => (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'ready', 8000, '再次待写入')
    await panel.eval(`
      const values = ${JSON.stringify(LONG)}
      for (const [k, v] of Object.entries(values)) {
        const box = document.getElementById('draft-' + k)
        box.value = v
        box.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return true
    `)
    await sleep(300)
    await panel.eval(`document.getElementById('record').click(); return true`)
    await waitFor(
      async () => {
        const v = await sim.eval(`return { chief: document.getElementById('chief').value, present: document.getElementById('present').value }`)
        return v.chief === LONG.chief && v.present.length > 0 && v.present.length < LONG.present.length
      },
      8000,
      '第一栏完成且第二栏输入中',
      30,
    )
    const escAt = Date.now()
    await panel.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true})); return true`)
    let stoppedState = ''
    let stoppedMs = 0
    for (let i = 0; i < 80; i++) {
      const st = await panel.eval(`return document.getElementById('shell').dataset.state`)
      if (st !== 'writing') {
        stoppedState = st
        stoppedMs = Date.now() - escAt
        break
      }
      await sleep(10)
    }
    assert.ok(stoppedState && stoppedState !== 'writing', 'Esc 后仍停在写入中')
    assert.ok(stoppedMs <= 200, `Esc 停止耗时 ${stoppedMs}ms，超过 200ms`)
    const partial = await sim.eval(`return { chief: document.getElementById('chief').value, present: document.getElementById('present').value }`)
    assert.equal(partial.chief, LONG.chief)
    assert.ok(partial.present.length > 0 && partial.present.length < LONG.present.length, 'Esc 后部分文字应原地保留')
    console.log('6. 写入中 Esc：', stoppedMs + 'ms 停下；第一栏保留，第二栏停在 ' + partial.present.length + '/' + LONG.present.length + ' 字')

    // 撤销已完整写入的第一栏（第二栏只完成一部分，不应被计入整批撤销）
    await panel.eval(`document.getElementById('undo').click(); return true`)
    await waitFor(
      async () => (await sim.eval(`return document.getElementById('chief').value === '' && document.getElementById('present').value.length > 0`)),
      5000,
      'Esc 后撤销已完整栏',
    )

    // 工作站切换患者：不写错人，点「新接诊」无确认直接绑定新患者
    await sim.eval(`
      const p = document.getElementById('patient')
      p.value = 'DEMO-002'
      p.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    `)
    await waitFor(
      async () => (await panel.eval(`return !document.getElementById('newPatient').hidden && !document.getElementById('mismatch').hidden`)),
      5000,
      '切换患者后出现新接诊与说明',
    )
    const mismatch = await panel.eval(`
      return {
        text: document.getElementById('mismatch').textContent,
        disabled: document.getElementById('record').disabled,
        label: document.getElementById('record').textContent,
        pid: document.getElementById('pid').textContent,
      }
    `)
    assert.match(mismatch.text, /DEMO-002|切换/)
    assert.ok(mismatch.disabled || /新接诊/.test(mismatch.label), '切换患者后写入按钮仍可用')
    await panel.eval(`document.getElementById('newPatient').click(); return true`)
    await waitFor(
      async () =>
        (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'idle' &&
        (await panel.eval(`return document.getElementById('newPatient').hidden`)) &&
        (await panel.eval(`return !document.getElementById('modal').open`)),
      5000,
      '新接诊清空并绑定 DEMO-002',
    )
    const afterSwitch = await panel.eval(`return { pid: document.getElementById('pid').textContent, state: document.getElementById('shell').dataset.state }`)
    assert.match(afterSwitch.pid, /DEMO-002|模拟乙/)
    console.log('7. 患者切换：写入被锁住并提示；点「新接诊」无确认清空并绑定', afterSwitch.pid)

    // 超过 300 字自动提速：6 栏 × 56 字，总耗时不得超过 8 秒
    const BIG_BASE = '右眼疼痛伴视物模糊三天，晨起眼红流泪，看东西不清楚，没有外伤史，没有药物过敏史，没有输血史。'
    const BIG = Object.fromEntries(FIELDS.map((k) => [k, (BIG_BASE + BIG_BASE).slice(0, 56)]))
    assert.ok(FIELDS.reduce((n, k) => n + BIG[k].length, 0) > 300)
    await panel.eval(`
      document.getElementById('quickToggle').click()
      document.getElementById('quickInput').value = ${JSON.stringify(QUICK)}
      document.getElementById('quickExtract').click()
      return true
    `)
    await waitFor(async () => (await panel.eval(`return document.getElementById('shell').dataset.state`)) === 'ready', 8000, '超长样例待写入')
    await panel.eval(`
      const values = ${JSON.stringify(BIG)}
      for (const [k, v] of Object.entries(values)) {
        const box = document.getElementById('draft-' + k)
        box.value = v
        box.dispatchEvent(new Event('input', { bubbles: true }))
      }
      return true
    `)
    await sleep(300)
    const bigStart = Date.now()
    await panel.eval(`document.getElementById('record').click(); return true`)
    let bigFinal = ''
    let bigYieldPaused = 0
    let bigYieldStart = 0
    let bigYieldCount = 0
    for (let i = 0; i < 400; i++) {
      const st = await panel.eval(`return document.getElementById('shell').dataset.state`)
      if (st === 'written') {
        bigFinal = st
        break
      }
      if (st === 'writing' && (await resumeIfYielded(panel))) {
        bigYieldCount++
        if (!bigYieldStart) bigYieldStart = Date.now()
      } else if (bigYieldStart) {
        bigYieldPaused += Date.now() - bigYieldStart
        bigYieldStart = 0
      }
      await sleep(30)
    }
    assert.equal(bigFinal, 'written', '超长样例未写入完成')
    const bigMs = Date.now() - bigStart - bigYieldPaused
    if (bigYieldCount) console.log('  （超长样例真实键鼠触发让位 ' + bigYieldCount + ' 次，已自动点「继续」，耗时已扣除让位等待）')
    const bigValues = await sim.eval(`return Object.fromEntries(${JSON.stringify(FIELDS)}.map(k => [k, document.getElementById(k).value]))`)
    for (const k of FIELDS) assert.equal(bigValues[k], BIG[k], k + ' 超长样例回读不一致')
    assert.ok(bigMs <= 8000, `超过 300 字实测 ${bigMs}ms，超过 8000ms 上限`)
    console.log('8. 超过 300 字（336 字）自动提速写入实测', bigMs + 'ms（≤ 8000ms）')

    console.log('\n主路径冒烟全部通过。')
  } finally {
    for (const c of clients) c.close()
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    await sleep(300)
    if (!child.killed && stderr && process.env.SMOKE_DEBUG) console.error('--- electron stderr tail ---\n' + stderr.slice(-1500))
  }
}

main().catch((error) => {
  console.error('\n冒烟失败：', error.message)
  process.exitCode = 1
})