'use strict'
// 用独立数据目录启动真实浮窗，仅复用本机已安装的本地语音模型。
const { _electron: electron } = require('playwright-core')
const paths = require('../runtime/paths.cjs')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

async function run() {
  const args = process.argv.slice(2)
  const mode = args.shift()
  assert.ok(['local', 'builtin'].includes(mode) && args.length, '请指定 local 或 builtin 和虚构音频文件')
  const isolated = require('./isolated-env.cjs')()
  if (!paths.portable)
    fs.symlinkSync(
      paths.runtime,
      path.join(isolated.home, 'runtime'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  if (mode === 'local') {
    const local = require('../plugin/lib/settings.cjs').create({ home: paths.home }).resolveLocal()
    console.log('本机本地模型', local.modelType, local.provider)
    fs.writeFileSync(
      path.join(isolated.home, 'settings.json'),
      JSON.stringify({ asr: { mode: 'local', activeLocalProfileId: local.id, localProfiles: [local] } }),
    )
  }
  const app = await electron.launch({
    executablePath: paths.electron,
    args: [paths.entry, '--mute-audio'],
    env: isolated.env,
    timeout: 20000,
  })
  try {
    await app.firstWindow()
    for (let i = 0; i < 100 && !app.windows().some((w) => w.url().includes('/panel/index.html')); i++)
      await new Promise((r) => setTimeout(r, 50))
    const ui = app.windows().find((w) => w.url().includes('/panel/index.html'))
    let sim = app.windows().find((w) => w.url().includes('/simulator/index.html'))
    ui.on('pageerror', (e) => console.error(e.message))
    ui.setDefaultTimeout(8000)
    await ui.waitForSelector('#draft-chief')
    if (!sim) {
      await ui.click('#target')
      const opened = app.waitForEvent('window')
      await ui.getByRole('button', { name: '内置模拟病历' }).click()
      sim = await opened
      await sim.waitForLoadState()
      await ui.waitForFunction(() => document.getElementById('pid').textContent.includes('DEMO-001'))
    }
    for (const file of args) {
      console.log(path.basename(file))
      await ui.setInputFiles('#audioFile', file)
      await ui.waitForFunction(
        () => document.querySelectorAll('.turn').length > 0 && !document.querySelector('#edit').disabled,
        null,
        { timeout: 220000 },
      )
      const state = await ui.evaluate(() => ({
        turns: [...document.querySelectorAll('.turn textarea')].map((t) => t.value),
        fields: [...document.querySelectorAll('#fields textarea')].map((t) => t.value),
        pending: [...document.querySelectorAll('#pending summary')].map((e) => e.textContent),
        status: document.querySelector('#status').textContent,
        warnings: document.querySelector('#warnings').textContent,
        fill: document.querySelector('#fill').disabled,
      }))
      console.log(JSON.stringify(state))
      const expected = path.basename(file).startsWith('01_') ? ['chief', 'present'] : ['present']
      // 未区分说话人的候选默认不勾选、不可填写，需逐栏“核对原话”确认后才会启用。
      assert.equal(state.fill, true)
      assert.equal(state.fields.filter(Boolean).length, expected.length)
      if (expected.includes('chief')) {
        assert.match(state.fields[0], /公交/)
        assert.match(state.fields[1], /上个月.*靠近/)
      } else assert.match(state.fields[1], /早上点了.*晚上没点成/)
      assert.doesNotMatch(state.fields.join(''), /左眼|右眼|药名|盖子/)
      assert.equal(await ui.locator('.field.tentative').count(), expected.length)
      assert.equal(await ui.locator('.field input:checked').count(), 0)
      await ui.click('#ghost')
      await ui.waitForTimeout(180)
      assert.deepEqual(await ui.evaluate(() => chosen()), {})
      for (const key of expected) {
        assert.equal(await sim.inputValue('#' + key), '')
        const row = ui.locator('.field').filter({ has: ui.locator('#draft-' + key) })
        await row.locator('button').click()
        await ui.locator('#detail button').first().click()
        await ui.waitForFunction(() => playing?.buffer?.length > 0)
        await ui.click('#choices .primary')
        await ui.waitForFunction(
          (k) => document.querySelector('#draft-' + k).parentNode.querySelector('input').checked,
          key,
        )
      }
      await ui.click('#fill')
      await ui.click('#choices .primary')
      await ui.waitForFunction(
        (n) => document.querySelector('#status').textContent.includes('回读 ' + n + ' 项'),
        expected.length,
      )
      for (const key of expected)
        assert.equal(await sim.inputValue('#' + key), await ui.inputValue('#draft-' + key))
      for (const key of ['exam', 'tests', 'diagnosis', 'plan'])
        assert.equal(await sim.inputValue('#' + key), '')
      await ui.click('#undo')
      await ui.click('#choices .primary')
      await ui.waitForFunction(
        (n) => document.querySelector('#status').textContent.includes('撤销 ' + n + ' 项'),
        expected.length,
      )
      console.log('回听、确认、填写、回读、撤销通过', expected)
      await ui.click('#new')
      await ui.click('#choices .primary')
      await ui.waitForFunction(
        () => document.querySelectorAll('.turn').length === 0 && !document.querySelector('#edit').disabled,
      )
    }
  } finally {
    await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
