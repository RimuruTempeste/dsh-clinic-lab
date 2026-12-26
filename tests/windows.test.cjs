'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseWindows, listWindows, createWindowCapture } = require('../plugin/lib/windows.cjs')

test('窗口列表解析：单个/数组、数字字符串、过滤无标题或空窗口', () => {
  const list = parseWindows(
    JSON.stringify([
      { hwnd: 101, pid: '7', width: 800, height: 600, title: '门诊病历', app: 'clinic', exe: 'C:\\clinic.exe' },
      { hwnd: '102', pid: 0, title: '浏览器' },
      { hwnd: 0, title: '无效' },
      { hwnd: 103, title: '   ' },
      null,
    ]),
  )
  assert.deepEqual(list, [
    { hwnd: '101', pid: 7, width: 800, height: 600, title: '门诊病历', app: 'clinic', exe: 'C:\\clinic.exe' },
    { hwnd: '102', pid: 0, width: 0, height: 0, title: '浏览器', app: '', exe: '' },
  ])
  assert.equal(parseWindows(JSON.stringify({ hwnd: 1, title: '单个' })).length, 1)
  assert.deepEqual(parseWindows(''), [])
  assert.deepEqual(parseWindows('[]'), [])
  assert.throws(() => parseWindows('not-json'), /窗口列表格式异常/)
})

test('窗口枚举仅在 Windows 上使用 PowerShell，并传递超时和脚本路径', async () => {
  assert.deepEqual(await listWindows({ platform: 'linux' }), [])
  let seen
  const exec = (file, args, options, callback) => {
    seen = { file, args, options }
    callback(null, JSON.stringify([{ hwnd: 5, title: '病历', pid: 2 }]), '')
  }
  const rows = await listWindows({ platform: 'win32', exec, script: 'C:\\plugin\\windows.ps1' })
  assert.equal(seen.file, 'powershell.exe')
  assert.equal(seen.args[seen.args.length - 1], 'C:\\plugin\\windows.ps1')
  assert.ok(seen.args.includes('-NoProfile') && seen.args.includes('-ExecutionPolicy'))
  assert.equal(seen.options.timeout, 20000)
  assert.equal(seen.options.windowsHide, true)
  assert.deepEqual(rows, [{ hwnd: '5', pid: 2, width: 0, height: 0, title: '病历', app: '', exe: '' }])
})

test('窗口枚举失败时保留可读的一行原因', async () => {
  const exec = (file, args, options, callback) => callback(new Error('spawn failed'), '', '无法启动 powershell\n其他详情')
  await assert.rejects(listWindows({ platform: 'win32', exec }), /无法读取窗口列表：无法启动 powershell/)
  const badJson = (file, args, options, callback) => callback(null, 'oops', '')
  await assert.rejects(listWindows({ platform: 'win32', exec: badJson }), /窗口列表格式异常/)
  const throwing = () => { throw Error('EPERM') }
  await assert.rejects(listWindows({ platform: 'win32', exec: throwing }), /无法读取窗口列表：EPERM/)
})

function source(id, width = 1600, height = 900, empty = false) {
  const calls = []
  return {
    calls,
    source: {
      id,
      thumbnail: {
        isEmpty: () => empty,
        getSize: () => ({ width, height }),
        toJPEG: (q) => { calls.push(q); return empty ? Buffer.alloc(0) : Buffer.from([1, 2, 3]) },
      },
    },
  }
}

test('按 HWND 从截图源取图：返回 JPEG、尺寸与 MIME', async () => {
  const a = source('window:100:0')
  const b = source('window:101:0')
  let options
  const desktopCapturer = {
    getSources: async (opts) => { options = opts; return [a.source, b.source] },
  }
  const capture = createWindowCapture({ desktopCapturer, logger: { warn() {} } })
  const shot = await capture.shot('101')
  assert.deepEqual(shot.buffer, Buffer.from([1, 2, 3]))
  assert.equal(shot.width, 1600)
  assert.equal(shot.height, 900)
  assert.equal(shot.mime, 'image/jpeg')
  assert.deepEqual(b.calls, [88])
  assert.equal(options.types[0], 'window')
  assert.deepEqual(options.thumbnailSize, { width: 1600, height: 1600 })
  assert.equal(options.fetchWindowIcons, false)
})

test('截图源缺失、空白、异常或源调用失败时给出可重试的错误', async () => {
  const capture = createWindowCapture({ desktopCapturer: { getSources: async () => [] }, logger: { warn() {} } })
  await assert.rejects(capture.shot('999'), /未能截取所选窗口/)
  const empty = createWindowCapture({ desktopCapturer: { getSources: async () => [source('window:1:0', 10, 10, true).source] } })
  await assert.rejects(empty.shot('1'), /未能截取所选窗口/)
  const broken = createWindowCapture({
    desktopCapturer: { getSources: async () => [{ id: 'window:1:0', get thumbnail() { throw Error('gone') } }] },
  })
  await assert.rejects(broken.shot('1'), /未能截取所选窗口/)
  const warnings = []
  const failing = createWindowCapture({
    desktopCapturer: { getSources: async () => { throw Error('capture denied') } },
    logger: { warn: (...args) => warnings.push(args.join(' ')) },
  })
  await assert.rejects(failing.shot('1'), /无法截取所选窗口/)
  assert.match(warnings[0], /capture denied/)
  await assert.rejects(createWindowCapture({}).shot('1'), /窗口截图不可用/)
})
