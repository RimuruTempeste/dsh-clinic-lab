'use strict'
// Use only the bundled standalone CUA profile. The desktop conversation is
// persisted, and starting a PTC tool on it from a window has no open turn.
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const paths = require('../../runtime/paths.cjs')

function launcher() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null
  const mac = process.platform === 'darwin'
  const locations = [
    process.resourcesPath,
    mac ? '/Applications/DeepSeek Harness.app/Contents/Resources' : '',
  ].filter(Boolean)
  for (const resources of locations) {
    const bin = path.resolve(resources, '..', mac ? 'MacOS/DeepSeek Harness' : 'DeepSeek Harness.exe')
    const cli = path.join(
      resources,
      'app.asar',
      'dsh',
      'node_modules',
      '@deepseek-ai',
      'dsh-desktop-host',
      'lib',
      'cli.js',
    )
    if (fs.existsSync(bin) && fs.existsSync(path.join(resources, 'app.asar'))) return { bin, cli }
  }
  // DSH Desktop for Windows also ships as a Node launcher (no app.asar).
  if (!mac && process.env.LOCALAPPDATA) {
    const root = path.join(process.env.LOCALAPPDATA, 'Programs', 'DSH Desktop')
    try {
      const { nodePath: bin, dshEntry: cli } = JSON.parse(
        fs.readFileSync(path.join(root, 'config.json'), 'utf8').replace(/^\uFEFF/, ''),
      )
      if (path.isAbsolute(bin) && path.basename(bin).toLowerCase() === 'node.exe' &&
          path.isAbsolute(cli) && cli.endsWith(path.join('@deepseek-ai', 'dsh', 'lib', 'bin.js')) &&
          fs.existsSync(bin) && fs.existsSync(cli)) return { bin, cli }
    } catch {}
  }
  return null
}
function isolated(ask, launch = launcher()) {
  if (!launch) throw Error('没有找到 DSH 的独立电脑操作服务。')
  const cwd = path.join(paths.home, 'cua-workspace')
  fs.mkdirSync(cwd, { recursive: true })
  const child = spawn(launch.bin, ['--expose-internals', launch.cli, '--profile', 'cua-mcp'], {
    cwd,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...paths.env(), ELECTRON_RUN_AS_NODE: '1', DSH_CUA_CONSENT: 'elicit', DSH_CUA_WORKSPACE: cwd },
  })
  let serial = 0,
    closed = false
  const tasks = new Map()
  function stop() {
    if (closed) return
    for (const requestId of tasks.keys()) {
      send({ method: 'notifications/cancelled', params: { requestId, reason: '用户停止' } })
    }
    closed = true
    for (const t of tasks.values()) t.reject(Error('独立电脑操作已停止，请核对目标病历。'))
    tasks.clear()
    child.stdin.end()
    const timeout = setTimeout(() => {
      if (child.exitCode === null && !child.killed) child.kill()
    }, 2200)
    timeout.unref()
  }
  child.on('error', stop)
  child.on('exit', stop)
  child.stdin.on('error', stop)
  const send = (msg) => {
    if (!closed && child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }
  createInterface({ input: child.stdout }).on('line', async (line) => {
    if (closed) return
    let r
    try {
      r = JSON.parse(line)
    } catch {
      return
    }
    if (r.jsonrpc !== '2.0' || r.id == null) return
    if (r.method) {
      if (r.method === 'ping') return send({ id: r.id, result: {} })
      if (r.method !== 'elicitation/create')
        return send({ id: r.id, error: { code: -32601, message: 'Unsupported' } })
      const labels = r.params?.requestedSchema?.properties?.decision?.enum
      const message = r.params?.message
      let result = { action: 'cancel' }
      if (
        Array.isArray(labels) &&
        labels.length <= 6 &&
        labels.every((l) => typeof l === 'string') &&
        typeof message === 'string'
      ) {
        try {
          const decision = await ask(message, labels)
          if (labels.includes(decision)) result = { action: 'accept', content: { decision } }
        } catch {}
      }
      return send({ id: r.id, result })
    }
    const entry = tasks.get(r.id)
    if (!entry) return
    tasks.delete(r.id)
    if (r.error) entry.reject(Error('DSH 独立服务请求失败，请检查电脑操作服务。'))
    else entry.resolve(r.result)
  })
  function rpc(method, params) {
    if (closed) return Promise.reject(Error('DSH 独立服务已关闭。'))
    return new Promise((resolve, reject) => {
      const id = ++serial
      tasks.set(id, { resolve, reject })
      send({ id, method, params })
    })
  }
  let started
  async function ready() {
    const init = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: { elicitation: { form: {} } },
      clientInfo: { name: 'clinic-lab', version: '0.2.5' },
    })
    if (!['2025-06-18', '2025-11-25'].includes(init?.protocolVersion)) throw Error('独立服务协议不兼容。')
    send({ method: 'notifications/initialized' })
    const list = await rpc('tools/list', {})
    if (!list?.tools?.some((t) => t.name === 'cua_run_code')) throw Error('独立服务缺少电脑操作工具。')
    return list.tools.map((t) => t.name)
  }
  return {
    stop,
    ready: () => (started ??= ready()),
    async run(code, description, signal) {
      signal.throwIfAborted()
      signal.addEventListener('abort', stop, { once: true })
      try {
        await (started ??= ready())
        const result = await rpc('tools/call', { name: 'cua_run_code', arguments: { code, description } })
        if (result?.isError) throw Error('DSH 操作未完成，请检查授权和窗口状态。')
        return (result?.content || [])
          .filter((v) => v.type === 'text')
          .map((v) => v.text)
          .join('\n')
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
  }
}
module.exports = { isolated, launcher }
