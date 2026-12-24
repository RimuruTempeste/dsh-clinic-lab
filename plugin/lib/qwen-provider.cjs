'use strict'
const { spawn } = require('node:child_process'),
  fs = require('node:fs'),
  path = require('node:path')

const prefix = 'CLINICLAB_QWEN:',
  workers = new Map()

function configKey(profile) {
  return JSON.stringify([
    profile.pythonPath,
    profile.modelDir,
    profile.provider || 'cpu',
    profile.dtype || 'float32',
    profile.threads || 4,
    profile.maxNewTokens || 512,
  ])
}

function validate(profile) {
  if (!profile.pythonPath || !fs.existsSync(profile.pythonPath))
    throw Error('Qwen3-ASR 的 Python 解释器不存在，请填写专用环境的 python.exe 绝对路径。')
  if (!profile.modelDir || !fs.existsSync(path.join(profile.modelDir, 'config.json')))
    throw Error('Qwen3-ASR 模型目录无效，应包含 config.json 与 model.safetensors。')
  if (!fs.existsSync(path.join(profile.modelDir, 'model.safetensors')))
    throw Error('Qwen3-ASR 模型目录缺少 model.safetensors。')
}

function ensureWorker(profile) {
  validate(profile)
  const key = configKey(profile)
  if (workers.has(key)) return workers.get(key)
  const script = path.join(__dirname, 'qwen-asr-worker.py'),
    proc = spawn(
      profile.pythonPath,
      [
        '-u',
        script,
        '--model-dir',
        profile.modelDir,
        '--device',
        profile.provider === 'cuda' ? 'cuda' : 'cpu',
        '--dtype',
        profile.dtype || 'float32',
        '--threads',
        String(profile.threads || 4),
        '--max-new-tokens',
        String(profile.maxNewTokens || 512),
      ],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HF_HUB_OFFLINE: '1',
          TRANSFORMERS_OFFLINE: '1',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
        },
      },
    )
  const worker = {
    proc,
    pending: new Map(),
    serial: 0,
    stderr: '',
    ready: null,
    rejectReady: null,
  }
  worker.ready = new Promise((resolve, reject) => {
    worker.resolveReady = resolve
    worker.rejectReady = reject
  })
  const fail = (message) => {
    if (!worker.failed) {
      worker.failed = message
      worker.rejectReady(Error(message))
    }
    for (const task of worker.pending.values()) {
      clearTimeout(task.timer)
      task.reject(Error(message))
    }
    worker.pending.clear()
    if (workers.get(key) === worker) workers.delete(key)
  }
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk) => {
    buffer += chunk
    for (let end; (end = buffer.indexOf('\n')) >= 0; ) {
      const line = buffer.slice(0, end).replace(/\r$/, '')
      buffer = buffer.slice(end + 1)
      if (!line.startsWith(prefix)) continue
      let message
      try {
        message = JSON.parse(line.slice(prefix.length))
      } catch {
        continue
      }
      if (message.type === 'ready') {
        worker.resolveReady()
      } else if (message.type === 'error' && message.id == null) {
        fail(message.message || 'Qwen3-ASR 加载失败。')
      } else if (message.id != null) {
        const task = worker.pending.get(message.id)
        if (!task) continue
        worker.pending.delete(message.id)
        clearTimeout(task.timer)
        if (message.type === 'result') task.resolve(String(message.text || '').trim())
        else task.reject(Error(message.message || 'Qwen3-ASR 推理失败。'))
      }
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk) => {
    worker.stderr = (worker.stderr + chunk).slice(-6000)
  })
  proc.once('error', (error) => fail('Qwen3-ASR Python 启动失败：' + error.message))
  proc.once('exit', (code) => {
    fail('Qwen3-ASR 进程已退出（' + code + '）。' + worker.stderr.slice(-800))
  })
  proc.stdin.on('error', () => {})
  workers.set(key, worker)
  return worker
}

async function transcribeWav(wav, profile) {
  const worker = ensureWorker(profile)
  const ready = await Promise.race([
    worker.ready,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('Qwen3-ASR 模型加载超时，请检查 Python 环境、内存和模型目录。')), 180000).unref(),
    ),
  ])
  void ready
  const id = ++worker.serial
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.pending.delete(id)
      reject(Error('Qwen3-ASR 推理超时。'))
    }, 180000)
    timer.unref()
    worker.pending.set(id, { resolve, reject, timer })
    worker.proc.stdin.write(
      JSON.stringify({
        id,
        language: profile.language || 'zh',
        wav: Buffer.from(wav).toString('base64'),
      }) + '\n',
    )
  })
}

function stopAll() {
  for (const worker of workers.values())
    if (!worker.proc.killed) {
      try {
        worker.proc.stdin.end()
        worker.proc.kill()
      } catch {}
    }
  workers.clear()
}

module.exports = { transcribeWav, stopAll, validate }
