'use strict'
const { _electron: electron } = require('playwright-core')
const { electron: executablePath, entry } = require('../runtime/paths.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { extract } = require('../plugin/lib/speech.cjs')
const dialogues = require('./fixtures/dialogues.json')
const { once } = require('node:events')

async function run() {
  const isolated = require('./isolated-env.cjs')()
  const recordings = process.argv.slice(2)
  if (recordings.length && !require('../runtime/paths.cjs').portable)
    fs.symlinkSync(
      require('../runtime/paths.cjs').runtime,
      path.join(isolated.home, 'runtime'),
      process.platform === 'win32' ? 'junction' : 'dir',
    )
  let output,
    release,
    delay = false
  const requests = []
  const server = require('node:http').createServer((req, res) => {
    let received = ''
    req.setEncoding('utf8')
    req.on('data', (s) => (received += s))
    req.on('end', () => {
      requests.push(JSON.parse(received))
      const reply = () => res.end(JSON.stringify({ text: JSON.stringify(output) }))
      if (delay) release = reply
      else reply()
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const profile = {
    id: 'test',
    name: '本地复核测试',
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'test',
  }
  fs.writeFileSync(
    path.join(isolated.home, 'settings.json'),
    JSON.stringify({ llm: { mode: 'api', profiles: [profile], activeProfileId: 'test' } }),
  )
  let app
  const errors = []
  try {
    app = await electron.launch({
      executablePath,
      args: [entry, '--mute-audio'],
      env: isolated.env,
      timeout: 15000,
    })
    app.on('window', (page) => page.on('pageerror', (e) => errors.push(e.message)))
    await app.firstWindow()
    for (let i = 0; i < 100 && !app.windows().some((w) => w.url().includes('/panel/index.html')); i++)
      await new Promise((r) => setTimeout(r, 50))
    const ui = app.windows().find((w) => w.url().includes('/panel/index.html'))
    let sim = app.windows().find((w) => w.url().includes('/simulator/index.html'))
    if (!sim) {
      await ui.waitForSelector('#draft-chief')
      await ui.click('#target')
      const opened = app.waitForEvent('window')
      await ui.getByRole('button', { name: '内置模拟病历' }).click()
      sim = await opened
      await sim.waitForLoadState()
    }
    ui.setDefaultTimeout(5000)
    const click = (id) => ui.locator('#' + id).click()
    const tab = (name) => ui.locator('[data-tab="' + name + '"]').click()
    const chief = ui.locator('#draft-chief')
    const load = async (text) => {
      await tab('notes')
      await click('edit')
      if (text !== undefined) await ui.fill('#script', text)
      await click('extract')
      await ui.waitForSelector('#draft:visible')
    }
    await chief.waitFor()
    output = 'OK'
    await click('settings')
    await ui.locator('.settings-provider-form input[placeholder="供应商的模型名称"]').fill('test-edited')
    await ui.locator('#choices .outline').click()
    await ui.waitForFunction(() =>
      document.querySelector('.settings-notice')?.textContent.includes('连接成功'),
    )
    assert.equal(requests[0].model, 'test-edited')
    assert.equal(requests[0].messages[0].content, '只回复 OK')
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(isolated.home, 'settings.json'), 'utf8')).llm.profiles[0].model,
      'test',
    )
    await click('dismiss')
    requests.length = 0
    const resetVisit = async () => {
      await click('new')
      await ui.locator('#choices .primary').click()
      await ui.waitForFunction(
        () => document.querySelectorAll('.turn').length === 0 && !document.querySelector('#edit').disabled,
      )
    }
    const correct = async () => {
      await tab('notes')
      await click('proofread')
      await ui.locator('#choices .primary').click()
      await ui.waitForSelector('#corrections:visible')
    }
    await load('医生：眼呀右眼16，左眼18毫米汞柱。\n患者：右眼疼三天。')
    await ui.fill('#draft-past', '手工草稿不应发送')
    output = {
      corrections: [
        {
          id: 1,
          before: '眼呀右眼16，左眼18毫米汞柱。',
          after: '眼压右眼16，左眼18毫米汞柱。',
          reason: '同音术语',
        },
        { id: 2, before: '右眼疼三天。', after: '左眼疼三天。', reason: '错误眼别' },
      ],
    }
    await tab('notes')
    await click('proofread')
    await ui.locator('#choices .outline').click()
    assert.equal(requests.length, 0)
    await correct()
    assert.equal(requests[0].model, 'test')
    assert.doesNotMatch(JSON.stringify(requests), /手工草稿不应发送/)
    assert.equal(await ui.locator('#corrections .primary').count(), 1)
    assert.match(await ui.innerText('#corrections .critical'), /眼别/)
    assert.match(await ui.inputValue('.turn:first-child textarea'), /眼呀/)
    await ui.locator('#corrections .primary').click()
    await ui.waitForFunction(() => document.querySelector('#draft-exam').value.includes('R 16'))
    assert.match(await ui.inputValue('.turn:first-child textarea'), /眼压/)
    assert.equal(await ui.inputValue('#draft-past'), '手工草稿不应发送')
    assert.equal(await sim.inputValue('#exam'), '')
    if (!(await ui.locator('.proof-history').evaluate((el) => el.open)))
      await ui.locator('.proof-history summary').click()
    await ui.locator('.proof-history button').click()
    await ui.waitForFunction(() => document.querySelector('#draft-exam').value === '')
    assert.match(await ui.inputValue('.turn:first-child textarea'), /眼呀/)
    await correct()
    await ui.locator('#corrections .correction').first().getByText('保留原文').click()
    assert.match(await ui.inputValue('.turn:first-child textarea'), /眼呀/)
    delay = true
    await click('proofread')
    await ui.locator('#choices .primary').click()
    for (let i = 0; i < 100 && !release; i++) await ui.waitForTimeout(30)
    assert.ok(release)
    await ui.locator('.turn:first-child textarea').fill('已手动修改')
    release()
    release = undefined
    delay = false
    await ui.waitForFunction(() => document.querySelector('#status').textContent.includes('过期纠错'))
    assert.equal(await ui.isVisible('#corrections'), false)
    assert.equal(await ui.inputValue('.turn:first-child textarea'), '已手动修改')
    await resetVisit()
    const all = {
      chief: '主诉：眼痛',
      present: '现病史：昨晚起右眼痛',
      past: '既往史：近视',
      allergy: '过敏史：青霉素过敏',
      exam: '查体：结膜充血',
      tests: '辅助检查结果：图像质量欠佳',
    }
    await load(
      Object.values(all)
        .map((line) => '医生：' + line)
        .join('\n'),
    )
    output = { fields: {}, evidence: {} }
    for (const [key, line] of Object.entries(all)) {
      await ui.fill('#draft-' + key, '')
      output.fields[key] = line.split('：')[1]
      output.evidence[key] = [line]
    }
    await tab('notes')
    await click('ai')
    await ui.locator('#choices .primary').click()
    await ui.waitForSelector('#review .primary')
    assert.equal(await ui.locator('#review .primary').count(), 6)
    for (let i = 0; i < 6; i++) {
      await ui.locator('#review .primary').first().click()
      await ui.waitForFunction((n) => document.querySelectorAll('#review .primary').length === n, 5 - i)
    }
    await click('fill')
    await ui.locator('#choices .primary').click()
    await ui.waitForFunction(() => document.querySelector('#status').textContent.includes('回读 6 项'))
    for (const [key, value] of Object.entries(output.fields))
      assert.equal(await sim.inputValue('#' + key), value + '。')
    assert.equal(await sim.inputValue('#diagnosis'), '')
    assert.equal(await sim.inputValue('#plan'), '')
    await click('undo')
    await ui.locator('#choices .primary').click()
    await ui.waitForFunction(() => document.querySelector('#status').textContent.includes('撤销 6 项'))
    await resetVisit()
    console.log('逐句纠错、保留原文、撤销、高风险改动拦截和模型六栏回填通过')
    for (const recording of recordings) {
      await ui.setInputFiles('#audioFile', recording)
      await ui.waitForFunction(
        () => document.querySelectorAll('.turn').length > 0 && !document.querySelector('#edit').disabled,
        null,
        { timeout: 90000 },
      )
      await tab('notes')
      const texts = await ui.locator('.turn textarea').evaluateAll((nodes) => nodes.map((n) => n.value))
      assert.ok(texts.some(Boolean), await ui.innerText('#status'))
      const roles = ui.locator('.turn select')
      assert.ok((await roles.evaluateAll((ns) => ns.map((n) => n.value))).every((x) => x === '未区分'))
      await ui.getByRole('button', { name: /回听/ }).first().click()
      await ui.waitForFunction(() => playing?.buffer?.length > 0)
      await roles.first().selectOption('医生')
      assert.equal(await roles.first().inputValue(), '医生')
      console.log(
        '语音导入及回听',
        path.basename(recording),
        texts.length,
        '段，转写非空',
        texts.filter(Boolean).length,
        '段',
      )
      await click('new')
      await ui.locator('#choices .primary').click()
      await ui.waitForFunction(
        () => document.querySelectorAll('.turn').length === 0 && !document.querySelector('#edit').disabled,
      )
    }
    for (const [i, lines] of dialogues.entries()) {
      const input = lines.join('\n')
      for (let round = 0; round < 2; round++) {
        await load(round ? undefined : input)
        const expected = extract(input)
        for (const [key, value] of Object.entries(expected.fields))
          assert.equal(await ui.inputValue('#draft-' + key), value, '样例 ' + (i + 1) + ' ' + key)
        assert.equal(await ui.locator('#pending .review-item').count(), expected.pending.length)
      }
    }
    console.log('18 段浮窗录入、再次生成与证据待核对项通过')
    await load('我左眼痛三天了。')
    assert.match(await chief.inputValue(), /左眼痛/)
    assert.equal(await ui.isDisabled('#fill'), true)
    assert.match(await ui.innerText('#summary'), /待核对/)
    await ui.locator('.tentative input').first().click()
    await ui.click('#dismiss')
    assert.equal(await ui.isDisabled('#fill'), true)
    const line = '我看字幕，要凑近才看得清'
    await load('哪里不舒服？' + line + '。')
    await ui.fill('#draft-past', '手工内容不发给语音提取')
    output = { fields: { chief: line }, evidence: { chief: [line] } }
    await click('aiDraft')
    await ui.locator('#choices .primary').click()
    await ui.waitForSelector('#review .primary')
    assert.doesNotMatch(requests.at(-1).messages[0].content, /手工内容/)
    assert.match(await ui.innerText('#review .primary'), /确认属于患者/)
    await ui.locator('#review .primary').click()
    await ui.waitForFunction(() => document.querySelector('#draft-chief').value.includes('凑近'))
    assert.equal(await sim.inputValue('#chief'), '')
    await tab('notes')
    await ui.locator('.turn select').selectOption('家属')
    await ui.waitForFunction(() => !document.querySelector('#draft-chief').value)
    await resetVisit()
    await load('家属：我右眼痛两天了。')
    await tab('notes')
    await click('edit')
    assert.match(await ui.inputValue('#script'), /^家属：/)
    await click('extract')
    await ui.waitForSelector('#draft:visible')
    assert.equal(await chief.inputValue(), '')
    await ui.locator('#pending summary').click()
    await ui.locator('#pending button').last().click()
    await ui.fill('#detail textarea', '已核对的虚构转述')
    await ui.locator('#choices .primary').click()
    await ui.waitForFunction(() =>
      document.querySelector('#draft-present').value.includes('已核对的虚构转述'),
    )
    assert.equal(await sim.inputValue('#present'), '')
    await click('new')
    await ui.locator('#choices .primary').click()
    await ui.waitForFunction(
      () => document.querySelectorAll('.turn').length === 0 && !document.querySelector('#edit').disabled,
    )
    await load('家属：我右眼痛两天了。')
    await tab('notes')
    await ui.locator('.turn select').selectOption('患者')
    await ui.waitForFunction(() => document.querySelector('#draft-chief').value === '右眼痛2天。')
    await tab('draft')
    await ui.getByRole('button', { name: '查看原话' }).first().click()
    assert.match(await ui.innerText('#detail'), /患者（原标家属）/)
    await click('dismiss')
    console.log('A5 角色往返和原始标签通过')
    const review = async () => {
      await tab('notes')
      await click('ai')
      await ui.locator('#choices .primary').click()
    }
    await chief.fill('手改内容')
    output = {
      fields: { chief: '左眼痛两天。', exam: '左右眼压18' },
      evidence: { chief: ['我右眼痛两天了。'], exam: ['不存在'] },
    }
    await review()
    await ui.waitForSelector('#review:visible')
    assert.match(await ui.innerText('#review'), /未通过/)
    assert.equal(await chief.inputValue(), '手改内容')
    output = { fields: { chief: '我右眼痛两天了。' }, evidence: { chief: ['我右眼痛两天了。'] } }
    await review()
    await ui.waitForSelector('#review .primary')
    assert.equal(await chief.inputValue(), '手改内容')
    await ui.locator('#review .outline').click()
    assert.equal(await chief.inputValue(), '手改内容')
    await review()
    await ui.locator('#review .primary').click()
    await ui.waitForFunction(() => document.querySelector('#draft-chief').value === '我右眼痛两天了。')
    assert.equal(await sim.inputValue('#chief'), '')
    await chief.fill('不要覆盖')
    delay = true
    await review()
    for (let i = 0; i < 100 && !release; i++) await ui.waitForTimeout(30)
    assert.ok(release)
    await sim.selectOption('#patient', 'DEMO-002')
    release()
    await ui.waitForSelector('#mismatch:visible')
    await ui.waitForFunction(() => document.querySelector('#status').textContent.includes('过期'))
    assert.equal(await ui.locator('#review').isVisible(), false)
    assert.equal(await chief.inputValue(), '不要覆盖')
    assert.deepEqual(errors, [])
    console.log('A6 错误数值、缺少来源、保留原值、人工采纳、切换患者丢弃过期建议通过')
  } finally {
    server.closeAllConnections()
    server.close()
    if (app) await app.close()
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
