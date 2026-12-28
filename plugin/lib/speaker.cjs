'use strict'

// CAM++ 中文说话人向量。仅分组本次接诊的单人语音片段，不推断医患身份。
// 源模型 https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common
// 上游模型卡标注 Apache-2.0。sherpa-onnx 转换版的 URL 和摘要见 runtime/speaker.json。
const path = require('node:path')
const { runtime } = require('../../runtime/paths.cjs')
const { matches } = require('../../runtime/models.cjs')
const asset = require('../../runtime/speaker.json')
const rate = 16000
const unknown = '未区分'
let extractor

function normalize(vector) {
  if (
    (!Array.isArray(vector) && !(vector instanceof Float32Array)) ||
    vector.length < 2 ||
    vector.length > 4096
  )
    return null
  let ss = 0
  for (const x of vector) {
    if (!Number.isFinite(x)) return null
    ss += x * x
  }
  if (!Number.isFinite(ss) || ss < 1e-12) return null
  const norm = Math.sqrt(ss)
  return Array.from(vector, (x) => x / norm)
}

function enoughAudio(samples) {
  if (!(samples instanceof Float32Array) || samples.length < rate * 1.2 || samples.length > rate * 40)
    return false
  // 排除静音、恒定值及过短片段。调用方仍需先做语音活动检测。
  let active = 0
  const frame = 320
  for (let p = 0; p + frame <= samples.length; p += frame) {
    let sum = 0,
      power = 0
    for (let k = p; k < p + frame; k++) {
      const x = samples[k]
      if (!Number.isFinite(x)) return false
      sum += x
      power += x * x
    }
    if (power / frame - (sum / frame) ** 2 > 0.002 ** 2) active++
  }
  return active >= 36 && active * frame >= samples.length * 0.2
}

function embed(samples) {
  if (!enoughAudio(samples)) return null
  try {
    if (!extractor) {
      const model = path.join(runtime, 'models', asset.name)
      if (!matches(model, asset)) return null
      const { SpeakerEmbeddingExtractor } = require(path.join(runtime, 'node_modules', 'sherpa-onnx-node'))
      extractor = new SpeakerEmbeddingExtractor({ model, provider: 'cpu', numThreads: 2, debug: 0 })
    }
    const stream = extractor.createStream()
    stream.acceptWaveform({ sampleRate: rate, samples: new Float32Array(samples) })
    stream.inputFinished()
    if (!extractor.isReady(stream)) return null
    // Electron 沙箱不允许把 native 管理的内存挂接到 V8。
    const vector = extractor.compute(stream, false)
    return vector && vector.length === extractor.dim ? normalize(vector) : null
  } catch {
    // 模型、运行库或输入异常不能阻断普通转写。
    return null
  }
}

function cosine(a, b) {
  return a.reduce((sum, x, i) => sum + x * b[i], 0)
}

function createCluster() {
  // 每次接诊新建。仅保留两个中心向量，不写磁盘，也不支持跨接诊匹配。
  const centers = []
  function assign(vector) {
    const v = normalize(vector)
    if (!v || (centers.length && centers[0].length !== v.length)) return unknown
    if (centers.length === 0) {
      centers.push(v)
      return '说话人1'
    }
    const a = cosine(centers[0], v)
    if (centers.length === 1 && a < 0.24) {
      centers.push(v)
      return '说话人2'
    }
    const b = centers.length === 2 ? cosine(centers[1], v) : -1
    const best = Math.max(a, b)
    // 双阈值和最小间隔只用于仿真实验，真实设备、噪声和人群需另行验证。
    // 只有一个参考声线时，不能用另一个中心排除相似声音，故更严格。
    if (best < (centers.length === 1 ? 0.75 : 0.6) || Math.abs(a - b) < 0.2) return unknown
    const index = a >= b ? 0 : 1
    if (best > 0.75) {
      const old = centers[index]
      centers[index] = normalize(old.map((x, i) => 0.86 * x + 0.14 * v[i])) || old
    }
    return '说话人' + (index + 1)
  }
  return { assign }
}

// 真实双人问诊的角色判定：先用两声线聚类，再用内容兜底；家属转述单独归“家属”。
// 这里只处理文字和聚类标签，不推断声纹身份，也不写磁盘。
const familySubject =
  /(?:我|俺)(?:家|的)?(?:小)?(?:孙子|孙女|外孙(?:女)?|儿子|女儿|孩子|小孩|宝宝|老伴|对象|爱人|丈夫|妻子|妈|爸|母亲|父亲|爷爷|奶奶|姥姥|姥爷|哥哥?|姐姐?|弟弟?|妹妹?)|(?:家属|家人)(?:说|讲|描述)/
const thirdParty =
  /(?:他|她)(?:说|讲|觉得|最近|一直|总|老是|眼睛|眼|看东西|看|疼|痛|红|痒|流泪|看不清|模糊|不舒服|有黑影)/
const doctorAddress =
  /[你您](?:们)?(?:哪|哪里|哪儿|有没有|是不是|怎么|多久|多长|几天|什么时候|以前|平时|现在|看|感觉|觉得|用|点|去过|做过|还有|过敏|血压|血糖|视力|疼|痛|红|痒)/
const doctorQuestion =
  /(?:有没有|是否|有无|哪里不舒服|哪儿不舒服|怎么不舒服|多久了|多长时间了|几天了|做过什么检查|用过什么药|家族史|既往史|过敏史|视力怎么样|眼压多少|疼不疼|痛不痛|痒不痒|看得清吗|哪只眼|左眼还是右眼|单眼还是双眼|几岁|多大年纪)/
const doctorDirective =
  /(?:去(?:查|测|做|拍|验)|查(?:个|一下|下)?(?:眼压|视力|裂隙灯|眼底|OCT|B超)|测(?:一下|个)?(?:眼压|视力)|看(?:这里|这儿|我手指|灯)|睁(?:大)?眼|闭眼|向上看|向下看|往上看|往下看|别眨眼|眨眨眼|放松|坐好|请坐|请把|遮住|挡住|张嘴|滴(?:一下)?(?:麻药|眼药水)|我看看|我看一下|看一下|跟我来)/i
const patientFirst =
  /^(?:我|俺)|(?:^|[，,。；;！？?\s])(?:我|俺)(?:最近|这几天|今天|昨天|前天|一直|总|老是|左眼|右眼|双眼|两只眼|眼睛|眼|看东西|看|疼|痛|红|痒|流泪|怕光|畏光|有|对|以前|小时候|做过|吃过|滴过|用|是|家)/
const patientSymptom =
  /(?:看不清|视物模糊|看东西模糊|眼红|眼睛红|眼痛|眼睛疼|眼胀|眼睛胀|流泪|怕光|畏光|有黑影|黑影飘|飞蚊|重影|干涩|异物感|眼屎|分泌物|眼睛痒|眼痒|眼睛疼|眼睛痛)/
const patientHistory =
  /(?:高血压|糖尿病|心脏病|冠心病|鼻炎|做过手术|换过晶体|白内障|青光眼|过敏史|药物过敏|没有过敏|否认过敏|身体(?:还)?(?:行|好|可以|挺好))/
const patientDuration =
  /(?:疼|痛|红|痒|看不清|模糊|流泪|有黑影|难受|不舒服|干涩|异物感)(?:了)?(?:[零〇一二两三四五六七八九十\d半]+|好几个)(?:多)?(?:天|日|周|个?月|年|小时|分钟)/

function scoreTurn(text) {
  const s = String(text || '').replace(/\s+/g, '')
  const family = familySubject.test(s) || thirdParty.test(s) ? 1 : 0
  let doctor = 0
  if (doctorAddress.test(s)) doctor += 2
  if (doctorQuestion.test(s)) doctor += 2
  if (doctorDirective.test(s)) doctor += 2
  if (/[？?]$/.test(s) && /(?:吗|呢|么|多久|几天|哪|有没有|是不是|疼不疼|痛不痛|痒不痒)/.test(s)) doctor += 1
  let patient = 0
  if (patientFirst.test(s)) patient += 2
  if (patientSymptom.test(s)) patient += 1
  if (patientHistory.test(s)) patient += 1
  if (patientDuration.test(s)) patient += 1
  return { family, doctor, patient }
}

function inferRoleByContent(text) {
  const s = String(text || '').replace(/\s+/g, '').trim()
  if (!s) return unknown
  if (familySubject.test(s)) return '家属'
  const score = scoreTurn(s)
  if (score.doctor > 0 && score.doctor >= score.patient) return '医生'
  if (thirdParty.test(s)) return '家属'
  if (score.patient > 0) return '患者'
  return unknown
}

function assignRoles(turns) {
  const list = Array.isArray(turns) ? turns : []
  const speakers = [...new Set(list.map((t) => t?.speaker).filter((s) => /^说话人\d+$/.test(String(s || ''))))]
  const mapped = new Map()
  let reliable = false
  if (speakers.length === 2) {
    const totals = speakers.map((sp) => {
      const rows = list.filter((t) => t?.speaker === sp)
      return rows.reduce(
        (sum, t) => {
          const score = scoreTurn(t.text)
          return {
            doctor: sum.doctor + (score.family ? 0 : score.doctor),
            patient: sum.patient + (score.family ? 0 : score.patient),
          }
        },
        { doctor: 0, patient: 0 },
      )
    })
    const net = totals.map((v) => v.doctor - v.patient * 0.8)
    if (net[0] > 0.8 && net[1] < -0.8) {
      mapped.set(speakers[0], '医生')
      mapped.set(speakers[1], '患者')
      reliable = true
    } else if (net[1] > 0.8 && net[0] < -0.8) {
      mapped.set(speakers[1], '医生')
      mapped.set(speakers[0], '患者')
      reliable = true
    }
  }
  return list.map((t) => {
    const contentRole = inferRoleByContent(t?.text)
    let role = contentRole
    if (contentRole !== '家属' && reliable && mapped.has(t?.speaker)) role = mapped.get(t.speaker)
    else if (contentRole === unknown && reliable && mapped.has(t?.speaker)) role = mapped.get(t.speaker)
    return { ...t, role }
  })
}

module.exports = { embed, createCluster, inferRoleByContent, scoreTurn, assignRoles, unknown }
