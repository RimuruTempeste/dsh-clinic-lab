'use strict'

// Owner F：验收 10 —— docs/使用帮助.md 同步为三步新流程，且不残留旧多步教学口径。
// 扫描时剔除围栏代码块与行内代码（文件名、命令、IPC 等不算医生可见文案）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const docPath = path.join(__dirname, '..', 'docs', '使用帮助.md')
const raw = fs.readFileSync(docPath, 'utf8')

const stripFences = (s) => s.replace(/```[\s\S]*?```/g, '')
const stripInline = (s) => s.replace(/`[^`\n]*`/g, '')
const noFence = stripFences(raw) // 保留行内代码，用于关键词存在性检查
const prose = stripInline(noFence) // 纯医生文案，用于禁用词/旧口径检查

const GLOBAL_BANNED = [
  'Agent', 'AI', '助手', '结构化', '抽取', '字段', '校验', '回填', '快照', '偏移',
  '链路', '降级', '引擎', '契约', '会话', '归档', '审核', '病例库', '模型', '置信度',
  'prompt', 'token',
]

function bannedHits(text, terms) {
  const hits = []
  for (const term of terms) {
    let re
    if (/^[A-Za-z]+$/.test(term)) {
      const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      re = new RegExp('(?<![A-Za-z0-9_])' + esc + '(?![A-Za-z0-9_])', 'i')
    } else {
      re = new RegExp(term.replace(/\s+/g, ''))
    }
    const hay = /^[A-Za-z]+$/.test(term) ? text : text.replace(/\s+/g, '')
    if (re.test(hay)) hits.push(term)
  }
  return hits
}

test('帮助文档覆盖三步主流程与验收 10 关键交互', () => {
  const steps = ['开始问诊', '结束问诊', '写入病历']
  const pos = steps.map((s) => noFence.indexOf(s))
  for (const [i, s] of steps.entries()) {
    assert.ok(pos[i] >= 0, `帮助缺少主流程步骤「${s}」`)
  }
  assert.ok(pos[0] < pos[1] && pos[1] < pos[2], '三步顺序应为 开始问诊 → 结束问诊 → 写入病历')

  const required = [
    '更多…', '问诊原文', '拿不准', '查看原话', '忽略', '保留原内容',
    '10 秒', '撤销', 'Esc', '打字', '粘贴', '外部窗口识别', '参考书',
    '家属', '新接诊', '导入录音',
  ]
  for (const kw of required) {
    assert.ok(noFence.includes(kw), `帮助缺少新流程要素「${kw}」`)
  }
})

test('帮助文档不含旧多步教学口径与 §5 全局禁用词（代码/文件名除外）', () => {
  // 旧主路径入口与旧按钮说法（这些能力已迁入「更多…」或二级页，帮助不再按主步骤教学）。
  const oldPhrases = [
    '确认填写', '撤销填写', '开始录音', '病历上预览', 'AI 提取', '用模型复核',
    '生成草稿', '选择病历', '文字纠错', '说话人', '重新识别', '核对无误，填入',
  ]
  for (const phrase of oldPhrases) {
    assert.ok(!prose.includes(phrase), `帮助仍残留旧流程口径「${phrase}」`)
  }
  const hits = bannedHits(prose, GLOBAL_BANNED)
  assert.deepEqual(hits, [], '帮助正文出现契约 §5 禁用词（代码块/行内代码已剔除）：' + hits.join('/'))
})

test('「载入示例」只允许出现在「更多…」抽屉说明段', () => {
  const heading = /^##\s+.*更多.*$/m.exec(raw)
  assert.ok(heading, '帮助缺少「更多…」小节')
  const sectionStart = heading.index
  const nextHeading = /^##\s+/m.exec(raw.slice(heading.index + heading[0].length))
  const sectionEnd = nextHeading
    ? heading.index + heading[0].length + nextHeading.index
    : raw.length
  const before = raw.slice(0, sectionStart)
  const after = raw.slice(sectionEnd)
  assert.ok(!before.includes('载入示例'), '「载入示例」不得出现在「更多…」小节之前')
  assert.ok(!after.includes('载入示例'), '「载入示例」不得出现在「更多…」小节之后')
  assert.ok(raw.slice(sectionStart, sectionEnd).includes('载入示例'), '「更多…」小节应说明载入示例入口')
})
