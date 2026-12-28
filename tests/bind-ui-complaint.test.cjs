'use strict'

// 本轮调整的回归契约：
// 1) 启动时不自动打开/绑定病历窗口；「更多…」里只保留一个「绑定病历窗口」入口（无解绑入口）；
// 2) 绑定沿用原「外部窗口识别」的缩略图选窗 + 识别；
// 3) 六张草稿卡（含主诉）都在浮窗里，取消的是每栏外面的卡片框（UI），不是主诉字段；
// 4) computer use 写入回退到修改前（上一版）逻辑：整段输入 + 截图回读，不分段/不读无障碍树。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const html = read('plugin/panel/index.html')
const app = read('plugin/panel/app.js')
const css = read('plugin/panel/style.css')
const help = read('docs/使用帮助.md')
const desktop = read('plugin/desktop.cjs')
const cuaScreen = read('plugin/lib/cua-screen.cjs')
const visual = read('plugin/lib/visual-driver.cjs')

test('浮窗草稿区保留六张草稿卡，主诉字段仍在', () => {
  for (const key of ['chief', 'present', 'past', 'allergy', 'exam', 'tests']) {
    assert.ok(html.includes('data-key="' + key + '"'), '缺少草稿栏：' + key)
  }
  assert.ok(html.includes('id="draft-chief"'), '主诉输入框应保留')
  assert.equal((html.match(/<article class="card" data-key=/g) || []).length, 6, '应有六张草稿卡')
  // 不再为“主诉无控件”留逐项跳过逻辑
  assert.equal(/if \(!controls\[key\]\) continue/.test(app), false)
  assert.equal(/五张|五栏|不占.*输入框/.test(app + help), false, '不应再有“只显示五栏/主诉不占框”的旧口径')
})

test('去掉的是每栏外面的卡片框：.card 无边框底色，状态高亮落在输入框上', () => {
  const start = css.indexOf('/* 每栏不套外层卡片框')
  assert.ok(start >= 0, '样式缺少无外框说明')
  const block = css.slice(start, css.indexOf('.card-head {', start))
  assert.match(block, /\.card\s*\{[^}]*border:\s*0/)
  assert.match(block, /\.card\s*\{[^}]*background:\s*transparent/)
  assert.match(block, /\.card\s*\{[^}]*padding:\s*0/)
  assert.equal(/\.card:focus-within/.test(css), false, '卡片外框 focus 样式应移除')
  for (const state of ['is-uncertain', 'is-existing', 'is-writing', 'is-written']) {
    assert.ok(css.includes('.card.' + state + ' textarea'), state + ' 高亮应作用在输入框')
  }
  assert.equal(/\.card\.is-(?:uncertain|existing|writing|written)\s*\{/.test(css), false, '状态样式不应再套在卡片外框上')
})

test('启动不自动开窗：未绑定状态、只保留一个手动绑定入口（无解绑入口）', () => {
  assert.match(html, /id="targetPill"[^>]*>未绑定病历<\/span>/, '顶栏初始应显示未绑定病历')
  assert.match(html, /<button id="target"[^>]*>绑定病历窗口<\/button>/, '更多… 缺少绑定病历窗口')
  assert.equal(html.includes('unbindWindow') || html.includes('解绑病历窗口'), false, '不应再有多余的解绑入口')
  assert.equal(/moreUnbind|解绑当前窗口|解绑病历窗口/.test(app), false, '界面脚本不应再出现解绑按钮/文案')
  assert.equal((html.match(/绑定病历窗口/g) || []).length, 1, '更多… 只保留一个「绑定病历窗口」入口')
  assert.match(app, /未绑定病历/)
  assert.match(app, /还没有绑定病历窗口：点「更多… → 绑定病历窗口」/)
  assert.match(app, /if \(ws\.source === 'none'\)/, '未绑定时点写入病历应先提示绑定')
  assert.equal(/prewarmClinicTarget|ensureSimulatorBound/.test(app), false, '不应再保留启动时的自动开窗/自动绑定逻辑')
  assert.equal(/whitelistOnly:\s*true/.test(desktop), false, '绑定应沿用原来的窗口识别：列出可见窗口，不再限定白名单')
})

test('绑定沿用原外部窗口识别：缩略图选窗 + 醒目的通栏「确认并识别」（无解绑链接）', () => {
  assert.match(app, /selectTarget\('list'\)/)
  assert.match(app, /window-grid/)
  assert.match(app, /modal\('绑定病历窗口'/)
  assert.match(app, /button\('确认并识别'/)
  assert.match(app, /classList\.add\('bind-modal'\)/)
  assert.equal(app.includes('绑定并识别'), false, '确认键文案统一为「确认并识别」')
  assert.equal(app.includes('解绑当前窗口'), false)
  assert.equal(app.includes("bind('moreUnbind'"), false)
  assert.match(css, /#modal\.bind-modal #choices \.bind-confirm\s*\{[^}]*grid-column:\s*1 \/ -1/)
  assert.match(css, /#modal\.bind-modal #choices \.bind-confirm\s*\{[^}]*width:\s*100%/)
  assert.match(css, /#modal\.bind-modal #choices \.bind-confirm\s*\{[^}]*min-height:\s*46px/)
})

test('黄色拿不准栏的确认键直接放在栏下，一眼可见', () => {
  assert.equal((html.match(/data-action="confirm"/g) || []).length, 6, '六栏都应带栏下确认键')
  assert.equal((html.match(/>确认无误<\/button>/g) || []).length, 6)
  assert.match(app, /actionEl\.dataset\.action === 'confirm'\) confirmKey\(key\)/)
  assert.match(css, /\.uncertain-actions button\.uncertain-confirm\s*\{[^}]*background:\s*var\(--amber\)/)
  assert.equal(app.includes('确认无误，写入这一栏'), false, '确认文案不再误导为直接写入')
})

test('写入完成后主按钮是「再次填入」：留在同一患者重填，不再直接切下一位', () => {
  assert.equal(app.includes('开始下一次问诊'), false, '写完不应再把主按钮做成直接进入下一次问诊')
  assert.match(app, /case 'written': \{[\s\S]*?label = blockedPatient \? '先点新接诊' : '再次填入'/)
  assert.match(app, /case 'written':\s+return refillChart\(\)/)
  const start = app.indexOf('async function refillChart()')
  const block = app.slice(start, app.indexOf('async function undoBatch()', start))
  assert.ok(start >= 0 && block.length > 0)
  assert.equal(/reset\(|startConsultation\(|newEncounter\(/.test(block), false, '再次填入不能清空重来或切下一位')
  assert.match(block, /setState\('ready'\)/)
  assert.match(block, /await writeChart\(\)/)
  assert.match(block, /setState\('written'/)
  // 写完时顶栏显式亮出「新接诊」，下一位患者必须医生主动点它。
  assert.match(app, /mismatchActive \|\| sm\.state === 'written'/)
  assert.match(help, /再次填入/)
  assert.match(help, /确认并识别/)
})

test('computer use 写入沿用上一版逻辑：整段输入 + 重新截图回读，不再分段/读无障碍树/上报耗时', () => {
  // operate：点击 → 需要时清空（优先 selectText+退格，退回 Ctrl+A/Backspace）→ 整段 typeText → 返回 { ok: true }
  assert.match(cuaScreen, /win\.typeText\(text\)/)
  assert.equal(/chunks|append|wantReadback|timings|parseTree/.test(cuaScreen), false, '不应保留新版分段/树回读/耗时逻辑')
  // 当前 DSH 版本要求 normalized；旧版能力探测保留 relative 兼容。
  assert.match(cuaScreen, /coordinateSpace === 'screenshot-pixels' \? \{ normalized: true \} : \{ relative: true \}/)
  // visual-driver：逐栏远程 fill 后重新 look 回读
  assert.equal(/chunks|planTypeChunks|readbackSource|timings/.test(visual), false, '不应保留新版分段/树回读/耗时逻辑')
  assert.match(visual, /op: 'fill', target, point: state\.points\[item\.key\], field: labels\[item\.key\], text: item\.after,/)
  assert.match(visual, /state = await inspect\(\)/)
})

test('使用帮助同步为不自动开窗、只留一个绑定入口、旧版回读的口径', () => {
  assert.match(help, /不会自动打开或绑定病历窗口/)
  assert.match(help, /绑定病历窗口/)
  assert.equal(help.includes('解绑病历窗口'), false, '使用帮助不再出现解绑入口')
  assert.match(help, /未绑定病历/)
  assert.match(help, /外部窗口识别/)
  assert.match(help, /逐栏重新截图识别回读/)
})