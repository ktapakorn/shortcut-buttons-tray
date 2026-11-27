const fs = require('fs')
const path = require('path')
const { spawn, execFile } = require('child_process')
const { promisify } = require('util')
const { app, BrowserWindow, Menu, Tray, ipcMain, dialog, nativeImage, screen, clipboard, shell } = require('electron')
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
  openPackedUrl,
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
let promptMetaLast = { placeholder: 'Text to paste' }
let tray = null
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

function askText(meta) {
  if (promptResolve) return Promise.resolve(null)
  return new Promise(resolve => {
    promptResolve = resolve
    showPrompt(meta)
  })
}

function finishPrompt(text) {
  if (promptWindow && !promptWindow.isDestroyed()) promptWindow.hide()
  const resolve = promptResolve
  promptResolve = null
  if (resolve) resolve(text)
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

async function runAction(id) {
  if (state.panel.arranging) return { ok: false, error: 'Arranging' }
  const action = state.actions.find(item => item.id === id && item.enabled)
  if (!action) return noteError('Unknown action')
  if (action.kind === 'openUrl') {
    try {
      const inputText = await askText(promptMeta(action))
      if (inputText == null || !String(inputText).trim()) return { ok: false, error: 'Cancelled' }
      await shell.openExternal(openPackedUrl(action.url, inputText))
      lastError = ''
      updateTray()
      return { ok: true }
    } catch (error) {
      return noteError(error.message)
    }
  }
  try {
    let inputText = ''
    if (needsPrompt(action)) {
      inputText = await askText(promptMeta(action))
      if (inputText == null) return { ok: false, error: 'Cancelled' }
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

function broadcast() {
  for (const win of [overlay, settingsWindow, promptWindow]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', state)
  }
  updateTray()
}

function showPrompt(meta) {
  promptMetaLast = meta || { placeholder: 'Text to paste' }
  const title = promptMetaLast.title || 'Paste text'
  if (promptWindow && !promptWindow.isDestroyed()) {
    promptWindow.setTitle(title)
    promptWindow.show()
    promptWindow.focus()
    promptWindow.webContents.send('prompt:reset', promptMetaLast)
    return
  }
  promptWindow = new BrowserWindow({
    width: 420,
    height: title === 'Paste text' ? 120 : 150,
    title,
    show: false,
    alwaysOnTop: true,
    backgroundColor: '#f4f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  promptWindow.loadFile(path.join(__dirname, '..', 'renderer', 'prompt.html'))
  promptWindow.once('ready-to-show', () => {
    const buf = promptWindow.getNativeWindowHandle()
    promptHwnd = Number(process.arch === 'x64' ? buf.readBigUInt64LE(0) : buf.readUInt32LE(0))
    promptWindow.show()
    promptWindow.focus()
    promptWindow.webContents.send('prompt:reset', promptMetaLast)
  })
  promptWindow.on('close', event => {
    if (!app.isQuitting) {
      event.preventDefault()
      finishPrompt(null)
    }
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

function setupUpdater() {
  if (!app.isPackaged) return
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-not-available', () => {
    if (!updateCheckFromMenu) return
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'info',
      title: 'RCW Shortcut Buttons',
      message: `You're up to date (${app.getVersion()})`,
    })
  })
  autoUpdater.on('error', error => {
    if (!updateCheckFromMenu) return
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'error',
      title: 'Update check failed',
      message: String(error.message || error),
    })
  })
  autoUpdater.checkForUpdatesAndNotify().catch(() => null)
}

function checkForUpdatesFromMenu() {
  if (!app.isPackaged) {
    dialog.showMessageBox({
      type: 'info',
      title: 'RCW Shortcut Buttons',
      message: 'Updates are only checked in the installed app.',
    })
    return
  }
  updateCheckFromMenu = true
  autoUpdater.checkForUpdatesAndNotify().catch(error => {
    updateCheckFromMenu = false
    dialog.showMessageBox({
      type: 'error',
      title: 'Update check failed',
      message: String(error.message || error),
    })
  })
}

function updateTray() {
  if (!tray) return
  tray.setToolTip(lastError ? `Shortcut Buttons: ${lastError}` : 'RCW Shortcut Buttons')
  tray.setContextMenu(Menu.buildFromTemplate([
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
    { label: 'Check for updates…', click: () => checkForUpdatesFromMenu() },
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
  ]))
}

function wireIpc() {
  ipcMain.handle('state:get', () => state)
  ipcMain.handle('actions:save', (_event, actions) => {
    const previous = state.actions
    state.actions = normalizeActions(actions)
    const resized = fitPanelToActions(previous)
    persist()
    if (resized) applyBounds()
    applyLock()
    broadcast()
    return state
  })
  ipcMain.handle('action:run', (_event, id) => runAction(id))
  ipcMain.handle('slots:swap', (_event, fromSlot, toSlot) => {
    const previous = state.actions
    state.actions = swapSlots(state.actions, Number(fromSlot), Number(toSlot))
    const resized = fitPanelToActions(previous)
    persist()
    if (resized) applyBounds()
    broadcast()
    return state
  })
  ipcMain.handle('panel:arrange', (_event, arranging) => {
    setArranging(arranging)
    return state
  })
  ipcMain.handle('prompt:submit', (_event, text) => {
    finishPrompt(typeof text === 'string' ? text : '')
    return { ok: true }
  })
  ipcMain.handle('prompt:cancel', () => {
    finishPrompt(null)
    return { ok: true }
  })
  ipcMain.handle('panel:lock', (_event, locked) => {
    setLocked(locked)
    return state
  })
  ipcMain.handle('panel:visible', (_event, visible) => {
    setVisible(visible)
    return state
  })
  ipcMain.handle('panel:layout', (_event, layout) => {
    setLayout(layout)
    return state
  })
  ipcMain.handle('startup:set', async (_event, enabled) => {
    await setStartup(enabled)
    broadcast()
    return state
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
  tray.on('click', showSettings)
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
