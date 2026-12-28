'use strict'

// Owner F：验收 8（CSP 与依赖不变）+ 契约 §3.1/§6（不放宽 CSP、不引入新依赖）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

function checkNoInlineScript(rel) {
  const html = read(rel)
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let m
  while ((m = re.exec(html))) {
    const attrs = m[1] || ''
    const body = (m[2] || '').trim()
    if (/\bsrc\s*=/.test(attrs)) continue
    assert.equal(body, '', `${rel} 存在内联 <script>（CSP script-src 'self' 不允许）：${body.slice(0, 80)}`)
  }
  const handlers = []
  const tagRe = /<([a-zA-Z][\w-]*)([^>]*)>/g
  let t
  while ((t = tagRe.exec(html))) {
    const h = t[2].match(/\s(on[a-z]+)\s*=/i)
    if (h) handlers.push(`<${t[1]} ${h[1]}=...>`)
  }
  assert.deepEqual(handlers, [], `${rel} 存在内联事件属性：${handlers.join(', ')}`)
}

test('panel/index.html 无内联 script、无内联事件（CSP 不放宽）', () => {
  checkNoInlineScript('plugin/panel/index.html')
})

test('simulator/index.html 同样无内联 script/事件（Owner E 不得放宽 CSP）', () => {
  checkNoInlineScript('simulator/index.html')
})

test('panel CSP 保留 script-src \'self\' 且不为脚本开放 unsafe-inline', () => {
  const html = read('plugin/panel/index.html')
  const m = html.match(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*content=["']([^"]+)["']/i)
  assert.ok(m, '缺少 Content-Security-Policy meta')
  const csp = m[1]
  assert.match(csp, /script-src\s+'self'/, 'CSP 必须保持 script-src \'self\'')
  const scriptDirective = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src'))
  assert.ok(scriptDirective, '缺少 script-src 指令')
  assert.ok(!/'unsafe-inline'/.test(scriptDirective), "script-src 不得包含 'unsafe-inline'")
})

test('package.json 未新增 dependencies/devDependencies（零新依赖）', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, 'package.json 出现 dependencies：' + JSON.stringify(pkg.dependencies))
  assert.ok(!pkg.devDependencies || Object.keys(pkg.devDependencies).length === 0, 'package.json 出现 devDependencies：' + JSON.stringify(pkg.devDependencies))
  // 测试运行器仅使用 node:test / node:assert 等内置模块；scripts.test 保持 node --test 通配。
  assert.match(pkg.scripts.test, /node --test tests\/\*\.test\.cjs/)
})
