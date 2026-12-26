import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync } from 'node:fs'
import paths from './runtime/paths.cjs'
import speech from './plugin/lib/speech.cjs'
import proofread from './plugin/lib/proofread.cjs'
import cuaScreen from './plugin/lib/cua-screen.cjs'
import isolatedCUA from './plugin/lib/isolated.cjs'

export const name = 'clinic-lab'
export const inject = ['commands', 'agents', 'tools', 'llm']
export function apply(ctx) {
  let child,
    owner,
    service,
    question,
    serial = 0
  function release() {
    question?.answer(null)
    service?.stop()
    service = null
  }
  const pending = new Map()
  function abort() {
    release()
    for (const c of pending.values()) c.abort()
    pending.clear()
  }
  function dispose() {
    abort()
    if (child && !child.killed) child.kill()
    child = null
    owner = null
  }
  ctx.effect(() => dispose)
  const command = {
    definitionId: 'dsh-plugin-clinic-lab',
    name: 'clinic',
    description: '打开门诊听记 · 独立病历悬浮窗',
    async handler({ agent, rawInput }) {
      if (rawInput?.trim())
        return { kind: 'error', text: '请直接输入 /clinic，模拟问诊内容请在本地浮窗内录入。' }
      if (child) {
        if (agent && owner && owner !== agent)
          return { kind: 'error', text: '其他会话正在使用门诊听记，请先结束当前仿真。' }
        child.stdio[3].write('{"event":"show"}\n')
        return { kind: 'success', text: '已唤起门诊听记。' }
      }
      if (!paths.ready() || !existsSync(paths.entry))
        return { kind: 'error', text: '请检查试用包是否完整解压。使用源码时请先执行 npm run setup。' }
      try {
        const proc = spawn(paths.electron, [paths.entry, '--clinic-dsh'], {
          env: paths.env(),
          stdio: ['ignore', 'pipe', 'ignore', 'pipe'],
        })
        child = proc
        owner = agent || null
        let boundAgent = agent || null
        let route = boundAgent?.model?.current?.() || boundAgent?.options || {}
        let model = route.provider && route.model ? { provider: route.provider, model: route.model } : null
        const send = (obj) => {
          if (child === proc && proc.stdio[3].writable) proc.stdio[3].write(JSON.stringify(obj) + '\n')
        }
        const askSession = (message, labels) =>
          new Promise((resolve) => {
            const label = labels.find((v) => ['本会话允许', 'Allow for this session'].includes(v))
            if (!label || question || child !== proc || !message)
              return resolve(null)
            const key = ++serial
            question = {
              key,
              answer: (yes) => {
                question = null
                resolve(yes === true ? label : null)
              },
            }
            send({ event: 'access', key, message })
          })
        const connection = () => (service ??= isolatedCUA.isolated(askSession))
        proc.stdio[3].on('error', () => {})
        const ready = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 18000)
          function finish(result) {
            clearTimeout(timer)
            resolve(result)
          }
          function stop() {
            if (child === proc) {
              abort()
              child = null
              owner = null
            }
            finish(false)
          }
          proc.once('error', stop)
          proc.once('exit', stop)
          createInterface({ input: proc.stdout }).on('line', async (line) => {
            if (!line.startsWith('CLINICLAB:') || child !== proc) return
            let q
            try {
              q = JSON.parse(line.slice(10))
            } catch {
              return
            }
            if (q.action === 'accessAnswer') {
              if (question && q.key === question.key) question.answer(q.approved)
              return
            }
            if (q.action === 'releaseCUA') {
              release()
              return
            }
            if (q.action === 'hello') {
              send({
                event: 'connected',
                model,
                speech: localSpeech(ctx)?.preparation.phase || null,
                cua: !!isolatedCUA.launcher() && !!ctx.get('cuaAccess') &&
                  (!boundAgent || !!ctx.get('tools')?.get('cua_run_code', boundAgent)),
              })
              return
            }
            if (q.action === 'ready') {
              finish(true)
              return
            }
            if (q.action === 'cancel') {
              abort()
              return
            }
            const controller = new AbortController()
            pending.set(q.id, controller)
            const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])
            try {
              if (q.action === 'asr') {
                const provider = localSpeech(ctx)
                if (!provider || !['ready', 'standby'].includes(provider.preparation.phase))
                  throw Error('DSH 本地语音未就绪，请在「语音输入」准备 SenseVoice 或选择助手本地模式。')
                const stt = ctx.get('speechToText'),
                  audio = Buffer.from(q.audio, 'base64')
                if (audio.length > 1300000) throw Error('语音分段过长。')
                const spec = stt.resolve({ providerId: 'sensevoice-local', language: 'zh', audio })
                if (spec.provider.info.location !== 'host-local') throw Error('只允许本地转写。')
                const value = await stt.transcribe(spec, signal)
                send({ id: q.id, value: value.text })
              } else if (q.action === 'bindModel') {
                const registry = ctx.get('agents') || ctx.agents,
                  live = registry?.list?.() || [],
                  target =
                    boundAgent && live.includes(boundAgent) ? boundAgent : live.length === 1 ? live[0] : null
                if (!target) {
                  if (!live.length) throw Error('当前没有活动的 DSH 会话。请先打开一个会话，再点击绑定。')
                  throw Error(
                    '当前有 ' +
                      live.length +
                      ' 个活动 DSH 会话，无法确定要绑定哪一个。请只保留目标会话后重试。',
                  )
                }
                route = target.model?.current?.() || target.options || {}
                if (!route.provider || !route.model) throw Error('当前 DSH 会话尚未选择可用的语言模型。')
                boundAgent = target
                owner = target
                model = { provider: route.provider, model: route.model }
                send({
                  event: 'connected',
                  model,
                  speech: localSpeech(ctx)?.preparation.phase || null,
                  cua: !!isolatedCUA.launcher() && !!ctx.get('tools')?.get('cua_run_code', target),
                })
                send({ id: q.id, value: model })
              } else if (q.action === 'cua') {
                const value = await cuaScreen.viaHarness(ctx, boundAgent, q.params, signal, connection)
                send({ id: q.id, value })
              } else if (q.action === 'vision') {
                if (!model || !ctx.get('llm')) throw Error('当前 DSH 会话未提供模型。')
                const mime = q.mime === 'image/png' ? 'image/png' : q.mime === 'image/jpeg' ? 'image/jpeg' : ''
                if (typeof q.prompt !== 'string' || !q.prompt.trim() || q.prompt.length > 6000)
                  throw Error('窗口识别的提示内容无效。')
                const bytes = mime ? Buffer.from(String(q.image || ''), 'base64') : Buffer.alloc(0)
                if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw Error('窗口截图无效或过大。')
                const attachments = ctx.get('attachments')
                if (!attachments?.saveImage) throw Error('当前 DSH 版本不支持图片识别，请改用 API 模型。')
                const attachment = await attachments.saveImage({
                  data: new Uint8Array(bytes), mediaType: mime,
                  name: mime === 'image/png' ? 'clinic-window.png' : 'clinic-window.jpg',
                })
                let output = ''
                for await (const chunk of ctx.get('llm').stream({
                  ...model,
                  signal,
                  messages: [{
                    role: 'user',
                    content: [{ type: 'text', text: q.prompt }, { type: 'image', attachment }],
                  }],
                })) {
                  if (chunk.type === 'text-delta') output += chunk.text
                  if (chunk.type === 'error' || output.length > 12000)
                    throw Error('窗口识别返回异常，请重新选择窗口。')
                }
                if (!output) throw Error('模型没有返回窗口识别结果，请重试。')
                send({ id: q.id, value: output })
              } else if (q.action === 'model') {
                if (!model || !ctx.get('llm')) throw Error('当前 DSH 会话未提供模型。')
                if (
                  !Array.isArray(q.text) ||
                  !q.text.length ||
                  q.text.reduce((n, t) => n + t.text.length, 0) > 18000
                )
                  throw Error('模型整理限 1–18000 字。')
                const correcting = q.task === 'proofread'
                const prompt = correcting ? proofread.prompt(q.text) : speech.buildPrompt(q.text, q.fields)
                let output = ''
                for await (const chunk of ctx.get('llm').stream({
                  ...model,
                  signal,
                  messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
                })) {
                  if (chunk.type === 'text-delta') output += chunk.text
                  if (chunk.type === 'error' || output.length > 40000)
                    throw Error('模型返回异常，请使用本地草稿。')
                }
                if (!output) throw Error('模型没有返回文字，已保留本地结果。')
                send({
                  id: q.id,
                  value: correcting
                    ? proofread.parse(output, q.text)
                    : speech.normalizeModel(output, q.text, q.fields),
                })
              }
            } catch (err) {
              send({
                id: q.id,
                error:
                  q.action === 'model'
                    ? '模型整理失败，保留本地草稿。请检查 DSH 模型与网络。'
                    : String(err.message || err).slice(0, 180),
              })
            } finally {
              pending.delete(q.id)
            }
          })
        })
        if (!ready) {
          if (child === proc) dispose()
          return {
            kind: 'error',
            text: '浮窗启动失败，检查是否已有独立窗口运行，或运行 npm start 查看详情。',
          }
        }
        return { kind: 'success', text: '门诊听记已打开。只处理模拟资料，核对后才会填写。' }
      } catch (e) {
        dispose()
        return { kind: 'error', text: '门诊听记启动失败，请检查运行环境。' }
      }
    },
  }
  ctx.commands.register(command)

  if (typeof ctx.inject === 'function')
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(
        () =>
          webCtx.webServer.register({
            kind: 'exact',
            path: '/clinic-lab/api',
            handler: async (req, res) => {
              const send = (status, value) => {
                res.writeHead(status, {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Cache-Control': 'no-store',
                })
                res.end(JSON.stringify(value))
              }
              if (req.method !== 'POST') {
                res.setHeader('Allow', 'POST')
                return send(405, { ok: false, error: '仅支持 POST。' })
              }
              try {
                const result = await command.handler({ agent: null, rawInput: '' })
                if (result.kind === 'error') return send(200, { ok: false, error: result.text })
                return send(200, { ok: true, running: true, message: result.text })
              } catch (error) {
                return send(500, { ok: false, error: String(error?.message || error).slice(0, 180) })
              }
            },
          }),
        'clinic-lab: DSH UI launcher',
      )
    })
}

function localSpeech(ctx) {
  try {
    return ctx
      .get('speechToText')
      ?.snapshot()
      .providers.find((p) => p.id === 'sensevoice-local' && p.location === 'host-local')
  } catch {
    return null
  }
}
