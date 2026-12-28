'use strict'
const {
  app,
  dialog,
  BrowserWindow,
  ipcMain,
  desktopCapturer,
  Menu,
  session,
  utilityProcess,
  screen,
  systemPreferences,
  safeStorage,
  globalShortcut,
} = require('electron')
const path = require('node:path'),
  fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { home, runtime } = require('../runtime/paths.cjs')
const { labels } = require('./lib/controls.cjs')
const { createPicker } = require('./lib/picker.cjs')
const { createThumbnails } = require('./lib/thumbnails.cjs')
const { listWindows, createWindowCapture } = require('./lib/windows.cjs')
const vision = require('./lib/vision.cjs')
const isolated = require('./lib/isolated.cjs')
const { runScreen } = require('./lib/cua-screen.cjs')
const refs = require('./lib/references.cjs'),
  speech = require('./lib/speech.cjs')
const { requestOf } = require('./lib/requests.cjs')
const preferences = require('./lib/settings.cjs').create({ home, safeStorage })
const thumbnails = createThumbnails({ desktopCapturer })
const windowCapture = createWindowCapture({ desktopCapturer })
const providers = require('./lib/providers.cjs')
const proofread = require('./lib/proofread.cjs')
const qwenProvider = require('./lib/qwen-provider.cjs')
const dir = path.join(home, 'books')
const embedded = process.argv.includes('--clinic-dsh')
app.setName('门诊听记')
fs.mkdirSync(home, { recursive: true })
app.setPath('userData', path.join(home, 'desktop'))
app.commandLine.appendSwitch('force-renderer-accessibility')
const panelFile = path.join(__dirname, 'panel/index.html')
const patientFile = path.join(__dirname, '../simulator/index.html')
const demo = fs.readFileSync(path.join(__dirname, '../examples/demo.txt'), 'utf8').trim()
let panel,
  client,
  targets,
  localService,
  worker,
  cluster,
  saveBounds,
  connected = {},
  seq = 0
const pending = new Map()
const send = (q) => {
  if (embedded) process.stdout.write('CLINICLAB:' + JSON.stringify(q) + '\n')
}
async function approve(message) {
  if (!panel || panel.isDestroyed()) return false
  const result = await dialog.showMessageBox(panel, {
    type: 'question',
    title: 'DSH Computer Use',
    message: '请核对授权对象与操作范围',
    detail: message + '\n\n仅处理模拟资料。同一连接内可连续填写和撤销。断开窗口、关闭助手或切换会话后授权失效。',
    buttons: ['取消', '本次连接允许'], cancelId: 0, defaultId: 0,
  })
  return result.response === 1
}
function release() {
  if (embedded) send({ action: 'releaseCUA' })
  localService?.stop()
  localService = null
}
async function remote(params) {
  // Always run computer use from this freshly started Electron main process.
  // In the embedded /clinic window the DSH host that spawned us keeps plugin
  // modules loaded from the moment DSH started, so routing 'cua' back through
  // host('cua') would keep executing an outdated copy of cua-screen.cjs after
  // the app is updated. The consent dialog below is the same one DSH's own
  // isolated service showed through the host.
  const askAccess = async (message, labels) => {
    const yes = labels.find((l) => ['本会话允许', 'Allow for this session'].includes(l))
    return yes && await approve(message) ? yes : null
  }
  return runScreen(params, AbortSignal.timeout(90000), () => localService ??= isolated.isolated(askAccess))
}
function show() {
  for (const win of [client, panel])
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
    }
}
function settle({ id, error, value }) {
  const task = pending.get(id)
  if (!task) return
  pending.delete(id)
  clearTimeout(task.timer)
  if (error) task.reject(Error(error))
  else task.resolve(value)
}
function ask(send, q) {
  return new Promise((resolve, reject) => {
    const id = ++seq,
      timer = setTimeout(() => settle({ id, error: '操作超时，已停止，请核对工作站。' }), 95000)
    pending.set(id, { resolve, reject, timer })
    send({ ...q, id })
  })
}
function connectHost() {
  if (!embedded) return
  let buffer = ''
  const receive = (line) => {
    let reply
    try {
      reply = JSON.parse(line)
    } catch {
      return
    }
    if (reply.event === 'connected') connected = reply
    else if (reply.event === 'show') show()
    else if (reply.event === 'access') {
      const respond = (approved) => send({ action: 'accessAnswer', key: reply.key, approved })
      approve(reply.message).then(respond, () => respond(false))
    } else settle(reply)
  }
  const input = fs.createReadStream('', { fd: 3, encoding: 'utf8' })
  input.on('data', (chunk) => {
    buffer += chunk
    for (let end; (end = buffer.indexOf('\n')) >= 0; ) {
      receive(buffer.slice(0, end).replace(/\r$/, ''))
      buffer = buffer.slice(end + 1)
    }
  })
  input.on('end', () => app.quit())
  send({ action: 'hello' })
}
async function host(action, data) {
  if (!embedded || !connected.event) throw Error('请从 DSH 的 /clinic 启动此功能。')
  return ask(send, { action, ...data })
}
function wavBuffer(samples) {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(b.length - 44, 40)
  samples.forEach((v, i) => b.writeInt16LE(Math.round(32767 * Math.min(1, Math.max(-1, v))), 44 + 2 * i))
  return b
}
function wav(samples) {
  return wavBuffer(samples).toString('base64')
}
async function recognize({ samples, group }) {
  if (!(samples instanceof Float32Array) || samples.length > 16000 * 40 || samples.length < 1600)
    throw Error('无效音频分段。')
  const config = preferences.load().asr,
    engine = config.mode
  if (!worker) {
    worker = utilityProcess.fork(path.join(__dirname, 'lib/asr.cjs'), [], { serviceName: '门诊听记本地转写' })
    worker.on('message', settle)
    worker.on('exit', () => {
      worker = null
      for (const id of pending.keys()) settle({ id, error: '语音进程已退出，请检查本地模型。' })
    })
  }
  const boundCluster = cluster
  let local = { text: '', vector: [] }
  let text
  if (engine === 'local') {
    const profile = preferences.resolveLocal()
    if (profile.modelType === 'qwen3-asr')
      text = await qwenProvider.transcribeWav(wavBuffer(samples), profile)
    else {
      local = await ask((q) => worker.postMessage(q), {
        samples,
        onlySpeaker: false,
        group,
        local: profile,
      })
      text = local.text
    }
  } else if (engine === 'dsh') text = await host('asr', { audio: wav(samples) })
  else if (engine === 'api') {
    const profile = preferences.resolveApi('asr')
    text = await providers.transcribe({ ...profile, audio: wavBuffer(samples) })
    if (!text) throw Error('ASR 供应商没有返回文字，请检查模型、语言和音频格式。')
  } else throw Error('未配置 ASR 转写引擎。')
  const speaker = group && local.vector?.length && boundCluster ? boundCluster.assign(local.vector) : '未区分'
  return { text, speaker }
}
function resetCluster() {
  try {
    cluster = require('./lib/speaker.cjs').createCluster()
  } catch {
    cluster = null
  }
}
function compact(on) {
  if (on && !saveBounds) {
    saveBounds = panel.getBounds()
    panel.setMinimumSize(295, 62)
    panel.setBounds({ x: saveBounds.x + saveBounds.width - 318, y: saveBounds.y, width: 318, height: 62 })
  } else if (!on && saveBounds) {
    const { workArea: r } = screen.getDisplayMatching(panel.getBounds())
    const p = panel.getBounds()
    panel.setMinimumSize(360, 510)
    panel.setBounds({
      ...saveBounds,
      x: Math.max(r.x, Math.min(r.x + r.width - saveBounds.width, p.x + p.width - saveBounds.width)),
      y: Math.min(r.y + r.height - saveBounds.height, Math.max(r.y, p.y)),
    })
    saveBounds = null
  }
}
function safeWindow(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.key === 'Escape' && input.type === 'keyDown') {
      targets?.stop()
      if (!panel.isDestroyed()) panel.webContents.send('progress', { stop: true })
    }
  })
}
app
  .whenReady()
  .then(async () => {
    connectHost()
    const { x, y, width: w, height: h } = screen.getPrimaryDisplay().workArea
    const gap = 10,
      pw = Math.min(472, Math.max(375, Math.round(w * 0.329))),
      cw = Math.max(630, w - pw - 3 * gap)
    const ph = Math.max(520, Math.min(h - 2 * gap, 950))
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
        {
          label: '编辑',
          submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'].map((role) => ({ role })),
        },
        { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'close' }] },
      ]),
    )
    const opts = {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      partition: 'clinic-session',
    }
    panel = new BrowserWindow({
      x: x + w - pw - gap,
      y: y + gap,
      width: pw,
      height: ph,
      minWidth: 360,
      minHeight: 510,
      frame: false,
      show: false,
      alwaysOnTop: false,
      backgroundColor: '#f6f9f8',
      webPreferences: { ...opts, preload: path.join(__dirname, 'preload.cjs') },
    })
    safeWindow(panel)
    panel.on('closed', () => app.quit())
    const ses = session.fromPartition(opts.partition)
    const mic = (wc, permission) =>
      wc === panel.webContents && permission === 'media' && wc.getURL() === pathToFileURL(panelFile).href
    ses.setPermissionRequestHandler((wc, p, answer, details) =>
      answer(mic(wc, p) && !details.mediaTypes?.includes('video')),
    )
    ses.setPermissionCheckHandler((wc, p) => mic(wc, p))
    async function openSimulator() {
      if (client && !client.isDestroyed()) {
        show()
        return client.webContents
      }
      const win = new BrowserWindow({
        x: x + gap, y: y + gap, width: cw, height: h - 2 * gap,
        minWidth: 610, minHeight: 470, show: false,
        backgroundColor: '#d7dfe8', webPreferences: opts,
      })
      client = win
      const web = win.webContents
      safeWindow(win)
      win.on('closed', () => {
        if (client === win) client = null
        targets.closed(web)
      })
      try {
        await win.loadURL(pathToFileURL(patientFile).href)
        await web.insertCSS('.clinic-preview::placeholder{color:#087968!important;opacity:.86!important}.clinic-preview:placeholder-shown{background-color:#e7f8f1!important}')
        await web.executeJavaScript(
          `document.getElementById('patient').addEventListener('change',()=>{for(const el of document.querySelectorAll('.clinic-preview')){el.placeholder='';el.classList.remove('clinic-preview')}})`,
        )
        show()
        return web
      } catch (err) {
        if (!win.isDestroyed()) win.destroy()
        throw err
      }
    }
    targets = createPicker({
      openSimulator, remote, release,
      listWindows: () => listWindows(),
      capture: (windows) => thumbnails.capture(windows),
      look: (target) => lookAtWindow(target),
      ownPids: [process.pid],
      notify: (info) => { if (!panel.isDestroyed()) panel.webContents.send('progress', info) },
    })
    resetCluster()
    const speechInstalled = () =>
        require('../runtime/models.json').every((a) => fs.existsSync(path.join(runtime, 'models', a.name))),
      capabilities = () => ({
        localAsrReady: speechInstalled(),
        dshAsrReady: ['standby', 'ready'].includes(connected.speech),
        dshLlm: connected.model || null,
        cua: !!connected.cua,
        encryptionAvailable: !!safeStorage?.isEncryptionAvailable?.(),
      }),
      settingsInfo = () => preferences.publicSettings(capabilities()),
      llmTarget = (mode) => {
        preferences.load()
        const config = preferences.publicSettings().llm
        if ((mode || config.mode) === 'dsh') {
          if (!connected.model)
            return {
              mode: 'dsh',
              name: 'DSH 当前模型',
              provider: 'DSH',
              model: '',
              ready: false,
              reason: connected.event ? '请用 /clinic 启动以绑定当前会话模型。' : '请从 DSH 启动门诊听记。',
            }
          return {
            mode: 'dsh',
            name: 'DSH 当前模型',
            provider: connected.model.provider,
            model: connected.model.model,
            ready: true,
          }
        }
        const profile = config.profiles.find((p) => p.id === config.activeProfileId)
        if (!profile?.baseUrl || !profile?.model)
          return {
            mode: 'api',
            name: profile?.name || 'API 大语言模型',
            provider: profile?.name || 'API',
            model: profile?.model || '',
            ready: false,
            reason: '请在助手设置中选择并完善 API 模型配置。',
          }
        const needsKey = new URL(profile.baseUrl).hostname === 'api.deepseek.com' && !profile.hasKey
        return {
          mode: 'api',
          name: profile.name,
          provider: profile.name,
          model: profile.model,
          baseUrl: profile.baseUrl,
          ready: !needsKey,
          reason: needsKey ? '请在语言模型设置中填写 DeepSeek API Key。' : '',
        }
      }
    async function lookAtWindow(target) {
      const llm = llmTarget()
      if (!llm.ready) throw Error(llm.reason || '请先配置语言模型。可改开内置模拟病历。')
      const shot = await windowCapture.shot(target.hwnd)
      const prompt = vision.imagePrompt(shot.width, shot.height)
      let raw
      if (llm.mode === 'dsh') {
        raw = await host('vision', {
          prompt, image: shot.buffer.toString('base64'), mime: shot.mime,
        })
      } else {
        const profile = preferences.resolveApi('llm')
        raw = await providers.chat({
          ...profile,
          purpose: 'vision',
          temperature: 0.1,
          maxTokens: 1600,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              { type: 'image_url', image_url: { url: 'data:' + shot.mime + ';base64,' + shot.buffer.toString('base64') } },
            ],
          }],
        })
      }
      const seen = vision.parse(raw, shot)
      return seen
    }
    const routes = {
      async info() {
        const llm = llmTarget()
        return {
          labels,
          demo,
          dsh: !!connected.event,
          model: llm.ready ? llm : null,
          llm,
          settings: settingsInfo(),
          cua: embedded ? !!connected.cua : !!isolated.launcher(),
          localVoice: connected.speech,
          speakers:
            !!cluster && fs.existsSync(path.join(runtime, 'models', require('../runtime/speaker.json').name)),
          speechInstalled: speechInstalled(),
          pdf: refs.pdfAvailable(),
          state: await targets.inspect(),
        }
      },
      settings: () => settingsInfo(),
      async chooseModelDir() {
        const result = await dialog.showOpenDialog(panel, {
          title: '选择本地 ASR 模型目录',
          properties: ['openDirectory'],
        })
        return result.canceled ? '' : result.filePaths[0] || ''
      },
      async choosePythonExe() {
        const result = await dialog.showOpenDialog(panel, {
          title: '选择 Qwen3-ASR 的 Python 解释器',
          properties: ['openFile'],
          filters: process.platform === 'win32' ? [{ name: 'Python', extensions: ['exe'] }] : [],
        })
        return result.canceled ? '' : result.filePaths[0] || ''
      },
      saveSettings(value) {
        preferences.save(value)
        return { settings: settingsInfo(), llm: llmTarget() }
      },
      async testLlm(draft) {
        if (draft?.mode === 'dsh') {
          if (!connected.model) throw Error('请先绑定 DSH 会话模型。')
          return { ok: true, message: 'DSH 会话已绑定，未发起模型请求。' }
        }
        const profile = preferences.resolveApi('llm', draft?.activeProfileId, draft)
        const reply = await providers.chat({
          ...profile,
          purpose: 'test',
          messages: [{ role: 'user', content: '只回复 OK' }],
          maxTokens: 8,
        })
        return { ok: true, message: '模型连接成功，返回：' + reply.slice(0, 40) }
      },
      async testAsr() {
        const config = preferences.load().asr
        if (config.mode === 'local') {
          const profile = preferences.resolveLocal()
          if (profile.modelType === 'qwen3-asr') {
            qwenProvider.validate(profile)
            await qwenProvider.transcribeWav(providers.silenceWav(1000), profile)
          } else require('./lib/asr.cjs').buildRecognizerConfig(profile)
          return {
            ok: true,
            message: '本地模型配置与文件可用：' + profile.name + '（' + profile.modelType + '）。',
          }
        }
        if (config.mode === 'dsh') {
          if (!['standby', 'ready'].includes(connected.speech)) throw Error('DSH 本地 ASR 尚未就绪。')
          return { ok: true, message: 'DSH 本地 SenseVoice 可用。' }
        }
        const profile = preferences.resolveApi('asr')
        const text = await providers.transcribe({ ...profile, audio: providers.silenceWav(1000) })
        return { ok: true, message: 'ASR 接口连接成功，测试静音返回 ' + text.length + ' 字。' }
      },
      inspect: () => targets.inspect(),
      target: (q) => targets.select(q),
      cancelSelection: () => targets.cancelSelection(),
      preview: (q) => targets.preview(q),
      async batch(q) {
        const external = (await targets.inspect()).source === 'cua'
        const registered = external && globalShortcut.register('Escape', () => targets.stop())
        if (external && !registered) throw Error('无法注册 Esc 停止键，未开始填写。')
        try {
          return await targets.batch(q)
        } finally {
          if (registered) globalShortcut.unregister('Escape')
        }
      },
      stop: () => targets.stop(),
      clear() {
        targets.clear()
        resetCluster()
      },
      show,
      compact,
      moveLock(on) {
        panel.setMovable(!on)
        return !panel.isMovable()
      },
      quit: () => app.quit(),
      async bindSessionModel() {
        const target = await host('bindModel')
        connected.model = target
        const llm = llmTarget('dsh')
        return { llm, model: llm.ready ? llm : null }
      },
      async model({ turns, fields, task, target: expected }) {
        const text = speech.extract(turns).turns
        const size = text.reduce((n, t) => n + t.text.length, 0)
        if (!size || size > 18000) throw Error('模型整理限 1–18000 字。')
        const target = llmTarget()
        if (!target.ready) throw Error(target.reason || '当前模型配置不可用。')
        if (expected && ['mode', 'model', 'provider', 'baseUrl'].some((k) => expected[k] !== target[k]))
          throw Error('模型配置已变化，请重新确认。')
        const correcting = task === 'proofread'
        if (target.mode === 'dsh')
          return host('model', { text, fields: correcting ? undefined : fields, task })
        const profile = preferences.resolveApi('llm')
        const output = await providers.chat({
          ...profile,
          purpose: correcting ? 'proofread' : 'extract',
          structured: true,
          messages: [
            { role: 'user', content: correcting ? proofread.prompt(text) : speech.buildPrompt(text, fields) },
          ],
        })
        return correcting ? proofread.parse(output, text) : speech.normalizeModel(output, text, fields)
      },
      extract: (text) => {
        const data = speech.extract(Array.isArray(text) ? text : String(text).slice(0, 36000))
        data.request = requestOf(data.turns.at(-1))
        return data
      },
      mic: async () =>
        process.platform !== 'darwin' || (await systemPreferences.askForMediaAccess('microphone')),
      recognize,
      search: (query) => refs.search(String(query).slice(0, 200), { dir, limit: 7 }),
      importBook: (q) => refs.importBook(q, dir),
      books: () => refs.listBooks(dir),
      removeBook: (id) => refs.removeBook(id, dir),
    }
    ipcMain.handle('clinic', async (e, k, q) => {
      if (
        e.sender !== panel.webContents ||
        e.senderFrame !== panel.webContents.mainFrame ||
        !Object.hasOwn(routes, k)
      )
        throw Error('无法访问门诊听记')
      try {
        return { data: await routes[k](q) }
      } catch (err) {
        return { error: err.message || '操作失败' }
      }
    })
    await panel.loadURL(pathToFileURL(panelFile).href)
    show()
    send({ action: 'ready' })
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
app.on('before-quit', () => {
  targets?.stop()
  worker?.kill()
  qwenProvider.stopAll()
})
