// Oral requests can only populate a suggestion in the panel. The operator
// chooses whether to open a local page or a confirmation; speech never writes.
function requestOf(t) {
  if (!t || ['患者', '家属', '护士'].includes(t.role) || t.family) return null
  const s = t.text
    .trim()
    .replace(/[。.!！?？]+$/, '')
    .trim()
  const m = s.match(
    /^(?:小助手|助手|门诊助手|帮我)[，,\s]*(?:请|帮我)?(查一下|查询|查找|搜索|检索|查|撤销|结束|整理|重新整理)(.+)$/,
  )
  if (!m) return null
  const rest = m[2]
    .replace(/^(?:一下|参考书里(?:关于)?|参考书|有关|关于|[:：，,\s])+/, '')
    .replace(/(?:的描述|的内容|相关内容|的资料|的章节)$/, '')
    .trim()
  if (['撤销', '结束', '重新整理', '整理'].includes(m[1])) {
    if (m[1] === '撤销' && /^(?:刚才|上次|上一次|刚刚|本次)?的?填写$/.test(rest)) return { action: 'undo' }
    if (m[1] === '结束' && /^(?:这次|本次)?(?:接诊|问诊|录音)$/.test(rest)) return { action: 'end' }
    if (m[1].endsWith('整理') && /^(?:本次|刚才)?的?(?:病历|现病史|草稿)$/.test(rest))
      return { action: 'review' }
    return null
  }
  if (!rest || rest.length > 45) return null
  return { action: 'search', query: rest }
}
module.exports = { requestOf }
