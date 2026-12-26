'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  createThumbnails,
  encodeSource,
  matchWindowSources,
  sourceWindowId,
} = require('../plugin/lib/thumbnails.cjs')

function source(id, name, { jpeg = Buffer.from('jpeg-bytes'), icon = Buffer.from('png-bytes') } = {}) {
  return {
    id: 'window:' + id + ':0',
    name,
    thumbnail: { isEmpty: () => !jpeg, toJPEG: () => jpeg },
    appIcon: icon ? { isEmpty: () => !icon, toPNG: () => icon } : null,
  }
}

test('窗口标识取自 desktopCapturer source，非窗口来源不参与', () => {
  assert.equal(sourceWindowId({ id: 'window:1967896:0' }), '1967896')
  assert.equal(sourceWindowId({ id: 'screen:1:0' }), '')
  assert.equal(sourceWindowId(null), '')
})

test('缩略图按 CUA 返回的窗口标识与顺序对齐，不采用无关浮层', () => {
  const windows = [
    { windowId: '1967896', title: '无标题 - 记事本' },
    { windowId: '67156', title: '抖音' },
  ]
  const notepad = source('1967896', '无标题 - 记事本')
  const douyin = source('67156', '抖音')
  const overlay = source('66684', 'NVIDIA GeForce Overlay')
  assert.deepEqual(matchWindowSources(windows, [overlay, douyin, notepad], { titleFallback: false }), [notepad, douyin])
  assert.deepEqual(matchWindowSources(windows, [overlay, notepad], { titleFallback: false }), [notepad, null])
})

test('标识不一致时仅在标题唯一且未被其他窗口占用时按标题匹配', () => {
  const only = source('99', '病历 - 浏览器')
  assert.deepEqual(
    matchWindowSources([{ windowId: 'cg-1', title: '病历 - 浏览器' }], [only]),
    [only],
  )
  assert.deepEqual(
    matchWindowSources([{ windowId: 'cg-1', title: '病历 - 浏览器' }], [only], { titleFallback: false }),
    [null],
  )
  const first = source('11', '无标题 - 记事本')
  const second = source('22', '无标题 - 记事本')
  assert.deepEqual(
    matchWindowSources(
      [
        { windowId: 'cg-1', title: '无标题 - 记事本' },
        { windowId: 'cg-2', title: '无标题 - 记事本' },
      ],
      [first, second],
    ),
    [null, null],
  )
  // 已按标识唯一的窗口优先，不能被同名来源抢走。
  const exact = source('1967896', '无标题 - 记事本')
  assert.deepEqual(matchWindowSources([{ windowId: '1967896', title: '无标题 - 记事本' }], [second, exact]), [exact])
  const claimed = source('101', '相同标题')
  assert.deepEqual(
    matchWindowSources(
      [
        { windowId: '101', title: '相同标题' },
        { windowId: 'other', title: '相同标题' },
      ],
      [claimed],
    ),
    [claimed, null],
  )
})

test('缩略图输出小体积 JPEG 数据地址，应用图标为 PNG，空预览返回 null', () => {
  const encoded = encodeSource(source('7', '窗口'))
  assert.equal(encoded.image, 'data:image/jpeg;base64,' + Buffer.from('jpeg-bytes').toString('base64'))
  assert.equal(encoded.icon, 'data:image/png;base64,' + Buffer.from('png-bytes').toString('base64'))
  assert.deepEqual(encodeSource(source('7', '窗口', { icon: null })), { image: encoded.image, icon: '' })
  assert.equal(encodeSource(source('7', '窗口', { jpeg: null })), null)
  assert.equal(encodeSource(null), null)
})

test('捕获使用 480×300 窗口缩略图与图标，缺图占位且失败不抛出', async () => {
  const calls = []
  const warnings = []
  const desktopCapturer = {
    async getSources(options) {
      calls.push(options)
      return [source('12', '窗口乙'), source('10', '窗口甲')]
    },
  }
  const thumbnails = createThumbnails({ desktopCapturer, platform: 'win32', logger: { warn: (...args) => warnings.push(args) } })
  const windows = [
    { windowId: '10', title: '窗口甲' },
    { windowId: '11', title: '窗口乙' }, // Windows 上 id 不一致，即使同名也不按标题凑图
    { windowId: '99', title: '其他' },
  ]
  const thumbs = await thumbnails.capture(windows)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { types: ['window'], thumbnailSize: { width: 480, height: 300 }, fetchWindowIcons: true })
  assert.equal(thumbs[0].image, 'data:image/jpeg;base64,' + Buffer.from('jpeg-bytes').toString('base64'))
  assert.equal(thumbs[1], null)
  assert.equal(thumbs[2], null)
  assert.deepEqual(warnings, [])

  const empty = await thumbnails.capture([])
  assert.deepEqual(empty, [])
  assert.equal(calls.length, 1)

  const failing = createThumbnails({
    desktopCapturer: { getSources: async () => { throw Error('screen capture unavailable') } },
    logger: { warn: (...args) => warnings.push(args) },
  })
  assert.deepEqual(await failing.capture([{ windowId: '1', title: '甲' }, { windowId: '2', title: '乙' }]), [null, null])
  assert.equal(warnings.length, 1)
})

test('macOS 等标识体系不同时任选平台可用标题兜底', async () => {
  const desktopCapturer = { async getSources() { return [source('900', '病历 - Chrome')] } }
  const thumbnails = createThumbnails({ desktopCapturer, platform: 'darwin', logger: { warn() {} } })
  const thumbs = await thumbnails.capture([{ windowId: 'cg-window-5', title: '病历 - Chrome' }])
  assert.match(thumbs[0].image, /^data:image\/jpeg;base64,/)
})
