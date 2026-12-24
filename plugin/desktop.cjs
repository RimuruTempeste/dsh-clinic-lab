'use strict'
const {
  app,
  dialog,
  BrowserWindow,
  ipcMain,
  Menu,
  session,
  utilityProcess,
  screen,
  systemPreferences,
  safeStorage,
  nativeImage,
} = require('electron')
const path = require('node:path'),
  fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { home, runtime } = require('../runtime/paths.cjs')
const { createDriver, labels } = require('./lib/controls.cjs')
const refs = require('./lib/references.cjs'),
  speech = require('./lib/speech.cjs')
const { requestOf } = require('./lib/requests.cjs')
const preferences = require('./lib/settings.cjs').create({ home, safeStorage })
const providers = require('./lib/providers.cjs')
const qwenProvider = require('./lib/qwen-provider.cjs')
const { createDocx } = require('./lib/docx.cjs')
const reports = require('./lib/report.cjs')
const dir = path.join(home, 'books')
const embedded = process.argv.includes('--clinic-dsh')
function visualRegionChanged(item) {
  const width = item.screenshot?.width,
    height = item.screenshot?.height,
    point = item.coordinate
  if (!width || !height || !point) return false
  const centerX = Math.round((point.x / 999) * width),
    centerY = Math.round((point.y / 999) * height),
    x = Math.max(0, Math.min(width - 1, centerX - 90)),
    y = Math.max(0, Math.min(height - 1, centerY - 24)),
    crop = {
      x,
      y,
      width: Math.min(320, width - x),
      height: Math.min(72, height - y),
    }
  const before = nativeImage.createFromBuffer(Buffer.from(item.before, 'base64')).crop(crop).toBitmap(),
    after = nativeImage.createFromBuffer(Buffer.from(item.after, 'base64')).crop(crop).toBitmap()
  if (before.length !== after.length) return true
  let changed = 0
  for (let index = 0; index + 3 < before.length; index += 4) {
    if (
      Math.abs(before[index] - after[index]) +
        Math.abs(before[index + 1] - after[index + 1]) +
        Math.abs(before[index + 2] - after[index + 2]) >
      30
    )
      changed++
  }
  return changed >= 12
}
app.setName('门诊听记')
fs.mkdirSync(home, { recursive: true })
app.setPath('userData', path.join(home, 'desktop'))
app.commandLine.appendSwitch('force-renderer-accessibility')
const panelFile = path.join(__dirname, 'panel/index.html')
const patientFile = path.join(__dirname, '../simulator/index.html')
const demo = fs.readFileSync(path.join(__dirname, '../examples/demo.txt'), 'utf8').trim()
let panel,
  client,
  driver,
  worker,
  cluster,
  saveBounds,
  reportWindow,
  currentReport,
  currentPlan,
  connected = {},
  seq = 0
const pending = new Map()
const send = (q) => {
  if (embedded) process.stdout.write('CLINICLAB:' + JSON.stringify(q) + '\n')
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
      if (!panel || panel.isDestroyed()) return respond(false)
      dialog
        .showMessageBox(panel, {
          type: 'question',
            title: 'DSH 电脑操作授权',
            message: '允许本批次操作所选表单窗口？',
            detail: reply.message + '\n\n请确认目标应用、窗口和模拟患者。实际写入仍需在预览页再次核对计划。',
          buttons: ['取消', '仅本批次允许'],
          cancelId: 0,
          defaultId: 0,
        })
        .then(
          (v) => respond(v.response === 1),
          () => respond(false),
        )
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
    if (profile.modelType === 'qwen3-asr') text = await qwenProvider.transcribeWav(wavBuffer(samples), profile)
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
      driver?.cancel()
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
    client = new BrowserWindow({
      x: x + gap,
      y: y + gap,
      width: cw,
      height: h - 2 * gap,
      minWidth: 610,
      minHeight: 470,
      show: false,
      backgroundColor: '#d7dfe8',
      webPreferences: opts,
    })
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
    for (const win of [client, panel]) {
      safeWindow(win)
      win.on('closed', () => app.quit())
    }
    const ses = session.fromPartition(opts.partition)
    const mic = (wc, permission) =>
      wc === panel.webContents && permission === 'media' && wc.getURL() === pathToFileURL(panelFile).href
    ses.setPermissionRequestHandler((wc, p, answer, details) =>
      answer(mic(wc, p) && !details.mediaTypes?.includes('video')),
    )
    ses.setPermissionCheckHandler((wc, p) => mic(wc, p))
    driver = createDriver(client.webContents, host, (info) => panel.webContents.send('progress', info))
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
      llmTarget = () => {
        const config = preferences.load().llm
        if (config.mode === 'dsh') {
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
        return {
          mode: 'api',
          name: profile.name,
          provider: profile.name,
          model: profile.model,
          baseUrl: profile.baseUrl,
          ready: true,
        }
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
          cua: connected.cua,
          localVoice: connected.speech,
          speakers:
            !!cluster && fs.existsSync(path.join(runtime, 'models', require('../runtime/speaker.json').name)),
          speechInstalled: speechInstalled(),
          pdf: refs.pdfAvailable(),
          state: await driver.inspect(),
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
      async reportPreview(q) {
        currentReport = reports.buildReport(q)
        currentPlan = null
        if (!reportWindow || reportWindow.isDestroyed()) {
          reportWindow = new BrowserWindow({
            width: 1040,
            height: 900,
            minWidth: 720,
            minHeight: 620,
            title: '病历预览与导出',
            backgroundColor: '#dce3e8',
            webPreferences: {
              preload: path.join(__dirname, 'report/preload.cjs'),
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          })
          reportWindow.on('closed', () => {
            reportWindow = null
            currentReport = null
            currentPlan = null
          })
          await reportWindow.loadURL(pathToFileURL(path.join(__dirname, 'report/index.html')).href)
        }
        reportWindow.show()
        return { opened: true }
      },
      saveSettings(value) {
        preferences.save(value)
        return { settings: settingsInfo(), llm: llmTarget() }
      },
      async testLlm() {
        const target = llmTarget()
        if (!target.ready) throw Error(target.reason || '当前模型配置不完整。')
        if (target.mode === 'dsh') return { ok: true, message: 'DSH 当前会话模型可用。' }
        const profile = preferences.resolveApi('llm')
        const reply = await providers.chat({
          ...profile,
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
          return { ok: true, message: '本地模型配置与文件可用：' + profile.name + '（' + profile.modelType + '）。' }
        }
        if (config.mode === 'dsh') {
          if (!['standby', 'ready'].includes(connected.speech)) throw Error('DSH 本地 ASR 尚未就绪。')
          return { ok: true, message: 'DSH 本地 SenseVoice 可用。' }
        }
        const profile = preferences.resolveApi('asr')
        const text = await providers.transcribe({ ...profile, audio: providers.silenceWav(1000) })
        return { ok: true, message: 'ASR 接口连接成功，测试静音返回 ' + text.length + ' 字。' }
      },
      inspect: () => driver.inspect(),
      preview: (q) => driver.preview(q),
      async batch(q) {
        try {
          return await driver.batch(q)
        } finally {
          if (q.mode === 'cua') send({ action: 'releaseCUA' })
        }
      },
      stop() {
        driver.cancel()
        send({ action: 'cancel' })
      },
      clear() {
        driver.clear()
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
        const llm = llmTarget()
        return { llm, model: llm.ready ? llm : null }
      },
      async model(text) {
        if (typeof text !== 'string' || !text.trim() || text.length > 18000) throw Error('模型整理限 1–18000 字。')
        const target = llmTarget()
        if (!target.ready) throw Error(target.reason || '当前模型配置不可用。')
        if (target.mode === 'dsh') return host('model', { text })
        const profile = preferences.resolveApi('llm')
        const output = await providers.chat({
          ...profile,
          messages: [{ role: 'user', content: speech.buildPrompt(text) }],
        })
        return speech.normalizeModel(output, text)
      },
      extract: (text) => {
        const data = speech.extract(String(text).slice(0, 36000))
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
    ipcMain.on('clinic-report-ready', (event) => {
      if (reportWindow && !reportWindow.isDestroyed() && event.sender === reportWindow.webContents && currentReport)
        event.sender.send('clinic-report-data', currentReport)
    })
    ipcMain.handle('clinic-report', async (event, key, value) => {
      if (!reportWindow || reportWindow.isDestroyed() || event.sender !== reportWindow.webContents || !currentReport)
        throw Error('病历预览窗口不可用。')
      if (key === 'export') {
        const word = value === 'word'
        if (!word && value !== 'pdf') throw Error('不支持的导出格式。')
        const result = await dialog.showSaveDialog(reportWindow, {
          title: word ? '导出 Word 病历' : '导出 PDF 病历',
          defaultPath: '门诊病历-' + currentReport.patient.id + (word ? '.docx' : '.pdf'),
          filters: word ? [{ name: 'Word 文档', extensions: ['docx'] }] : [{ name: 'PDF 文档', extensions: ['pdf'] }],
        })
        if (result.canceled || !result.filePath) return { canceled: true }
        if (word) fs.writeFileSync(result.filePath, createDocx(currentReport))
        else fs.writeFileSync(result.filePath, await reportWindow.webContents.printToPDF({ printBackground: true, pageSize: 'A4' }))
        return { canceled: false, path: result.filePath }
      }
      if (key === 'targets') return host('autofillTargets', {})
      if (key === 'permissions') return host('cuaPermissions', {})
      if (key === 'enablePermissions') return host('enableCuaSystemInput', {})
      if (key === 'plan') {
        currentPlan = await host('autofillPlan', { target: value?.target, report: currentReport })
        return currentPlan
      }
      if (key === 'execute') {
        if (!currentPlan) throw Error('请先生成并核对自动填写计划。')
        const plan = currentPlan
        currentPlan = null
        const result = await host('autofillExecute', { plan })
        for (const item of result.applied || [])
          if (item.verification === 'visual-change' && !visualRegionChanged(item))
            throw Error('视觉回读没有发现字段变化，已停止：' + item.label)
        const applied = (result.applied || []).map(({ before, after, ...item }) => item),
          manual = result.manual || []
        return {
          applied,
          manual,
          message:
            '已填写并验证 ' +
            applied.length +
            ' 项' +
            (manual.length ? '；' + manual.length + ' 项需要人工处理：' + manual.map((item) => item.label).join('、') : '') +
            '。',
        }
      }
      throw Error('不支持的报告操作。')
    })
    await client.loadURL(pathToFileURL(patientFile).href)
    await client.webContents.insertCSS(
      '.clinic-preview::placeholder{color:#087968!important;opacity:.86!important}.clinic-preview:placeholder-shown{background-color:#e7f8f1!important}',
    )
    await client.webContents.executeJavaScript(
      `document.getElementById('patient').addEventListener('change',()=>{for(const el of document.querySelectorAll('.clinic-preview')){el.placeholder='';el.classList.remove('clinic-preview')}})`,
    )
    await panel.loadURL(pathToFileURL(panelFile).href)
    show()
    send({ action: 'ready' })
  })
  .catch((e) => {
    console.error(e)
    app.exit(1)
  })
app.on('before-quit', () => {
  driver?.cancel()
  worker?.kill()
  qwenProvider.stopAll()
})
