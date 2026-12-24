'use strict'
const labels = {
  chief: '主    诉',
  present: '现 病 史',
  past: '既 往 史',
  allergy: '过 敏 史',
  exam: '体格检查',
  tests: '辅助检查结果',
}
const keys = Object.keys(labels)
function buildReport({ state, fields, visit }) {
  if (!state || state.id !== visit || !/^DEMO-00[123]$/.test(visit)) throw Error('预览患者身份无法核对。')
  const clean = {}
  for (const key of keys) {
    const value = fields?.[key]
    if (value == null || value === '') continue
    if (typeof value !== 'string' || value.length > 3000 || /[\x00-\x09\x0b-\x1f]/.test(value))
      throw Error('病历预览字段异常。')
    clean[key] = value
  }
  if (!Object.keys(clean).length) throw Error('请至少勾选一个有内容的字段。')
  return {
    format: 'cliniclab.report.v1',
    title: '门诊病历（仿真预览）',
    hospital: '示范市第一人民医院 · 仿真专用',
    patient: { name: state.name, id: state.id, sex: state.sex || '', age: state.age || '' },
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    sections: keys.filter((key) => clean[key]).map((key) => ({ key, label: labels[key], text: clean[key] })),
    fields: clean,
    notice: '仅用于仿真。诊断、处置、处方、医嘱和签名未生成；导出与填写前请由医生核对。',
  }
}
module.exports = { buildReport, labels, keys }
