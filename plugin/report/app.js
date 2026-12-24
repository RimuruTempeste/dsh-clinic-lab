'use strict'
const $ = (id) => document.getElementById(id)
let report, apps = [], planResult, calibratingRow, calibrationPoint
function status(text, error = false) {
  $('status').textContent = text
  $('status').style.color = error ? '#ffd1d1' : ''
}
function render(data) {
  report = data
  $('hospital').textContent = data.hospital
  $('patient').replaceChildren(
    ...['患者姓名 ' + data.patient.name, '模拟门诊号 ' + data.patient.id, '生成时间 ' + data.generatedAt].map((text) => {
      const span = document.createElement('span')
      span.textContent = text
      return span
    }),
  )
  $('sections').replaceChildren(
    ...data.sections.map((item) => {
      const row = document.createElement('div')
      row.className = 'section'
      const label = document.createElement('div')
      label.className = 'label'
      label.textContent = item.label
      const value = document.createElement('div')
      value.className = 'value'
      value.textContent = item.text
      row.append(label, value)
      return row
    }),
  )
  $('notice').textContent = data.notice
}
window.clinicReport.onData(render)
for (const format of ['word', 'pdf'])
  $(format).onclick = async () => {
    $(format).disabled = true
    status(format === 'word' ? '正在导出 Word…' : '正在生成 PDF…')
    try {
      const result = await window.clinicReport.export(format)
      status(result.canceled ? '已取消导出。' : '已导出：' + result.path)
    } catch (error) {
      status(error.message, true)
    } finally {
      $(format).disabled = false
    }
  }
function refreshWindows() {
  const app = apps.find((item) => item.id === $('targetApp').value)
  const windows = app?.windows || []
  $('targetWindow').replaceChildren(
    ...(windows.length
      ? windows.map((win) => {
          const option = document.createElement('option')
          option.value = win.windowId
          option.textContent = win.title
          return option
        })
      : [
          Object.assign(document.createElement('option'), {
            value: '',
            textContent: '自动选择该应用的唯一可见窗口',
          }),
        ]),
  )
  $('targetNote').textContent = app
    ? '将读取「' + app.displayName + '」的唯一可见窗口。需要 DSH 应用授权和辅助功能权限。'
    : '没有可用窗口。'
}
$('targetApp').onchange = refreshWindows
function permissionProblems(value) {
  const problems = []
  if (value?.systemInput?.blocked !== false) problems.push('DSH 系统级鼠标键盘输入尚未开启')
  if (value?.systemStatus?.platform === 'darwin') {
    if (!value.systemStatus.accessibility) problems.push('macOS 辅助功能权限尚未开启')
    if (!value.systemStatus.screenRecording) problems.push('macOS 屏幕录制权限尚未开启')
  }
  return problems
}
async function discoverTargets() {
  status('正在发现电脑上的可见窗口…')
  apps = await window.clinicReport.targets()
  $('targetApp').replaceChildren(
    ...apps.map((app) => {
      const option = document.createElement('option')
      option.value = app.id
      option.textContent = app.displayName
      return option
    }),
  )
  refreshWindows()
  $('targetDialog').showModal()
  status('请选择目标窗口。')
}
$('cua').onclick = async () => {
  $('cua').disabled = true
  try {
    const permissions = await window.clinicReport.permissions()
    const problems = permissionProblems(permissions)
    if (problems.length) {
      $('permissionText').textContent =
        '点击确认后，插件会请求 DSH 持久开启系统输入；macOS 还会请求辅助功能和屏幕录制权限。当前未完成：' +
        problems.join('、') +
        '。'
      $('permissionDialog').showModal()
    } else await discoverTargets()
  } catch (error) {
    status(error.message, true)
  } finally {
    $('cua').disabled = false
  }
}
$('cancelPermission').onclick = () => $('permissionDialog').close()
$('enablePermission').onclick = async () => {
  $('enablePermission').disabled = true
  try {
    status('正在请求 DSH 电脑操作权限…')
    const permissions = await window.clinicReport.enablePermissions()
    const problems = permissionProblems(permissions)
    if (problems.length) {
      $('permissionText').textContent =
        '权限尚未全部生效：' +
        problems.join('、') +
        '。macOS 系统授权可能要求你在“系统设置 → 隐私与安全性”中完成，然后回到这里再次点击。'
      status('权限尚未完成，请按提示处理后重试。', true)
    } else {
      $('permissionDialog').close()
      await discoverTargets()
    }
  } catch (error) {
    $('permissionText').textContent = error.message
    status(error.message, true)
  } finally {
    $('enablePermission').disabled = false
  }
}
$('cancelTarget').onclick = () => $('targetDialog').close()
$('cancelPlan').onclick = () => $('planDialog').close()
function renderPlanRows() {
  $('planRows').replaceChildren(
    ...planResult.rows.map((row) => {
      const item = document.createElement('div')
      item.className = 'plan-row'
      const label = document.createElement('b')
      label.textContent = row.label
      const detail = document.createElement('span')
      detail.textContent = row.targetLabel || '未找到可靠控件'
      const state = document.createElement('span')
      state.className = 'pill' + (!row.targetLabel && row.strategy !== 'visualType' ? ' warn' : '')
      state.textContent =
        row.strategy === 'setValue'
          ? '可填写'
          : row.strategy === 'visualType'
            ? '系统键盘'
            : row.strategy === 'manual'
              ? '需人工'
              : '已拒绝'
      if (row.strategy === 'manual' && planResult.screenshot)
        detail.append(
          Object.assign(document.createElement('button'), {
            textContent: '选择位置',
            onclick: () => openCalibration(row),
          }),
        )
      item.append(label, detail, state)
      return item
    }),
  )
}
$('confirmTarget').onclick = async () => {
  $('targetDialog').close()
  $('cua').disabled = true
  try {
    status('正在读取控件树并由配置模型生成受限填写计划…')
    planResult = await window.clinicReport.plan(
      { app: $('targetApp').value, windowId: $('targetWindow').value },
      report,
    )
    $('planTarget').textContent = planResult.target + ' · ' + planResult.model
    renderPlanRows()
    $('planDialog').showModal()
  } catch (error) {
    status(error.message, true)
  } finally {
    $('cua').disabled = false
  }
}
function openCalibration(row) {
  calibratingRow = row
  calibrationPoint = null
  $('planDialog').close()
  $('calibrateTitle').textContent = '视觉定位：' + row.label
  $('calibrateImage').src = 'data:image/png;base64,' + planResult.screenshot.data
  $('calibrateMarker').style.display = 'none'
  $('saveCalibrate').disabled = true
  $('calibrateDialog').showModal()
  if (!planResult.target.systemInput)
    $('calibrateDialog').querySelector('.note').textContent =
      '目标窗口已读取，但 DSH 系统输入尚未授权。可以先保存坐标；执行前必须在 DSH 设置中开启系统级鼠标键盘输入。'
}
$('calibrateImage').onclick = (event) => {
  const rect = event.currentTarget.getBoundingClientRect(),
    x = Math.max(0, Math.min(999, Math.round(((event.clientX - rect.left) / rect.width) * 999))),
    y = Math.max(0, Math.min(999, Math.round(((event.clientY - rect.top) / rect.height) * 999)))
  calibrationPoint = { x, y }
  $('calibrateMarker').style.display = 'block'
  $('calibrateMarker').style.left = (x / 999) * 100 + '%'
  $('calibrateMarker').style.top = (y / 999) * 100 + '%'
  $('saveCalibrate').disabled = false
}
$('cancelCalibrate').onclick = () => {
  $('calibrateDialog').close()
  $('planDialog').showModal()
}
$('saveCalibrate').onclick = () => {
  if (!calibratingRow || !calibrationPoint) return
  calibratingRow.strategy = 'visualType'
  calibratingRow.coordinate = calibrationPoint
  calibratingRow.reason = '用户视觉校准'
  $('calibrateDialog').close()
  renderPlanRows()
  $('planDialog').showModal()
}
$('executePlan').onclick = async () => {
  $('planDialog').close()
  $('cua').disabled = true
  try {
    status('正在执行已确认的计划并逐项回读…')
    const result = await window.clinicReport.execute(planResult)
    status(result.message, !!result.error)
  } catch (error) {
    status(error.message, true)
  } finally {
    $('cua').disabled = false
  }
}
window.clinicReport.ready()
