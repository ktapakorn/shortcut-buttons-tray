const fs = require('fs')
const path = require('path')
const { spawn, execFile } = require('child_process')
const { promisify } = require('util')
const { app, BrowserWindow, Menu, Tray, ipcMain, dialog, nativeImage, screen, clipboard } = require('electron')
const { autoUpdater } = require('electron-updater')
const {
  MIN_WIDTH,
  MIN_HEIGHT,
  STEP_WAIT_MS,
  loadState,
  saveState,
  applyInstallDefaults,
  normalizeActions,
  toEvents,
  yearEvents,
  eraFromShownYear,
  needsPrompt,
  formatPasteText,
  normalizeUrlBase,
  normalizePacked,
  packedBranchName,
  viewState,
  packedChoiceLabel,
  packedDecision,
  packedOutcomeText,
  isNoteMessageCode,
  normalizeNoteMessageCode,
  noteShortCode,
  noteConfirmDetail,
  formatUpdateStatus,
  quotationPasteId,
  promptMeta,
  swapSlots,
  modifierReleaseEvents,
  vk,
  resolveBounds,
  normalizeLayout,
  layoutPreset,
  layoutGrid,
  scalePanelWidth,
} = require('./config')

const execFileAsync = promisify(execFile)
const TASK = 'RCW-Shortcut-Buttons'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const SCHTASKS = 'C:\\Windows\\System32\\schtasks.exe'

let overlay = null
let settingsWindow = null
let promptWindow = null
let promptResolve = null
let promptHold = false
let promptActionId = null
let promptSwitch = null
let promptMetaLast = { placeholder: 'Text to paste' }
let packedWait = null
let packedWaitMode = ''
let packedSession = 0
let promptSeq = 0
let tray = null
let trayMenu = null
let state = null
let configPath = ''
let helper = null
let helperBuf = ''
let helperWait = null
let helperChain = Promise.resolve()
let overlayHwnd = 0
let settingsHwnd = 0
let promptHwnd = 0
let lastTargetHwnd = 0
let lastError = ''

const singleInstance = app.requestSingleInstanceLock()
if (!singleInstance) app.quit()

// ponytail: old GPUCache was left admin-owned after the UAC relaunch loop
const userData = path.join(app.getPath('appData'), 'shortcut-buttons-data')
const oldData = path.join(app.getPath('appData'), 'shortcut-buttons-tray')
fs.mkdirSync(userData, { recursive: true })
for (const name of ['config.json', 'config.json.bak']) {
  const from = path.join(oldData, name)
  const to = path.join(userData, name)
  if (fs.existsSync(from) && !fs.existsSync(to)) fs.copyFileSync(from, to)
}
app.setPath('userData', userData)
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')

function persist() {
  saveState(configPath, state)
}

function helperScript() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'scripts', 'send-input.ps1')
    : path.join(__dirname, '..', '..', 'scripts', 'send-input.ps1')
}

function helperEnv() {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

function killHelper() {
  if (!helper) return
  try { helper.kill() } catch { /* already gone */ }
  helper = null
  helperBuf = ''
  if (helperWait) {
    const wait = helperWait
    helperWait = null
    wait.reject(new Error('Helper exited'))
  }
}

function startHelper() {
  killHelper()
  helper = spawn(POWERSHELL, [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', helperScript(),
  ], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: helperEnv(),
  })
  helper.stdout.setEncoding('utf8')
  helper.stdout.on('data', chunk => {
    helperBuf += chunk
    let index
    while ((index = helperBuf.indexOf('\n')) !== -1) {
      const line = helperBuf.slice(0, index).trim()
      helperBuf = helperBuf.slice(index + 1)
      if (!line || !helperWait) continue
      try {
        const payload = JSON.parse(line)
        if (payload && (payload.ok === true || payload.ok === false)) {
          const wait = helperWait
          helperWait = null
          wait.resolve(payload)
        }
      } catch { /* ponytail: ignore Add-Type banners */ }
    }
  })
  helper.on('exit', () => {
    helper = null
    if (helperWait) {
      const wait = helperWait
      helperWait = null
      wait.reject(new Error('Helper exited'))
    }
  })
}

function helperRequest(payload) {
  const run = () => new Promise((resolve, reject) => {
    if (!helper) startHelper()
    const timer = setTimeout(() => {
      if (helperWait) helperWait = null
      reject(new Error('Helper timeout'))
    }, 4000)
    helperWait = {
      resolve: value => {
        clearTimeout(timer)
        resolve(value)
      },
      reject: error => {
        clearTimeout(timer)
        reject(error)
      },
    }
    helper.stdin.write(`${JSON.stringify({ id: String(Date.now()), ...payload })}\n`)
  })
  const next = helperChain.then(run, run)
  helperChain = next.catch(() => {})
  return next
}

function sendEvents(events, options = {}) {
  const payload = {
    events: events.map(event => ({ vk: event.vk, up: event.up })),
  }
  if (options.raw) payload.raw = true
  return helperRequest(payload)
}

async function pinOverlay() {
  if (!overlay || overlay.isDestroyed() || !state?.panel.visible) return
  overlay.setAlwaysOnTop(true, 'screen-saver')
  try { overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }) } catch { /* windows */ }
  try { overlay.moveTop() } catch { /* older electron */ }
  overlay.showInactive()
  if (overlayHwnd) await helperRequest({ cmd: 'keeptop', hwnd: overlayHwnd }).catch(() => null)
}

async function rememberForeground() {
  try {
    const reply = await helperRequest({ cmd: 'getfg' })
    const hwnd = Number(reply?.hwnd)
    if (hwnd && hwnd !== overlayHwnd && hwnd !== settingsHwnd && hwnd !== promptHwnd) {
      lastTargetHwnd = hwnd
    }
    if (overlayHwnd && state?.panel.visible) {
      await helperRequest({ cmd: 'keeptop', hwnd: overlayHwnd })
    }
  } catch { /* helper restarting */ }
}

async function applyNoActivate() {
  if (!overlay || overlay.isDestroyed() || !overlayHwnd) return
  overlay.setFocusable(false)
  await helperRequest({ cmd: 'keeptop', hwnd: overlayHwnd }).catch(() => null)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function restoreTarget() {
  if (lastTargetHwnd) await helperRequest({ cmd: 'foreground', hwnd: lastTargetHwnd })
  await helperRequest({ cmd: 'ensureen' })
  await pinOverlay()
}

function hidePrompt() {
  if (promptWindow && !promptWindow.isDestroyed()) promptWindow.hide()
}

function askText(meta, hold) {
  if (promptResolve) return Promise.resolve(null)
  promptHold = Boolean(hold)
  return new Promise(resolve => {
    promptResolve = resolve
    showPrompt(meta)
  })
}

function finishPrompt(text) {
  const hold = promptHold
  promptHold = false
  if (!hold && !promptSwitch) hidePrompt()
  const resolve = promptResolve
  promptResolve = null
  if (resolve) resolve(text)
}

function dismissPacked() {
  packedSession += 1
  const resolve = packedWait
  packedWait = null
  packedWaitMode = ''
  if (!promptSwitch) hidePrompt()
  if (resolve) resolve({ type: 'dismiss' })
}

function handoffPrompt(id) {
  const action = state.actions.find(item => item.id === id && item.enabled)
  if (!action || !needsPrompt(action) || id === promptActionId) return false
  promptSwitch = id
  if (packedWait) dismissPacked()
  else if (promptResolve) finishPrompt(null)
  else {
    promptSwitch = null
    return false
  }
  return true
}

function jwtUser(token) {
  try {
    const part = String(token || '').split('.')[1]
    if (!part) return ''
    const json = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
    return String(json.displayName || json.user || '').trim().slice(0, 80)
  } catch {
    return ''
  }
}

function clearPackedAuth() {
  state.packed = { ...normalizePacked(state.packed), token: '', user: '' }
  persist()
  broadcast()
}

async function packedRequest(path, options = {}) {
  const base = normalizeUrlBase(state.packed?.base)
  let response
  try {
    response = await fetch(`${base}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${state.packed?.token || ''}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body,
    })
  } catch {
    throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้')
  }
  if (response.status === 401) {
    clearPackedAuth()
    throw new Error('เซสชันหมดอายุ เปิด Settings แล้วเข้าสู่ระบบอีกครั้ง')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok && (!body || body.ok !== false)) throw new Error('ส่งไม่สำเร็จ')
  return body
}

function packedBranch() {
  return packedBranchName(state.packed?.branch) ? state.packed.branch : ''
}

async function packedGet(query) {
  const branch = encodeURIComponent(packedBranch())
  const body = await packedRequest(`/api/packed-notify?q=${encodeURIComponent(String(query).trim())}&branch=${branch}`)
  return body || { matches: [] }
}

async function packedPost(quotationId, action) {
  const body = await packedRequest('/api/packed-notify', {
    method: 'POST',
    body: JSON.stringify({ quotationId, action, resend: false, branch: packedBranch() }),
  })
  return body || { ok: false, error: 'ส่งไม่สำเร็จ' }
}

async function noteRequest(apiPath, options = {}) {
  const base = normalizeUrlBase(state.packed?.base)
  let response
  try {
    response = await fetch(`${base}${apiPath}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${state.packed?.token || ''}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body,
    })
  } catch {
    throw new Error('เชื่อมต่อเซิร์ฟเวอร์ไม่ได้')
  }
  if (response.status === 401) {
    clearPackedAuth()
    throw new Error('เซสชันหมดอายุ เปิด Settings แล้วเข้าสู่ระบบอีกครั้ง')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(String(body?.error || 'ส่งไม่สำเร็จ'))
  }
  return body
}

async function noteGet(code) {
  return await noteRequest(`/api/note-messages/${encodeURIComponent(code)}`)
}

async function noteRespond(id, payload) {
  return await noteRequest(`/api/note-messages/${encodeURIComponent(id)}/respond`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
}

async function sendKeys(hold, tap) {
  const reply = await sendEvents(toEvents({ hold, tap }))
  if (!reply?.ok) throw new Error(reply?.error || 'Send failed')
}

async function runMacro(action, inputText) {
  for (const step of action.steps) {
    if (step.type === 'wait') {
      await sleep(step.ms)
      continue
    }
    if (step.type === 'pasteInput') {
      clipboard.writeText(formatPasteText(step, inputText))
      await sendKeys(['Ctrl'], ['V'])
    } else if (step.type === 'typeYear') {
      let era = 'ce'
      try {
        const cal = await helperRequest({ cmd: 'calendar' })
        if (cal?.ok) era = eraFromShownYear(cal.year)
      } catch { /* unreadable calendar stays Gregorian */ }
      const reply = await sendEvents(yearEvents(step.offset, new Date(), era), { raw: true })
      if (!reply?.ok) throw new Error(reply?.error || 'Send failed')
    } else if (step.type === 'keys') {
      await sendKeys(step.hold, step.tap)
    }
    await sleep(STEP_WAIT_MS)
  }
}

function deliverToPrompt(send) {
  const seq = ++promptSeq
  const deliver = () => {
    if (seq !== promptSeq || !promptWindow || promptWindow.isDestroyed()) return
    send()
  }
  if (promptWindow.webContents.isLoading()) promptWindow.webContents.once('did-finish-load', deliver)
  else deliver()
}

function placePrompt(width, height) {
  const cursor = screen.getCursorScreenPoint()
  const area = screen.getDisplayNearestPoint(cursor).workArea
  const wasResizable = promptWindow.isResizable()
  promptWindow.setResizable(true)
  promptWindow.setMinimumSize(width, height)
  promptWindow.setMaximumSize(width, height)
  promptWindow.setBounds({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  })
  promptWindow.setResizable(wasResizable)
}

function raisePrompt() {
  if (!promptWindow || promptWindow.isDestroyed()) return
  promptWindow.setAlwaysOnTop(true, 'screen-saver')
  if (!promptWindow.isVisible()) promptWindow.show()
  promptWindow.moveTop()
  promptWindow.focus()
}

function sendPromptView(view) {
  ensurePromptWindow(view.title || view.text || 'แจ้งแพ็คเสร็จ')
  deliverToPrompt(() => {
    const wide = view.mode === 'warn' || view.mode === 'choose'
    if (view.mode === 'noteCheck') placePrompt(760, 620)
    else if (view.mode === 'login') placePrompt(720, 360)
    else if (wide) placePrompt(720, 520)
    else if (promptMetaLast.large) placePrompt(720, 360)
    else placePrompt(420, 200)
    raisePrompt()
    promptWindow.webContents.send('prompt:view', view)
  })
}

function waitPacked(view) {
  sendPromptView(view)
  packedWaitMode = String(view?.mode || '')
  return new Promise(resolve => {
    packedWait = value => {
      packedWaitMode = ''
      resolve(value)
    }
  })
}

async function showPackedResult(text, tone) {
  await waitPacked({ mode: 'result', text, tone, hint: 'กด End เพื่อปิด' })
  if (!promptSwitch) hidePrompt()
}

function lineRecipient(order) {
  const name = String(order?.line?.displayName || '').trim()
  return name ? `ส่งถึง ${name}` : ''
}

function packedShownDetail(order) {
  const id = String(order?.id || '').trim()
  const who = [order?.customer, order?.date].map(part => String(part || '').trim()).filter(Boolean).join(' · ')
  return [id, who, lineRecipient(order)].filter(Boolean).join('\n')
}

async function showOrderResult(title, tone, order) {
  if (!order?.id && !order?.pickupNumber) {
    await showPackedResult(title, tone)
    return
  }
  await showWarn({
    title,
    titleTone: tone === 'error' ? 'alert' : '',
    figure: String(order.pickupNumber || '').trim(),
    amount: formatBaht(order.amount),
    detail: packedShownDetail(order),
  })
}

function formatBaht(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value)) return ''
  return `${value.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} บาท`
}

async function showWarn(warn) {
  await waitPacked({
    mode: 'warn',
    title: warn.title,
    titleTone: warn.titleTone || '',
    figure: warn.figure || '',
    amount: warn.amount || '',
    detail: warn.detail || '',
    hint: 'กด End หรือ Enter เพื่อปิด',
  })
  if (!promptSwitch) hidePrompt()
}

async function signInPacked(input) {
  const base = normalizeUrlBase(input?.base)
  const username = String(input?.username || '').trim()
  const password = String(input?.password || '')
  if (!username || !password) return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }
  let response
  try {
    response = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
  } catch {
    return { ok: false, error: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้' }
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || !body?.token) return { ok: false, error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }
  state.packed = normalizePacked({ ...state.packed, base, token: body.token, user: jwtUser(body.token) })
  persist()
  broadcast()
  return { ok: true, user: state.packed.user }
}

async function ensureSignedIn(meta) {
  let error = ''
  let username = ''
  let base = state.packed?.base || ''
  while (!state.packed?.token) {
    const answer = await waitPacked({
      mode: 'login',
      accent: meta?.accent || '',
      banner: meta?.title || '',
      title: 'ยังไม่ได้เข้าสู่ระบบ',
      titleTone: 'alert',
      branchName: meta?.accent === 'pack' ? packedBranchName(state.packed?.branch) : '',
      base,
      username,
      error,
    })
    if (!answer || answer.type !== 'login') return false
    base = String(answer.base || base)
    username = String(answer.username || '')
    const result = await signInPacked(answer)
    if (!result.ok) error = result.error || 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
  }
  return true
}

async function existingSale(quotationId) {
  if (!quotationId || !state.packed?.token) return null
  try {
    const sale = await packedRequest(`/api/quotation/${encodeURIComponent(quotationId)}/sabuysoft-sale`)
    if (sale?.checked && sale.converted && sale.billNumber) return sale
  } catch { /* unread or offline: open the quotation */ }
  return null
}

async function presentPacked(decision, query) {
  if (decision.type === 'choose') {
    const answer = await waitPacked({
      mode: 'choose',
      text: 'มีหลายออเดอร์ เลือกใบที่ต้องการ',
      hint: 'กด End เพื่อปิด',
      choices: decision.matches.map(order => ({ id: order.id, label: packedChoiceLabel(order) })),
    })
    if (answer.type !== 'choice') return { ok: false, error: 'Cancelled' }
    const order = decision.matches.find(item => item.id === answer.id)
    if (!order) {
      await showPackedResult('ไม่พบออเดอร์', 'error')
      return noteError('ไม่พบออเดอร์')
    }
    return presentPacked(packedDecision([order]), query)
  }
  if (decision.type === 'send' || decision.type === 'skip') {
    const session = packedSession
    sendPromptView({ mode: 'working', text: 'กำลังส่ง...' })
    const pendingDismiss = new Promise(resolve => {
      packedWait = resolve
    })
    const posted = await Promise.race([
      packedPost(decision.order.id, decision.type).then(
        value => ({ type: 'posted', value }),
        error => ({ type: 'error', error }),
      ),
      pendingDismiss,
    ])
    if (posted.type === 'dismiss' || session !== packedSession) return { ok: false, error: 'Cancelled' }
    packedWait = null
    if (posted.type === 'error') {
      await showOrderResult(posted.error.message || 'ส่งไม่สำเร็จ', 'error', decision.order)
      return noteError(posted.error.message)
    }
    if (posted.value?.ok && decision.type === 'send' && !posted.value.alreadySent) {
      const order = posted.value.order || {}
      await showWarn({
        title: 'ส่งให้ลูกค้าแล้ว',
        figure: String(order.pickupNumber || order.id || '').trim(),
        amount: formatBaht(order.amount),
        detail: packedShownDetail(order),
      })
      lastError = ''
      updateTray()
      return { ok: true }
    }
    if (posted.value?.alreadySent) {
      const order = posted.value.order || decision.order || {}
      await showWarn({
        title: 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ',
        titleTone: 'alert',
        figure: String(order.pickupNumber || order.id || '').trim(),
        amount: formatBaht(order.amount),
        detail: packedShownDetail(order),
      })
      lastError = ''
      updateTray()
      return { ok: true }
    }
    const text = packedOutcomeText(decision.type, posted.value)
    await showOrderResult(text, posted.value?.ok ? 'ok' : 'error', posted.value?.order || decision.order)
    if (!posted.value?.ok) return noteError(text)
    lastError = ''
    updateTray()
    return { ok: true }
  }
  if (decision.type === 'already') {
    const warn = decision.warn || {
      title: 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ',
      titleTone: 'alert',
      figure: decision.order?.pickupNumber || decision.order?.id || '',
      detail: packedShownDetail(decision.order),
    }
    await showWarn({
      ...warn,
      titleTone: 'alert',
      amount: formatBaht(warn.amount),
    })
    lastError = ''
    updateTray()
    return { ok: true }
  }
  const tone = decision.type === 'blocked' || decision.type === 'missing' ? 'error' : 'ok'
  const message = decision.type === 'missing' ? `ไม่พบออเดอร์ ${query}`.trim() : decision.message
  await showOrderResult(message, tone, decision.order)
  if (tone === 'error') return noteError(message)
  lastError = ''
  updateTray()
  return { ok: true }
}

async function runNoteCheck(rawQuery) {
  const code = normalizeNoteMessageCode(rawQuery)
  const session = packedSession
  sendPromptView({ mode: 'working', text: 'กำลังค้นหาโน้ต...' })
  packedWaitMode = 'working'
  const pendingDismiss = new Promise(resolve => {
    packedWait = resolve
  })
  const lookup = await Promise.race([
    noteGet(code).then(
      value => ({ type: 'lookup', value }),
      error => ({ type: 'error', error }),
    ),
    pendingDismiss,
  ])
  if (lookup.type === 'dismiss' || session !== packedSession) return { ok: false, error: 'Cancelled' }
  packedWait = null
  packedWaitMode = ''
  if (lookup.type === 'error') {
    const msg = lookup.error.message || `ไม่พบข้อความ ${code}`
    await showPackedResult(msg, 'error')
    return noteError(msg)
  }
  const message = lookup.value?.message
  if (!message) {
    const msg = `ไม่พบข้อความ ${code}`
    await showPackedResult(msg, 'error')
    return noteError(msg)
  }

  const answer = await waitPacked({
    mode: 'noteCheck',
    title: noteShortCode(message),
    message,
  })
  if (!answer || answer.type !== 'noteRespond' || session !== packedSession) {
    if (!promptSwitch) hidePrompt()
    return { ok: false, error: 'Cancelled' }
  }

  sendPromptView({ mode: 'working', text: 'กำลังบันทึก...' })
  packedWaitMode = 'working'
  const saveDismiss = new Promise(resolve => {
    packedWait = resolve
  })
  const saved = await Promise.race([
    noteRespond(message.id, {
      status: answer.status,
      shortItems: Array.isArray(answer.shortItems) ? answer.shortItems : [],
      responseNote: answer.status === 'incomplete' ? String(message.responseNote || '') : '',
      responderName: state.packed?.user || '',
    }).then(
      value => ({ type: 'saved', value }),
      error => ({ type: 'error', error }),
    ),
    saveDismiss,
  ])
  if (saved.type === 'dismiss' || session !== packedSession) return { ok: false, error: 'Cancelled' }
  packedWait = null
  packedWaitMode = ''
  if (saved.type === 'error') {
    const msg = saved.error.message || 'บันทึกไม่สำเร็จ'
    await showPackedResult(msg, 'error')
    return noteError(msg)
  }
  const updated = saved.value?.message || { ...message, status: answer.status }
  await showWarn({
    title: updated.status === 'complete' ? 'บันทึกว่าครบแล้ว' : 'บันทึกว่าไม่ครบแล้ว',
    titleTone: updated.status === 'incomplete' ? 'alert' : '',
    figure: noteShortCode(updated),
    detail: noteConfirmDetail(updated),
  })
  lastError = ''
  updateTray()
  return { ok: true }
}

async function runPacked() {
  if (!state.packed?.token) {
    const signedIn = await ensureSignedIn(promptMeta({ kind: 'packedNotify' }))
    if (!signedIn) return { ok: false, error: 'Not signed in' }
  }
  if (!packedBranch()) {
    const meta = promptMeta({ kind: 'packedNotify' })
    promptMetaLast = meta
    await waitPacked({
      mode: 'result',
      text: 'ต้องเลือกสาขาใน Settings ก่อน',
      tone: 'error',
      hint: 'กด End เพื่อปิด',
      accent: 'pack',
      large: true,
      banner: meta.title,
      branchName: '',
    })
    if (!promptSwitch) hidePrompt()
    return { ok: false, error: 'Branch required' }
  }
  const inputText = await askText(promptMeta({ kind: 'packedNotify' }), true)
  if (inputText == null || !String(inputText).trim()) {
    if (!promptSwitch) hidePrompt()
    return { ok: false, error: 'Cancelled' }
  }
  const query = String(inputText).trim()
  if (isNoteMessageCode(query)) return await runNoteCheck(query)
  const session = packedSession
  sendPromptView({ mode: 'working', text: 'กำลังค้นหา...' })
  const pendingDismiss = new Promise(resolve => {
    packedWait = resolve
  })
  const lookup = await Promise.race([
    packedGet(query).then(
      value => ({ type: 'lookup', value }),
      error => ({ type: 'error', error }),
    ),
    pendingDismiss,
  ])
  if (lookup.type === 'dismiss' || session !== packedSession) return { ok: false, error: 'Cancelled' }
  packedWait = null
  if (lookup.type === 'error') {
    await showPackedResult(lookup.error.message || 'ส่งไม่สำเร็จ', 'error')
    return noteError(lookup.error.message)
  }
  return presentPacked(packedDecision(lookup.value?.matches), query)
}

async function runAction(id) {
  if (state.panel.arranging) return { ok: false, error: 'Arranging' }
  if (promptResolve || packedWait || promptActionId) {
    if (handoffPrompt(id)) return { ok: true }
    raisePrompt()
    return { ok: false, error: 'Busy' }
  }
  const action = state.actions.find(item => item.id === id && item.enabled)
  if (!action) return noteError('Unknown action')
  promptActionId = action.kind === 'packedNotify' || needsPrompt(action) ? id : null
  try {
    if (action.kind === 'packedNotify') return await runPacked(action)
    let inputText = ''
    if (needsPrompt(action)) {
      const meta = promptMeta(action)
      if (meta.accent === 'quote' && !state.packed?.token) {
        const signedIn = await ensureSignedIn(meta)
        if (!signedIn) return { ok: false, error: 'Not signed in' }
      }
      inputText = await askText(meta)
      if (inputText == null) return { ok: false, error: 'Cancelled' }
      const quoteId = quotationPasteId(action, inputText)
      if (quoteId && !state.packed?.token) {
        const signedIn = await ensureSignedIn(meta)
        if (!signedIn) return { ok: false, error: 'Not signed in' }
      }
      if (quoteId && state.packed?.token) {
        sendPromptView({ mode: 'working', text: 'กำลังตรวจบิลขาย...' })
        const sale = await existingSale(quoteId)
        if (sale) {
          const detail = [quoteId, sale.customer].filter(Boolean).join(' · ')
          await showWarn({
            title: 'เปิดบิลขายแล้ว',
            titleTone: 'alert',
            figure: String(sale.billNumber),
            amount: formatBaht(sale.amount),
            detail,
          })
          return { ok: false, error: 'Sale bill exists' }
        }
        hidePrompt()
      }
    }
    await restoreTarget()
    if (needsPrompt(action)) {
      const enterUp = { vk: vk('Enter'), up: true, name: 'Enter' }
      await sendEvents([...modifierReleaseEvents(), enterUp])
      await sleep(STEP_WAIT_MS)
    }
    if (action.kind === 'macro') await runMacro(action, inputText)
    else {
      const reply = await sendEvents(toEvents(action))
      if (!reply?.ok) throw new Error(reply?.error || 'Send failed')
    }
    lastError = ''
    updateTray()
    await pinOverlay()
    return { ok: true }
  } catch (error) {
    try { await sendEvents(modifierReleaseEvents()) } catch { startHelper() }
    await pinOverlay()
    return noteError(error.message)
  } finally {
    const next = promptSwitch
    promptSwitch = null
    promptActionId = null
    if (next) void runAction(next)
  }
}

function noteError(message) {
  lastError = message
  updateTray()
  return { ok: false, error: message }
}

function loginItemSettings(enabled) {
  if (app.isPackaged) return { openAtLogin: enabled }
  return {
    openAtLogin: enabled,
    path: process.execPath,
    args: [path.resolve(process.argv[1] || '.')],
  }
}

async function setStartup(enabled) {
  state.startWithWindows = Boolean(enabled)
  persist()
  app.setLoginItemSettings(loginItemSettings(enabled))
  await execFileAsync(SCHTASKS, ['/Delete', '/TN', TASK, '/F']).catch(() => null)
  return { ok: true }
}

function minHeight() {
  return MIN_HEIGHT
}

function applyLock() {
  if (!overlay || overlay.isDestroyed()) return
  overlay.setMovable(!state.panel.locked)
  overlay.setResizable(!state.panel.locked)
  overlay.setMinimumSize(MIN_WIDTH, minHeight())
  applyNoActivate()
}

let ignoreBoundsUntil = 0

function applyBounds() {
  if (!overlay || overlay.isDestroyed()) return
  const { bounds } = resolveBounds(
    state.panel.preferred,
    screen.getAllDisplays(),
    screen.getPrimaryDisplay(),
    state.panel.layout,
    state.actions.length,
  )
  ignoreBoundsUntil = Date.now() + 500
  overlay.setBounds(bounds)
  applyLock()
  const next = overlay.getBounds()
  state.panel.preferred = {
    ...state.panel.preferred,
    ...next,
    displayId: screen.getDisplayMatching(next).id,
  }
  persist()
}

function capturePreferred() {
  if (!overlay || overlay.isDestroyed() || state.panel.locked) return
  if (Date.now() < ignoreBoundsUntil) return
  const bounds = overlay.getBounds()
  state.panel.preferred = {
    ...bounds,
    displayId: screen.getDisplayMatching(bounds).id,
  }
  persist()
  broadcast()
}

function iconImage() {
  const width = 16
  const height = 16
  const buffer = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4
      const inside = Math.hypot(x - 7.5, y - 7.5) <= 6.2
      buffer[i] = inside ? 37 : 0
      buffer[i + 1] = inside ? 99 : 0
      buffer[i + 2] = inside ? 235 : 0
      buffer[i + 3] = inside ? 255 : 0
    }
  }
  return nativeImage.createFromBitmap(buffer, { width, height })
}

function viewPayload() {
  const appVersion = app.getVersion()
  return {
    ...viewState(state),
    appVersion,
    update: {
      ...updateState,
      ...formatUpdateStatus(updateState, appVersion),
    },
  }
}

function broadcast() {
  const view = viewPayload()
  for (const win of [overlay, settingsWindow, promptWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', view)
  }
  updateTray()
}

function promptChrome(title) {
  return {
    width: 720,
    height: 280,
    title,
    frame: false,
    transparent: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#f4f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  }
}

function bindPromptWindow() {
  promptWindow.on('close', event => {
    if (!app.isQuitting) {
      event.preventDefault()
      promptHold = false
      if (packedWait) dismissPacked()
      else finishPrompt(null)
      hidePrompt()
    }
  })
}

function ensurePromptWindow(title) {
  const nextTitle = title || 'แจ้งแพ็คเสร็จ'
  if (promptWindow && !promptWindow.isDestroyed()) {
    promptWindow.setTitle(nextTitle)
    return
  }
  promptWindow = new BrowserWindow(promptChrome(nextTitle))
  promptWindow.setAlwaysOnTop(true, 'screen-saver')
  const buf = promptWindow.getNativeWindowHandle()
  promptHwnd = Number(process.arch === 'x64' ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0))
  promptWindow.loadFile(path.join(__dirname, '..', 'renderer', 'prompt.html'))
  bindPromptWindow()
}

function showPrompt(meta) {
  promptMetaLast = meta || { placeholder: 'Text to paste' }
  const title = promptMetaLast.title || 'Paste text'
  ensurePromptWindow(title)
  deliverToPrompt(() => {
    if (promptMetaLast.large) placePrompt(720, 360)
    else placePrompt(420, 150)
    raisePrompt()
    promptWindow.webContents.send('prompt:reset', {
      ...promptMetaLast,
      signedInAs: state.packed?.user || '',
      branchName: promptMetaLast.accent === 'pack' ? packedBranchName(state.packed?.branch) : '',
    })
  })
}

function createOverlay() {
  const startSize = layoutPreset(state.panel.layout, state.actions.length)
  overlay = new BrowserWindow({
    width: startSize.width,
    height: startSize.height,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    frame: false,
    thickFrame: true,
    transparent: false,
    backgroundColor: '#1f2937',
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    resizable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  overlay.setAlwaysOnTop(true, 'screen-saver')
  overlay.setFocusable(false)
  overlay.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'))
  overlay.once('ready-to-show', () => {
    const buf = overlay.getNativeWindowHandle()
    overlayHwnd = Number(process.arch === 'x64' ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0))
    applyBounds()
    applyNoActivate()
    if (state.panel.visible) overlay.showInactive()
    pinOverlay()
  })
  overlay.on('moved', capturePreferred)
  overlay.on('resized', capturePreferred)
}

function showButtons() {
  if (!overlay || overlay.isDestroyed()) return
  if (!state.panel.visible) setVisible(true)
  pinOverlay()
}

function showSettings() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show()
    settingsWindow.focus()
    return
  }
  settingsWindow = new BrowserWindow({
    width: 520,
    height: 640,
    title: 'Shortcut Buttons',
    show: false,
    backgroundColor: '#f4f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  settingsWindow.loadFile(path.join(__dirname, '..', 'renderer', 'settings.html'))
  settingsWindow.once('ready-to-show', () => {
    const buf = settingsWindow.getNativeWindowHandle()
    settingsHwnd = Number(process.arch === 'x64' ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0))
    settingsWindow.show()
  })
  settingsWindow.on('closed', () => {
    settingsWindow = null
    settingsHwnd = 0
  })
}

function setVisible(visible) {
  state.panel.visible = Boolean(visible)
  persist()
  if (!overlay || overlay.isDestroyed()) return
  if (state.panel.visible) overlay.showInactive()
  else overlay.hide()
  broadcast()
}

function setLocked(locked) {
  state.panel.locked = Boolean(locked)
  if (state.panel.locked) state.panel.arranging = false
  persist()
  applyLock()
  broadcast()
}

function setArranging(arranging) {
  state.panel.arranging = state.panel.locked ? false : Boolean(arranging)
  persist()
  broadcast()
}

function fitPanelToActions(previousActions) {
  const before = layoutGrid(state.panel.layout, previousActions)
  const after = layoutGrid(state.panel.layout, state.actions)
  if (after.columns === before.columns) return false
  state.panel.preferred = scalePanelWidth(
    state.panel.preferred,
    before.columns,
    after.columns,
    state.panel.layout,
  )
  return true
}

function setLayout(layout) {
  const next = normalizeLayout(layout)
  const preset = layoutPreset(next, state.actions.length)
  state.panel.layout = next
  state.panel.preferred = {
    ...state.panel.preferred,
    width: preset.width,
    height: preset.height,
  }
  persist()
  applyBounds()
  broadcast()
}

let updateCheckFromMenu = false
let updateState = { status: 'idle', version: '', percent: 0, error: '' }

function setUpdateState(patch) {
  updateState = { ...updateState, ...patch }
  broadcast()
}

function installDownloadedUpdate() {
  app.isQuitting = true
  killHelper()
  autoUpdater.quitAndInstall(false, true)
}

async function promptInstallDownloadedUpdate(version) {
  const ver = String(version || updateState.version || '').trim()
  const { response } = await dialog.showMessageBox({
    type: 'info',
    title: 'Update ready',
    message: ver ? `RCW Shortcut Buttons v${ver} is ready to install.` : 'A new update is ready to install.',
    detail: 'Restart now to apply the update. Your panel position and login are kept.',
    buttons: ['Restart & Install', 'Later'],
    defaultId: 0,
    cancelId: 1,
  })
  if (response === 0) installDownloadedUpdate()
}

function setupUpdater() {
  if (!app.isPackaged) return
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('checking-for-update', () => {
    setUpdateState({ status: 'checking', error: '' })
  })
  autoUpdater.on('update-available', info => {
    const version = String(info?.version || '').trim()
    setUpdateState({ status: 'downloading', version, percent: 0, error: '' })
    if (!updateCheckFromMenu) return
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'info',
      title: 'Update available',
      message: version
        ? `Downloading v${version} in the background…`
        : 'Downloading update in the background…',
      detail: 'You will be prompted to restart once the download finishes.',
    })
  })
  autoUpdater.on('download-progress', progress => {
    const percent = Math.max(0, Math.min(100, Math.round(Number(progress?.percent) || 0)))
    if (updateState.status === 'downloading' && updateState.percent === percent) return
    setUpdateState({ status: 'downloading', percent, error: '' })
  })
  autoUpdater.on('update-downloaded', info => {
    const version = String(info?.version || updateState.version || '').trim()
    updateCheckFromMenu = false
    setUpdateState({ status: 'downloaded', version, percent: 100, error: '' })
    void promptInstallDownloadedUpdate(version)
  })
  autoUpdater.on('update-not-available', () => {
    setUpdateState({ status: 'upToDate', error: '' })
    if (!updateCheckFromMenu) return
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'info',
      title: 'RCW Shortcut Buttons',
      message: `You're up to date (v${app.getVersion()})`,
    })
  })
  autoUpdater.on('error', error => {
    const message = String(error?.message || error || 'Unknown error')
    setUpdateState({ status: 'error', error: message })
    if (!updateCheckFromMenu) return
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'error',
      title: 'Update check failed',
      message,
    })
  })
  autoUpdater.checkForUpdates().catch(() => null)
}

function checkForUpdatesFromMenu(showDialog = true) {
  if (!app.isPackaged) {
    if (showDialog) {
      dialog.showMessageBox({
        type: 'info',
        title: 'RCW Shortcut Buttons',
        message: `Running development build (v${app.getVersion()}).`,
        detail: 'Updates are only checked in the installed app.',
      })
    } else {
      setUpdateState({ status: 'error', error: 'Installed app only' })
    }
    return
  }
  if (updateState.status === 'downloaded') {
    void promptInstallDownloadedUpdate(updateState.version)
    return
  }
  if (updateState.status === 'checking' || updateState.status === 'downloading') {
    if (showDialog) {
      const formatted = formatUpdateStatus(updateState, app.getVersion())
      dialog.showMessageBox({
        type: 'info',
        title: 'RCW Shortcut Buttons',
        message: formatted.settingsText || 'Checking for updates…',
      })
    }
    return
  }
  updateCheckFromMenu = Boolean(showDialog)
  setUpdateState({ status: 'checking', error: '' })
  autoUpdater.checkForUpdates().catch(error => {
    const message = String(error?.message || error || 'Unknown error')
    setUpdateState({ status: 'error', error: message })
    if (updateCheckFromMenu) {
      updateCheckFromMenu = false
      dialog.showMessageBox({
        type: 'error',
        title: 'Update check failed',
        message,
      })
    }
  })
}

function updateTray() {
  if (!tray) return
  const appVersion = app.getVersion()
  const upd = formatUpdateStatus(updateState, appVersion)
  const tooltip = lastError
    ? `RCW Shortcut Buttons v${appVersion}: ${lastError}`
    : updateState.status === 'downloading' || updateState.status === 'downloaded'
      ? `RCW Shortcut Buttons v${appVersion} · ${upd.settingsText}`
      : `RCW Shortcut Buttons v${appVersion}`
  tray.setToolTip(tooltip)
  trayMenu = Menu.buildFromTemplate([
    { label: `RCW Shortcut Buttons v${appVersion}`, enabled: false },
    { type: 'separator' },
    {
      label: state.panel.visible ? 'Hide Buttons' : 'Show Buttons',
      click: () => setVisible(!state.panel.visible),
    },
    {
      label: state.panel.locked ? 'Unlock Position' : 'Lock Position',
      click: () => setLocked(!state.panel.locked),
    },
    {
      label: 'Arrange buttons',
      type: 'checkbox',
      checked: state.panel.arranging,
      enabled: !state.panel.locked,
      click: item => setArranging(item.checked),
    },
    {
      label: 'Layout',
      submenu: [
        {
          label: '2 rows',
          type: 'radio',
          checked: state.panel.layout !== '1x4',
          click: () => setLayout('2x2'),
        },
        {
          label: '1 row',
          type: 'radio',
          checked: state.panel.layout === '1x4',
          click: () => setLayout('1x4'),
        },
      ],
    },
    { label: 'Settings', click: showSettings },
    {
      label: upd.menuLabel,
      enabled: upd.menuEnabled,
      click: () => {
        if (updateState.status === 'downloaded') installDownloadedUpdate()
        else checkForUpdatesFromMenu(true)
      },
    },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: state.startWithWindows,
      click: item => setStartup(item.checked).catch(() => broadcast()),
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        app.isQuitting = true
        killHelper()
        app.quit()
      },
    },
  ])
}

function wireIpc() {
  ipcMain.handle('state:get', () => viewPayload())
  ipcMain.handle('updater:check', () => {
    checkForUpdatesFromMenu(false)
    return { ok: true }
  })
  ipcMain.handle('updater:install', () => {
    if (updateState.status === 'downloaded') installDownloadedUpdate()
    return { ok: true }
  })
  ipcMain.handle('actions:save', (_event, actions) => {
    const previous = state.actions
    state.actions = normalizeActions(actions)
    const resized = fitPanelToActions(previous)
    persist()
    if (resized) applyBounds()
    applyLock()
    broadcast()
    return viewPayload()
  })
  ipcMain.handle('action:run', (_event, id) => runAction(id))
  ipcMain.handle('slots:swap', (_event, fromSlot, toSlot) => {
    const previous = state.actions
    state.actions = swapSlots(state.actions, Number(fromSlot), Number(toSlot))
    const resized = fitPanelToActions(previous)
    persist()
    if (resized) applyBounds()
    broadcast()
    return viewPayload()
  })
  ipcMain.handle('panel:arrange', (_event, arranging) => {
    setArranging(arranging)
    return viewPayload()
  })
  ipcMain.handle('prompt:submit', (_event, text) => {
    finishPrompt(typeof text === 'string' ? text : '')
    return { ok: true }
  })
  ipcMain.handle('prompt:cancel', () => {
    finishPrompt(null)
    return { ok: true }
  })
  ipcMain.handle('prompt:dismiss', () => {
    dismissPacked()
    return { ok: true }
  })
  ipcMain.handle('prompt:choose', (_event, id) => {
    const resolve = packedWait
    packedWait = null
    if (resolve) resolve({ type: 'choice', id: String(id || '') })
    return { ok: true }
  })
  ipcMain.handle('prompt:noteRespond', (_event, payload) => {
    if (!packedWait || packedWaitMode !== 'noteCheck') return { ok: false }
    const resolve = packedWait
    packedWait = null
    packedWaitMode = ''
    resolve({
      type: 'noteRespond',
      status: payload?.status === 'incomplete' ? 'incomplete' : 'complete',
      shortItems: Array.isArray(payload?.shortItems) ? payload.shortItems : [],
    })
    return { ok: true }
  })
  ipcMain.handle('prompt:login', (_event, input) => {
    const resolve = packedWait
    packedWait = null
    if (resolve) {
      resolve({
        type: 'login',
        base: input?.base,
        username: input?.username,
        password: input?.password,
      })
    }
    return { ok: true }
  })
  ipcMain.handle('packed:login', async (_event, input) => signInPacked(input))
  ipcMain.handle('packed:branch', (_event, branch) => {
    const next = normalizePacked({ ...state.packed, branch })
    if (!next.branch) return { ok: false, error: 'ต้องเลือกสาขา' }
    state.packed = next
    persist()
    broadcast()
    return { ok: true }
  })
  ipcMain.handle('panel:lock', (_event, locked) => {
    setLocked(locked)
    return viewPayload()
  })
  ipcMain.handle('panel:visible', (_event, visible) => {
    setVisible(visible)
    return viewPayload()
  })
  ipcMain.handle('panel:layout', (_event, layout) => {
    setLayout(layout)
    return viewPayload()
  })
  ipcMain.handle('startup:set', async (_event, enabled) => {
    await setStartup(enabled)
    broadcast()
    return viewPayload()
  })
}

app.on('second-instance', () => {
  if (overlay && !overlay.isDestroyed() && state.panel.visible) overlay.showInactive()
})

function resetConfigFromInstall() {
  if (!app.isPackaged) return
  const stampPath = path.join(path.dirname(process.execPath), 'config-reset.stamp')
  const seenPath = path.join(userData, 'config-reset.seen')
  if (!fs.existsSync(stampPath)) return
  const stamp = fs.readFileSync(stampPath, 'utf8')
  const seen = fs.existsSync(seenPath) ? fs.readFileSync(seenPath, 'utf8') : ''
  if (stamp === seen) return
  const file = path.join(userData, 'config.json')
  let parsed = null
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    try {
      parsed = JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8'))
    } catch { /* first install */ }
  }
  saveState(file, applyInstallDefaults(parsed))
  fs.writeFileSync(seenPath, stamp)
}

app.whenReady().then(async () => {
  resetConfigFromInstall()
  configPath = path.join(app.getPath('userData'), 'config.json')
  state = loadState(configPath)
  startHelper()
  tray = new Tray(iconImage())
  tray.on('click', showButtons)
  tray.on('double-click', showButtons)
  tray.on('right-click', () => {
    if (trayMenu) tray.popUpContextMenu(trayMenu)
  })
  wireIpc()
  createOverlay()
  updateTray()
  setInterval(rememberForeground, 250)
  screen.on('display-removed', () => applyBounds())
  screen.on('display-added', () => applyBounds())
  if (state.startWithWindows) await setStartup(true).catch(() => null)
  setupUpdater()
})

app.on('window-all-closed', event => {
  event.preventDefault()
})

app.on('before-quit', () => {
  app.isQuitting = true
  killHelper()
})
