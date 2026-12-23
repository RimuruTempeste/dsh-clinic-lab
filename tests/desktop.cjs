const { _electron: electron } = require('playwright-core')
const { electron: executablePath, entry, env } = require('../runtime/paths.cjs')
const assert = require('assert/strict')
;(async () => {
  const app = await electron.launch({ executablePath, args: [entry], env: env(), timeout: 15000 })
  try {
    app.on('window', (p) => {
      p.on('pageerror', (e) => console.error('PAGE ERROR', e))
      p.on('console', (m) => console.log(m.type(), m.text().slice(0, 240)))
    })
    const a = await app.firstWindow()
    for (
      let i = 0;
      i < 100 &&
      !['/simulator/index.html', '/panel/index.html'].every((s) =>
        app.windows().some((p) => p.url().endsWith(s)),
      );
      i++
    )
      await a.waitForTimeout(100)
    const sim = app.windows().find((p) => p.url().includes('simulator')),
      ui = app.windows().find((p) => p.url().includes('panel'))
    sim.setDefaultTimeout(5000)
    ui.setDefaultTimeout(5000)
    const click = (id) => ui.locator('#' + id).click(),
      confirm = () => ui.locator('#choices .primary').click(),
      done = () => ui.waitForFunction(() => !document.getElementById('fill').classList.contains('stop'))
    const read = (k) => sim.locator('#' + k).inputValue()
    await ui.waitForSelector('#draft-chief')
    const mic = await ui.evaluate(async () => {
      const c = new AudioContext({ sampleRate: 16000 })
      try {
        await c.audioWorklet.addModule('mic.js')
        const n = new AudioWorkletNode(c, 'clinic-mic'),
          o = c.createOscillator()
        o.connect(n)
        n.connect(c.destination)
        o.start()
        await c.resume()
        return await Promise.race([
          new Promise((res) => {
            n.port.onmessage = (e) => res('mic pipeline ' + e.data.length + ' samples')
          }),
          new Promise((r) => setTimeout(() => r('mic timeout'), 750)),
        ])
      } catch (e) {
        return 'mic error ' + e.message
      } finally {
        await c.close()
      }
    })
    assert.match(mic, /samples/)
    await click('demo')
    await click('ghost')
    await sim.waitForFunction(() => !!document.getElementById('chief').placeholder)
    assert.equal(await read('chief'), '')
    await click('fill')
    await confirm()
    await done()
    assert.match(await ui.locator('#status').textContent(), /回读 5 项/)
    await click('undo')
    await confirm()
    await done()
    assert.equal(await read('chief'), '')
    await click('new')
    await confirm()
    await ui.waitForFunction(() => !document.getElementById('draft-chief').value)
    await sim.locator('#past').fill('由医生手动填写')
    await click('demo')
    await ui.waitForFunction(() => document.getElementById('fill').textContent.includes('4'))
    await click('fill')
    await confirm()
    await sim.waitForFunction(() => document.getElementById('chief').value !== '')
    await sim.selectOption('#patient', 'DEMO-002')
    await done()
    console.log('切换患者', await ui.locator('#status').textContent())
    assert.ok(await sim.locator('textarea').evaluateAll((ns) => ns.every((n) => !n.value)))
    await sim.selectOption('#patient', 'DEMO-001')
    await ui.waitForFunction(() => !document.getElementById('undo').disabled)
    await sim.locator('#chief').fill('手动修改')
    await click('undo')
    await confirm()
    await done()
    assert.equal(await read('chief'), '手动修改')
    assert.equal(await read('past'), '由医生手动填写')
    console.log('手动修改保护', await ui.locator('#status').textContent())
    await sim.selectOption('#patient', 'DEMO-002')
    await click('new')
    await confirm()
    await ui.waitForFunction(() => document.getElementById('pid').textContent.includes('002'))
    await click('demo')
    await ui.waitForFunction(() => !document.getElementById('fill').disabled)
    await ui.getByRole('checkbox', { name: '填写体格检查' }).uncheck()
    await ui.locator('#draft-past').fill('医生核过的内容')
    await click('fill')
    await confirm()
    await done()
    assert.equal(await read('exam'), '')
    assert.equal(await read('past'), '医生核过的内容')
    assert.equal(await read('diagnosis'), '')
    console.log('勾选填写', await ui.locator('#status').textContent())
    await click('undo')
    await confirm()
    await done()
    await click('fill')
    await confirm()
    await ui.waitForSelector('#fill.stop')
    await ui.keyboard.press('Escape')
    await done()
    assert.match(await ui.locator('#status').textContent(), /停止/)
    await click('fold')
    await ui.waitForTimeout(200)
    console.log('折叠', await ui.evaluate(() => [innerWidth, innerHeight, document.body.scrollWidth]))
    await click('expand')
    await ui.locator('[data-tab="books"]').click()
    await ui.fill('#query', '主诉')
    await ui.locator('#lookup button').click()
    await ui.waitForSelector('#hits .hit')
    console.log('仿真工作站、浮窗、输入和核对均通过。')
  } finally {
    await app.close()
  }
})().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
