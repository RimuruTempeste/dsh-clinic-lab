'use strict'

// 对已有的单句提取结果补充跨轮事实。证据与候选绑定，不把待核对文字并入填写值。
const ref = (t, quote = t.text) => ({ id: t.id, role: t.role, label: t.label, quote })
const uniq = (items) => [...new Set(items)]
const negative = /没(?:有|得|见|啥)|不(?:会|痛|疼|痒|怕|是)|否认|并无|未出现|从未|^无/
const uncertain = /不确定|不清楚是|可能|好像|搞不清|记不清|说不准|不晓得|讲不准|不知道/
const sideOf = (s) => {
  const names = uniq(
    [...s.matchAll(/(左|右|双|两)(?:边|眼|只眼|个都)/g)].map((m) => (m[1] === '两' ? '双' : m[1])),
  )
  return names.length === 1 ? names[0] + '眼' : ''
}
// 契约 §1.3：汇总每栏“拿不准”标记。纯函数，不读磁盘、不发请求。
// 来源：① 来源片段含未区分说话人；② 家属转述或待核对/歧义/冲突类 pending；③ 本地规则低把握（locked/lowConfidence）。
const uncertainReason = /核对|歧义|待确认|冲突|不一致|矛盾|不同说法|尚未确认|未确认/
const reasonKeyHints = [
  [/过敏/, 'allergy'],
  [/既往|病史|糖尿病|高血压|血糖|鼻炎|基础病|慢性病/, 'past'],
  [/眼压|视力|查体|体格检查/, 'exam'],
  [/辅助检查|检查报告|OCT|CT|B超/, 'tests'],
  [/眼别|哪只眼|主诉|视物|眼痛|眼红|眼胀|异物感|畏光|流泪|飞蚊|黑影/, 'chief'],
  [/持续时间|多久|多长时间|经过|漏用|点药|用药/, 'present'],
]
function keyFromReason(reason, labels) {
  for (const [key, label] of Object.entries(labels || {})) {
    if (reason.startsWith(label)) return key
  }
  for (const [re, key] of reasonKeyHints) if (re.test(reason)) return key
  return ''
}
function collectUncertain(draft, { labels = {}, locked = null, lowConfidence = null } = {}) {
  const uncertain = { ...(draft.uncertain || {}) }
  const low = { ...(draft.lowConfidence || {}) }
  const known = (key) => Object.prototype.hasOwnProperty.call(labels, key)
  const markU = (key) => {
    if (known(key)) uncertain[key] = true
  }
  const markL = (key) => {
    if (known(key)) low[key] = true
  }
  const turns = Array.isArray(draft.turns) ? draft.turns : []
  const byId = new Map(turns.map((t) => [t.id, t]))
  const roleOf = (s) => byId.get(s.id)?.role || s.role || ''
  const sourceIds = (key) => new Set((draft.sources?.[key] || []).map((s) => s.id))
  const fieldKeys = Object.keys(draft.fields || {})
  // ① 该栏来源里有说话人未区分的片段；家属转述若因兜底路径进入该栏，也必须标黄默认不写。
  for (const key of fieldKeys) {
    const roles = (draft.sources?.[key] || []).map((s) => roleOf(s))
    if (roles.includes('未区分') || roles.includes('家属')) markU(key)
  }
  // ② 家属转述，或原因含核对/歧义/待确认/冲突等的待核对项。
  for (const item of draft.pending || []) {
    const reason = String(item.reason || '')
    const refs = item.sources || []
    const ids = new Set(refs.map((s) => s.id))
    const family = item.kind === '家属' || refs.some((s) => roleOf(s) === '家属')
    const ambiguous = uncertainReason.test(reason)
    if (!family && !ambiguous) continue
    let key = item.key && known(item.key) ? item.key : keyFromReason(reason, labels)
    if (!key) {
      // 原因没有栏名时，用待核对片段反查它支撑过哪一栏。
      key = fieldKeys.find((k) => [...sourceIds(k)].some((id) => ids.has(id))) || ''
    }
    if (key) {
      markU(key)
      if (ambiguous) markL(key)
    } else {
      for (const k of fieldKeys) if ([...sourceIds(k)].some((id) => ids.has(id))) markU(k)
    }
  }
  // ③ 本地整理明确低把握：冲突/未能匹配而清空的栏、显式 lowConfidence。
  for (const key of locked || []) {
    markU(key)
    markL(key)
  }
  for (const key of lowConfidence || []) {
    markU(key)
    markL(key)
  }
  for (const key of Object.keys(low)) markU(key)
  for (const key of Object.keys(uncertain)) if (!known(key)) delete uncertain[key]
  for (const key of Object.keys(low)) if (!known(key)) delete low[key]
  return { uncertain, lowConfidence: low }
}

function enrich(draft, { locked, relatives, instructions, labels, number, lowConfidence }, hooks = {}) {
  const { turns, fields, evidence, sources } = draft
  const pending = [],
    facts = []
  const byId = new Map(turns.map((t) => [t.id, t]))
  const eligible = (t) => !['家属', '护士'].includes(t.role) && !instructions.test(t.text)
  for (const key of Object.keys(fields)) {
    if (fields[key])
      facts.push({
        key,
        value: fields[key],
        sources: sources[key],
        subject: '患者',
        period: key === 'past' ? '既往' : '本次问诊',
      })
  }
  function ask(reason, refs, kind = '核对', key = '') {
    const src = uniq(refs.filter(Boolean)).map((t) => ref(t))
    if (src.length && !pending.some((x) => x.reason === reason && x.sources[0].id === src[0].id)) {
      const item = { reason, sources: src, kind }
      if (key) item.key = key
      pending.push(item)
      hooks.onPending?.(item)
    }
  }
  function add(key, value, refs, period = '本次问诊') {
    if (!value || locked.has(key) || fields[key].includes(value)) return false
    const src = uniq(refs.filter(Boolean)).map((t) => ref(t))
    if (!src.length) return false
    // 家属转述只能进入待核对，不能在跨轮合并时悄悄写进草稿。
    if (src.some((s) => (byId.get(s.id)?.role ?? s.role) === '家属')) {
      ask('家属转述不能直接写入，请核对陈述对象。', src, '家属', key)
      return false
    }
    const sentence = value.replace(/[。；]+$/, '') + '。'
    fields[key] += sentence
    facts.push({ key, value: sentence, sources: src, subject: '患者', period })
    for (const s of src)
      if (!sources[key].some((x) => x.id === s.id && x.quote === s.quote)) {
        evidence[key] = uniq([...evidence[key], s.quote])
        sources[key].push(s)
      }
    return true
  }
  function symptom(value, refs) {
    if (!fields.chief) add('chief', value, refs)
    add('present', value, refs)
  }
  const family = turns.filter((t) => t.role === '家属')
  const left = family.find((t) => /左眼|左边/.test(t.text))
  const right = family.find((t) => /右眼|右边/.test(t.text))
  if (left && right && left.id !== right.id) ask('家属对眼别描述不一致，请确认。', [left, right])
  for (const t of family) {
    if (!t.text.trim()) continue
    const reason = /学校|筛查/.test(t.text)
      ? '学校筛查记录，请核对单据归属和日期。'
      : '家属发言，请确认陈述对象及内容。'
    ask(reason, [t], '家属')
  }
  // 只合并患者明确陈述。提问可用来解释短答，不能单独作为阳性证据。
  const patients = turns.filter(
    (t) =>
      t.role === '患者' &&
      !instructions.test(t.text) &&
      !relatives.test(t.text) &&
      !/[吗么][?？。]?$|[？?]$/.test(t.text),
  )
  const patientIds = new Set(patients.map((t) => t.id))
  const match = (re, list = patients) =>
    list.find((t) =>
      t.text.split(/[。！？]/).some((part) => re.test(part) && !negative.test(part) && !uncertain.test(part)),
    )
  const vision = new Map()
  for (let i = 0; i < turns.length; i++) {
    const t = turns[i],
      s = t.text,
      prev = turns[i - 1]
    const q = prev?.role === '医生' ? prev.text : ''
    if (t.role === '患者' && uncertain.test(s) && /多久|多长|哪只眼|哪一边|几天/.test(q))
      ask(/哪只眼|哪一边/.test(q) ? '眼别尚未确认。' : '持续时间尚未确认。', [prev, t])
    if (
      t.role === '医生' &&
      /(?:裸眼|矫正)?视力/.test(s) &&
      !instructions.test(s) &&
      !relatives.test(s) &&
      !/以前|上次|曾经|昨日|昨天|旧|去年|自述|[？?]|可能|还是|或是|不确定|家属|别人|否认/.test(s)
    ) {
      const visionMatch = s.match(/(?:裸眼|矫正)?视力/)
      const visionLabel = /矫正视力/.test(visionMatch[0])
        ? '矫正视力'
        : /裸眼视力/.test(visionMatch[0])
          ? '裸眼视力'
          : '视力'
      const part = s
        .slice(visionMatch.index + visionMatch[0].length)
        .split(/[。；]|眼压|矫正/)[0]
      for (const m of part.matchAll(
        /([左右])眼?\s*(?:为|是)?\s*([零〇一二两三四五六七八九十\d]+(?:[点.][零〇一二三四五六七八九\d]+)?)(?=[，,。；、\s左右]|$)/g,
      )) {
        const v = m[2]
          .split(/[点.]/)
          .map((x, j) => (j ? [...x].map(number).join('') : number(x)))
          .join('.')
        if (!/^\d+(\.\d+)?$/.test(v)) continue
        const old = vision.get(m[1])
        if (old && old.v !== v && !/更正|改为/.test(s)) {
          ask(m[1] + '眼视力数值冲突。', [old.t, t], '核对', 'exam')
          vision.set(m[1], { v: null, t, label: visionLabel })
        } else vision.set(m[1], { v, t, label: visionLabel })
      }
    }
    if (t.role === '患者' && !instructions.test(s) && /^鼻炎有的[。，]/.test(s))
      add('past', '自述有鼻炎', [t], '既往')
    if (!patientIds.has(t.id)) continue
    if (/药名|名字|叫.{1,5}后头/.test(s) && /不住|不到|不记|不晓得|不知道|记不|不清/.test(s))
      ask('药名尚未确认。', [t])
    if (/过敏/.test(s) && /不敢|不详|不清楚|不知道|不确定/.test(s)) ask('过敏情况待确认。', [t])
    if (/(左|右)(?:边|眼).*(?:找不到|搵唔到|没找到)/.test(s) && /镜片|眼镜|月抛|隐形/.test(q + s))
      ask('请确认镜片是否已取出。', [prev, t])
    if (/没点成|漏点|忘了点/.test(s)) {
      const next = turns[i + 1],
        answer = turns[i + 2]
      const linked =
        next?.role === '医生' &&
        /哪|左右/.test(next.text) &&
        answer?.role === '患者' &&
        !relatives.test(answer.text)
      const eye = sideOf(s) || (linked ? sideOf(answer.text) : '')
      const dose = s.match(/(昨天|今天|前天|昨日|今|昨)(早上|早|上午|中午).{0,4}点了.*?(晚上|夜里|晚)/)
      if (dose && eye)
        add(
          'present',
          dose[1] + dose[2] + eye + '点药，' + dose[3] + '漏用',
          linked ? [t, next, answer] : [t],
        )
      else ask('请核对漏用时间和眼别。', [t])
    }
    const reaction = s.match(/(青霉素|头孢|阿莫西林|磺胺).{0,8}(起疙瘩|起疹子|出疹|皮疹)/)
    if (reaction && !negative.test(s.slice(0, reaction.index + reaction[0].length)) && !uncertain.test(s)) {
      if (/否认|无过敏/.test(fields.allergy)) {
        ask('用药反应与过敏史不一致。', [...sources.allergy.map((x) => byId.get(x.id)), t])
        locked.add('allergy')
        fields.allergy = ''
        evidence.allergy = []
        sources.allergy = []
      } else add('allergy', '自述' + reaction[0], [t], '既往')
    }
    const prior = s.match(/([左右]眼)(?:曾经|以前)?换过晶体/)
    if (prior && !negative.test(s.slice(0, prior.index))) add('past', prior[0], [t], '既往')
    const rhinitis = s.match(/鼻炎有的|(?:我有|患有)鼻炎/)
    if (rhinitis && !negative.test(s.slice(0, rhinitis.index))) add('past', '自述有鼻炎', [t], '既往')
    if (/血糖/.test(q) && /还是|不确定|记不清/.test(s)) ask('血糖数值未确认。', [prev, t])
    const historyQuestion = prev?.role === '家属' ? turns[i - 2] : prev
    if (historyQuestion?.role === '医生' && /血糖高.*年|糖尿病.*年/.test(historyQuestion.text)) {
      const years = s.match(/(?:我|俺)(?:是|有|得).{0,16}?([一二两三四五六七八九十\d]+年多?)(?:吧|了|。|$)/)
      if (years && !uncertain.test(s))
        add(
          'past',
          '自述' + (/糖尿病/.test(historyQuestion.text) ? '糖尿病' : '血糖高') + years[1],
          [historyQuestion, t],
          '既往',
        )
    }
    if (/哪只眼.*溅|溅入.*哪/.test(q)) {
      const first = sideOf(s.split(/[，。]/)[0])
      if (first && !negative.test(s.split(/[，。]/)[0]) && !uncertain.test(s.split(/[，。]/)[0]))
        symptom(first + '有液体溅入', [prev, t])
      if (uncertain.test(s))
        ask(
          (first === '右眼' ? '左眼' : first === '左眼' ? '右眼' : '另一眼') + '接触情况及液体成分待确认。',
          [prev, t],
        )
    }
    if (/冲/.test(s) && /没看表|没计时|多久.*不清/.test(s)) ask('冲洗时长未确认。', [t])
    if (/不是|没有|并无|未见|不痛|不痒|不怕光|没得|不疼|没疼|没痛|没打|不怎么|可能|也许|会不会/.test(s))
      continue
    const side = sideOf(s)
    if (side && /见光.{0,6}痛|光线.{0,6}痛|怕光.{0,5}痛/.test(s)) symptom(side + '痛，怕光', [t])
    if (/(?:眼角|眼睛|眼皮).{0,3}痒/.test(s)) {
      const both = match(/两个都痒|两眼.*痒|双眼.*痒/)
      const time = match(/(?:这|近)?[一二两三四五六七八九十\d]+来天/)
      const duration = time?.text.match(/[一二两三四五六七八九十\d]+来天/)[0] || ''
      if (both) symptom('双眼痒' + duration, [t, both, time])
    }
    if (/眼.*红/.test(s) && side && /前儿|前天|昨天|先/.test(s)) {
      const time = s.match(/前儿个|前天|昨天/)?.[0] || ''
      symptom(side + time + '发红', [t])
      const other = sideOf(q)
      if (other && other !== side && /粘住/.test(q) && /^嗯|^是的|^对/.test(s))
        add('present', other + (/今天/.test(q) ? '今天' : '') + '粘住', [prev, t])
    }
    if (/眼珠子?.{0,4}胀|眼睛.{0,3}胀/.test(s)) {
      const later = turns.slice(i + 1, i + 5)
      const answer = later.find(
        (r, j) => j && r.role === '患者' && /哪只眼胀/.test(later[j - 1].text) && sideOf(r.text),
      )
      const eye = side || (answer && sideOf(answer.text))
      if (eye && !uncertain.test(answer?.text || s)) {
        const blurry = /毛玻璃|模糊|看不清/.test(answer?.text || s)
        symptom(eye + '胀' + (blurry ? '，视物模糊' : ''), [
          t,
          answer && later[later.indexOf(answer) - 1],
          answer,
        ])
      }
    }
    if (
      /电话|接娃|点钟|[一二两三四五六七八九十\d]点/.test(s) &&
      family.some((r) => /点.*(?:打电话|疼|痛)/.test(r.text))
    )
      ask('发作时间有不同说法。', [...family.filter((r) => /点/.test(r.text)), t])
    if (/(?:针是|打过针|注射).{0,2}[左右]眼|[左右]眼打(?:过|的)针/.test(s)) {
      const eye = sideOf(s.split(/[，。]/)[0])
      if (eye) add('past', eye + '既往注射', [t], '既往')
    }
    const bent = s.match(/([左右])(?:边|眼).{0,5}看东西不直|换([左右])眼.{0,8}坑/)
    if (bent) symptom((bent[1] || bent[2]) + '眼视物变形', [t])
    if (/直线|线是弯|看.*弯/.test(q) && /^(对|嗯|是的)/.test(s) && sideOf(q))
      symptom(sideOf(q) + '看线条弯曲' + (s.match(/[一二两三四五六七八九十\d]+来?天/)?.[0] || ''), [prev, t])
  }
  const acuity = ['右', '左'].filter((k) => vision.get(k)?.v)
  if (acuity.length) {
    const visionLabel = vision.get(acuity[0])?.label || '裸眼视力'
    add(
      'exam',
      visionLabel + '：' + acuity.map((k) => (k === '右' ? 'R ' : 'L ') + vision.get(k).v).join('，'),
      acuity.map((k) => vision.get(k).t),
    )
  }
  // 需要多次回答才能完整描述的症状，分别保留参与判断的问句和答句。
  const doctor = (re) => turns.find((t) => t.role === '医生' && re.test(t.text))
  const answers = (re) =>
    patients.filter((t) => re.test(t.text) && !negative.test(t.text) && !uncertain.test(t.text))
  const targets = /公交|线路号|车牌|路牌|站牌|字幕|招牌/
  const trouble = match(targets)
  if (trouble && /才分得清|看不清|分不清|看不真/.test(trouble.text)) {
    const object = trouble.text.match(targets)[0]
    const target = object === '公交' && /路|号/.test(trouble.text) ? '公交线路号' : object
    const q = doctor(/[左右]眼.*(?:糊|不清)/)
    const onset = match(/(?:上个?月|上周|去年|前天|昨天).*?(?:有点|开始|有感觉)/)
    const recent = turns[turns.indexOf(trouble) - 1]
    const eye = q && onset && turns.indexOf(onset) === turns.indexOf(q) + 1 ? sideOf(q.text) : ''
    symptom((sideOf(trouble.text) || eye) + '看不清' + target, [eye && q, onset, trouble])
    if (onset) add('present', onset.text.match(/上个?月|上周|去年|前天|昨天/)[0] + '已有感觉', [onset])
    const span =
      recent?.role === '医生' && recent.text.match(/(?:这|近)([一二两三四五六七八九十\d]+天).*变化/)
    if (span) add('present', '近' + span[1] + '辨认' + target + '困难', [recent, trouble])
  }
  const school = match(/老师写|黑板|板书/)
  const seat = match(/调了座位|换座位|换了座位/)
  if (school && seat && /等.*念|看不清|分不清/.test(school.text))
    symptom('换座位后辨认板书困难', [school, seat])
  const floaters = match(/小飞虫|飞蚊|黑点增多/)
  const flash = match(/一闪一闪|闪光/)
  const affected = match(/原来是[左右]眼|[左右]眼.*飞蚊/)
  if (floaters && flash && affected && sideOf(affected.text))
    symptom(sideOf(affected.text) + '黑影伴闪光', [floaters, flash, affected])
  const welding = match(/旁边焊|电焊|焊接/)
  const gritty = match(/俩眼.*硌|双眼.*刺痛|两眼.*刺痛/)
  const pain = match(/疼醒|痛醒|刺痛/)
  if (welding && gritty && pain) {
    symptom('双眼刺痛', [gritty, pain])
    add('present', '有电焊接触史' + (/夜里|晚上/.test(pain.text) ? '，夜间痛醒' : ''), [welding, pain])
  }
  const double = match(/盖重|重影|分成两个/)
  const cover = answers(/挡上就一个|遮.*消失|也一个/)
  const near = match(/看账本|看近|看书/)
  if (double && near && cover.length) {
    symptom('看近重影，遮盖后消失', [double, near, ...cover])
    const before = match(/配之前|换镜前|配镜前/)
    if (before) add('present', '换镜前已出现', [before])
  }
  const lid = match(/上头这个|上眼皮|上睑/)
  const lump = doctor(/眼皮.*包|眼睑.*包/)
  if (lid && lump && sideOf(lid.text)) {
    symptom(sideOf(lid.text)[0] + '上睑包块', [lump, lid])
    const onset = match(/上个?月.*(?:照片|拍|有)/)
    const red = match(/两天.*红.*痛/)
    if (onset) add('present', '上月已有包块', [onset, lid])
    if (red) add('present', '近两天红痛', [red])
  }
  const wind = doctor(/迎风流泪/)
  const tears = match(/平常.*[左右]边淌|[左右]眼.*流泪/)
  if (wind && tears && sideOf(tears.text)) {
    const outside = match(/出门.*淌|风.*淌|迎风流泪/)
    if (outside) symptom(sideOf(tears.text) + '迎风流泪', [wind, tears, outside])
    const indoors = doctor(/屋里.*淌|室内.*流泪/)
    const reply = turns[turns.indexOf(indoors) + 1]
    if (
      indoors &&
      reply?.role === '患者' &&
      /一个来?月.*(?:流|淌|擦|蘸)/.test(reply.text) &&
      !negative.test(reply.text.split('。').find((s) => s.includes('月')))
    )
      add('present', '近一个月室内也流泪', [indoors, reply])
  }
  for (const key of locked) {
    const pattern = { exam: /眼压|查体/, allergy: /过敏/, past: /病史|既往/ }[key]
    ask(
      labels[key] + '信息有歧义，请核对原话。',
      turns.filter((t) => eligible(t) && (!pattern || pattern.test(t.text))).slice(-4),
      '核对',
      key,
    )
  }
  draft.warnings = draft.warnings.filter(
    (w) => !Object.keys(fields).some((k) => fields[k] && w === '尚未明确' + labels[k] + '。'),
  )
  const result = { ...draft, pending, sources, facts: facts.filter((f) => !locked.has(f.key)) }
  const marks = collectUncertain(result, { labels, locked, lowConfidence })
  result.uncertain = marks.uncertain
  result.lowConfidence = marks.lowConfidence
  hooks.onEnrich?.(result)
  return result
}
module.exports = { enrich, collectUncertain }
