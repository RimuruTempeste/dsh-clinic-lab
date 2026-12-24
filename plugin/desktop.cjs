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
} = require('electron')
const path = require('node:path'),
  fs = require('node:fs')
const { pathToFileURL } = require('node:url')
const { home, runtime } = require('../runtime/paths.cjs')
const { createDriver, labels } = require('./lib/controls.cjs')
const refs = require('./lib/references.cjs'),
  speech = require('./lib/speech.cjs')
const { requestOf } = require('./lib/requests.cjs')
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
  driver,
  worker,
  cluster,
  saveBounds,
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
          title: 'DSH 独立电脑操作',
          message: '允许本批次操作仿真工作站？',
          detail: reply.message + '\n\n仅在确认目标为仿真用 Electron 时允许。可随时取消。',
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
function wav(samples) {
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
  return b.toString('base64')
}
async function recognize({ samples, engine, group }) {
  if (!(samples instanceof Float32Array) || samples.length > 16000 * 40 || samples.length < 1600)
    throw Error('无效音频分段。')
  if (!worker) {
    worker = utilityProcess.fork(path.join(__dirname, 'lib/asr.cjs'), [], { serviceName: '门诊听记本地转写' })
    worker.on('message', settle)
    worker.on('exit', () => {
      worker = null
      for (const id of pending.keys()) settle({ id, error: '语音进程已退出，请检查本地模型。' })
    })
  }
  const boundCluster = cluster
  const local = await ask((q) => worker.postMessage(q), { samples, onlySpeaker: engine === 'dsh', group })
  const text = engine === 'dsh' ? await host('asr', { audio: wav(samples) }) : local.text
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
    const routes = {
      async info() {
        return {
          labels,
          demo,
          dsh: !!connected.event,
          model: connected.model,
          cua: connected.cua,
          localVoice: connected.speech,
          speakers:
            !!cluster && fs.existsSync(path.join(runtime, 'models', require('../runtime/speaker.json').name)),
          speechInstalled: require('../runtime/models.json').every((a) =>
            fs.existsSync(path.join(runtime, 'models', a.name)),
          ),
          pdf: refs.pdfAvailable(),
          state: await driver.inspect(),
        }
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
      model: (text) => host('model', { text }),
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
})
