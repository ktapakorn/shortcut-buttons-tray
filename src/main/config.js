const fs = require('fs')
const path = require('path')

const MAX_ACTIONS = 8
const MAX_LABEL = 32
const MIN_FONT = 8
const MAX_FONT = 48
const DEFAULT_FONT = 14
const DEFAULT_COLOR = '#2563eb'
const MIN_WIDTH = 100
const MIN_HEIGHT = 40
const CONFIG_VERSION = 1
const STEP_WAIT_MS = 200
const LAYOUTS = {
  '2x2': { width: 140, height: 156, maxWidth: 720, maxHeight: 800 },
  '2x4': { width: 280, height: 156, maxWidth: 720, maxHeight: 800 },
  '1x4': { width: 360, height: 56, maxWidth: 720, maxHeight: 240 },
  '1x8': { width: 640, height: 56, maxWidth: 1200, maxHeight: 240 },
}

const MODIFIERS = {
  Alt: 0xA4,
  Ctrl: 0x11,
  Control: 0x11,
  Shift: 0x10,
  Win: 0x5B,
  Meta: 0x5B,
  Super: 0x5B,
}

const KEYS = {
  ...Object.fromEntries([... 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((c, i) => [c, 0x41 + i])),
  ...Object.fromEntries([... '0123456789'].map((c, i) => [c, 0x30 + i])),
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, 0x70 + i])),
  Left: 0x25,
  Up: 0x26,
  Right: 0x27,
  Down: 0x28,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0D,
  Escape: 0x1B,
  Space: 0x20,
  Insert: 0x2D,
  Delete: 0x2E,
}

function vk(name) {
  if (MODIFIERS[name] != null) return MODIFIERS[name]
  const upper = String(name).length === 1 ? String(name).toUpperCase() : String(name)
  return KEYS[upper] ?? KEYS[name] ?? null
}

function canonModifier(name) {
  if (name === 'Control' || name === 'Ctrl') return 'Ctrl'
  if (name === 'Meta' || name === 'Super' || name === 'Win') return 'Win'
  if (name === 'Alt' || name === 'Shift') return name
  return null
}

function normalizeHold(hold) {
  if (!Array.isArray(hold)) return []
  const seen = new Set()
  const out = []
  for (const name of hold) {
    const canon = canonModifier(name)
    if (!canon || seen.has(canon)) continue
    seen.add(canon)
    out.push(canon)
  }
  return out
}

function normalizeTap(tap) {
  if (!Array.isArray(tap)) return []
  return tap.map(key => {
    const mod = canonModifier(key)
    if (mod) return mod
    return String(key).length === 1 ? String(key).toUpperCase() : String(key)
  })
}

function defaultTxtSteps(pasteStep = { type: 'pasteInput' }) {
  return [
    { type: 'keys', hold: [], tap: ['Alt', 'S', 'T', 'S'] },
    { type: 'keys', hold: ['Alt'], tap: ['I'] },
    pasteStep,
    { type: 'keys', hold: ['Alt'], tap: ['R'] },
    { type: 'keys', hold: [], tap: ['Right', 'Right'] },
    { type: 'typeYear', offset: -1 },
    { type: 'keys', hold: ['Alt'], tap: ['S'] },
    { type: 'keys', hold: ['Alt'], tap: ['O'] },
    { type: 'keys', hold: [], tap: ['Enter'] },
  ]
}

function defaultQpSteps() {
  return defaultTxtSteps({ type: 'pasteInput', prefix: 'QP', digits: 6 })
}

function defaultActions() {
  return [
    {
      id: 'ss',
      label: 'รายการขาย',
      fontSize: 18,
      color: '#d61f1f',
      enabled: true,
      kind: 'macro',
      slot: 0,
      steps: [
        { type: 'keys', hold: [], tap: ['Alt', 'S', 'V'] },
        { type: 'keys', hold: ['Alt'], tap: ['S'] },
      ],
    },
    {
      id: 'txt',
      label: 'เปิดใบเสนอ',
      fontSize: 18,
      color: '#2563eb',
      enabled: true,
      kind: 'macro',
      slot: 1,
      steps: defaultQpSteps(),
    },
    {
      id: 'sts',
      label: 'รายการใบเสนอ',
      fontSize: 18,
      color: '#2563eb',
      enabled: true,
      kind: 'macro',
      slot: 2,
      steps: [
        { type: 'keys', hold: [], tap: ['Alt', 'S', 'T', 'S'] },
        { type: 'keys', hold: ['Alt'], tap: ['S'] },
      ],
    },
    {
      id: 'drawer',
      label: 'ลิ้นชัก',
      fontSize: 18,
      color: '#21fd6e',
      enabled: true,
      kind: 'macro',
      slot: 3,
      steps: [
        { type: 'keys', hold: [], tap: ['Alt', 'M', 'D'] },
        { type: 'keys', hold: ['Alt'], tap: ['S'] },
      ],
    },
    {
      id: 'packed',
      label: 'แจ้งแพ็คเสร็จ',
      fontSize: 15,
      color: '#0f766e',
      enabled: true,
      kind: 'packedNotify',
      slot: 4,
    },
  ]
}

const PACKED_BRANCHES = {
  '1': 'ผ้าใบราชวงศ์',
  '2': 'ราชวงศ์พัฒนา',
  '5': 'เซ็นทรัลแพค',
}

function packedBranchName(branch) {
  return PACKED_BRANCHES[String(branch || '')] || ''
}

function defaultPacked() {
  return { base: 'https://qt.rcwos.com', token: '', user: '', branch: '' }
}

function defaultState() {
  return {
    version: CONFIG_VERSION,
    actions: defaultActions(),
    panel: {
      preferred: { x: null, y: null, width: layoutPreset('1x4', defaultActions().length).width, height: 81, displayId: null },
      layout: '1x4',
      locked: false,
      visible: true,
      arranging: false,
    },
    startWithWindows: true,
    packed: defaultPacked(),
  }
}

function validateKeys(hold, tap) {
  if (!tap.length) return 'At least one key required'
  for (const name of hold) {
    if (vk(name) == null) return `Unknown modifier: ${name}`
  }
  for (const name of tap) {
    if (vk(name) == null) return `Unknown key: ${name}`
  }
  return null
}

function normalizeStep(step) {
  if (!step || typeof step !== 'object') throw new Error('Invalid step')
  if (step.type === 'pasteInput') {
    const prefix = typeof step.prefix === 'string' ? step.prefix.trim().slice(0, 12) : ''
    let digits = Number(step.digits)
    if (!Number.isInteger(digits)) digits = prefix ? 6 : 0
    digits = clamp(digits, 0, 12)
    if (!prefix && !digits) return { type: 'pasteInput' }
    return { type: 'pasteInput', prefix, digits: digits || 6 }
  }
  if (step.type === 'typeYear') {
    const offset = Number.isFinite(step.offset) ? Math.trunc(step.offset) : -1
    return { type: 'typeYear', offset }
  }
  if (step.type === 'wait') {
    const ms = clamp(Number(step.ms) || STEP_WAIT_MS, 0, 5000)
    return { type: 'wait', ms }
  }
  if (step.type === 'keys' || step.hold || step.tap) {
    const hold = normalizeHold(step.hold)
    const tap = normalizeTap(step.tap)
    const error = validateKeys(hold, tap)
    if (error) throw new Error(error)
    return { type: 'keys', hold, tap }
  }
  throw new Error('Unknown step')
}

function actionKind(action) {
  if (action?.kind === 'packedNotify' || action?.kind === 'openUrl') return 'packedNotify'
  if (action?.kind === 'macro') return action.kind
  if (action?.kind && action.kind !== 'keys') return action.kind
  return 'keys'
}

function normalizeUrlBase(value) {
  const text = String(value || '').trim()
  if (!text) return 'https://qt.rcwos.com'
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'https://qt.rcwos.com'
    return url.origin
  } catch {
    return 'https://qt.rcwos.com'
  }
}

function normalizePacked(value) {
  const packed = value && typeof value === 'object' ? value : {}
  const branch = String(packed.branch || '')
  return {
    base: normalizeUrlBase(packed.base),
    token: typeof packed.token === 'string' ? packed.token : '',
    user: typeof packed.user === 'string' ? packed.user.trim().slice(0, 80) : '',
    branch: packedBranchName(branch) ? branch : '',
  }
}

function packedFromParsed(parsed) {
  const saved = parsed?.packed && typeof parsed.packed === 'object' ? parsed.packed : {}
  let base = saved.base
  if (!base && Array.isArray(parsed?.actions)) {
    const raw = parsed.actions.find(action => action && (action.id === 'packed' || action.kind === 'openUrl' || action.kind === 'packedNotify'))
    if (raw?.url) base = raw.url
  }
  return normalizePacked({ base, token: saved.token, user: saved.user, branch: saved.branch })
}

function viewState(state) {
  const packed = normalizePacked(state?.packed)
  return {
    ...state,
    packed: {
      base: packed.base,
      user: packed.user,
      signedIn: Boolean(packed.token),
      branch: packed.branch,
      branchName: packedBranchName(packed.branch),
    },
  }
}

function orderWho(order) {
  return [order?.customer, order?.pickupNumber].map(part => String(part || '').trim()).filter(Boolean).join(' · ')
}

function packedResultText(kind, order) {
  const lead = {
    sent: 'ส่งแล้ว',
    already: 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ',
    skipped: 'แพ็คแล้ว · ไม่ได้แจ้ง LINE',
    blockedLine: 'แพ็คแล้ว · ลูกค้าบล็อก LINE',
  }[kind] || ''
  const who = orderWho(order)
  return who ? `${lead} · ${who}` : lead
}

function packedChoiceLabel(order) {
  const method = order?.shipMethod === 'รับเอง' ? 'มารับเอง' : String(order?.shipMethod || '').trim()
  const pickup = String(order?.pickupNumber || '').trim()
  const id = String(order?.id || '').trim()
  return [id, pickup && pickup !== id ? pickup : '', order?.customer, order?.date, method].map(part => String(part || '').trim()).filter(Boolean).join(' · ')
}

function latestPackedMatches(list) {
  const seen = new Set()
  const kept = []
  for (const order of list) {
    const key = String(order?.pickupNumber || '').trim().toUpperCase()
    if (key) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    kept.push(order)
  }
  return kept
}

function packedOrderDetail(order) {
  const id = String(order?.id || '').trim()
  const who = [order?.customer, order?.date].map(part => String(part || '').trim()).filter(Boolean).join(' · ')
  const name = String(order?.line?.displayName || '').trim()
  return [id, who, name ? `ส่งถึง ${name}` : ''].filter(Boolean).join('\n')
}

function packedDecision(matches) {
  const list = latestPackedMatches(Array.isArray(matches) ? matches.filter(item => item && typeof item === 'object') : [])
  if (!list.length) return { type: 'missing', message: 'ไม่พบออเดอร์' }
  if (list.length > 1) return { type: 'choose', matches: list }
  const order = list[0]
  if (order.blockReason) return { type: 'blocked', order, message: String(order.blockReason) }
  if (order.packedNotice === 'sent') {
    const amount = Number(order.amount)
    return {
      type: 'already',
      order,
      message: packedResultText('already', order),
      warn: {
        title: 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ',
        titleTone: 'alert',
        figure: String(order.pickupNumber || order.id || '').trim(),
        ...(Number.isFinite(amount) ? { amount } : {}),
        detail: packedOrderDetail(order),
      },
    }
  }
  if (order.canSend) return { type: 'send', order }
  if (order.packedNotice === 'skipped') {
    const kind = order.line?.kind === 'blocked' ? 'blockedLine' : 'skipped'
    return { type: 'alreadySkipped', order, message: packedResultText(kind, order) }
  }
  if (order.canSkip) return { type: 'skip', order }
  return { type: 'blocked', order, message: 'ส่งไม่ได้' }
}

function packedOutcomeText(action, result) {
  if (!result?.ok) return String(result?.error || 'ส่งไม่สำเร็จ')
  const order = result.order
  if (action === 'send') return packedResultText(result.alreadySent ? 'already' : 'sent', order)
  return packedResultText(order?.line?.kind === 'blocked' ? 'blockedLine' : 'skipped', order)
}

const NOTE_SHORT_RE = /^M(\d{1,4})$/i
const NOTE_DATED_RE = /^M(\d{6})-(\d{2,4})$/i

function stripBarcodeFrame(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/^\^\*/, '')
    .replace(/\*$/, '')
    .replace(/\s+/g, '')
    .toUpperCase()
}

function isNoteMessageCode(raw) {
  const cleaned = stripBarcodeFrame(raw)
  if (!cleaned) return false
  const shortMatch = cleaned.match(NOTE_SHORT_RE)
  if (shortMatch) {
    const seq = Number(shortMatch[1])
    return Number.isSafeInteger(seq) && seq > 0
  }
  const datedMatch = cleaned.match(NOTE_DATED_RE)
  if (datedMatch) {
    const seq = Number(datedMatch[2])
    return Number.isSafeInteger(seq) && seq > 0
  }
  return false
}

function normalizeNoteMessageCode(raw) {
  const cleaned = stripBarcodeFrame(raw)
  if (!cleaned) return ''
  const shortMatch = cleaned.match(NOTE_SHORT_RE)
  if (shortMatch) {
    const seq = Number(shortMatch[1])
    if (!Number.isSafeInteger(seq) || seq <= 0) return ''
    return `M${String(seq).padStart(Math.max(3, String(seq).length), '0')}`
  }
  const datedMatch = cleaned.match(NOTE_DATED_RE)
  if (datedMatch) {
    const seq = Number(datedMatch[2])
    if (!Number.isSafeInteger(seq) || seq <= 0) return ''
    return `M${datedMatch[1]}-${String(seq).padStart(Math.max(3, String(seq).length), '0')}`
  }
  return cleaned
}

function noteShortCode(msg) {
  const short = String(msg?.shortCode || '').trim()
  return short || String(msg?.id || '').trim()
}

function noteResultText(status, msg) {
  const code = noteShortCode(msg)
  const label = status === 'complete' ? 'ครบ' : 'ไม่ครบ'
  return code ? `บันทึกแล้ว · ${code} · ${label}` : `บันทึกแล้ว · ${label}`
}

function noteConfirmDetail(message, maxShortLines = 3) {
  const items = Array.isArray(message?.items) ? message.items : []
  if (message?.status === 'incomplete') {
    const shortLines = items
      .filter(it => it.isShort)
      .map(it => `${it.name} (มี ${it.availableQty ?? 0}/${it.qty}${it.unit ? ` ${it.unit}` : ''})`)
    if (shortLines.length) {
      if (shortLines.length <= maxShortLines) return shortLines.join('\n')
      return [...shortLines.slice(0, maxShortLines), `และอีก ${shortLines.length - maxShortLines} รายการ`].join('\n')
    }
  }
  return [message?.customer, message?.quotationId].map(part => String(part || '').trim()).filter(Boolean).join(' · ')
}

function formatUpdateStatus(info, currentVersion = '') {
  const status = String(info?.status || 'idle')
  const ver = String(info?.version || '').trim()
  const pct = Math.max(0, Math.min(100, Math.round(Number(info?.percent) || 0)))
  const err = String(info?.error || '').trim()
  const cur = String(currentVersion || '').trim()

  if (status === 'checking') {
    return {
      menuLabel: 'Checking for updates…',
      menuEnabled: false,
      settingsText: 'Checking for updates…',
      buttonLabel: 'Checking…',
      buttonDisabled: true,
    }
  }
  if (status === 'downloading') {
    const label = ver ? `Downloading v${ver} (${pct}%)…` : `Downloading update (${pct}%)…`
    return {
      menuLabel: label,
      menuEnabled: false,
      settingsText: label,
      buttonLabel: `Downloading ${pct}%…`,
      buttonDisabled: true,
    }
  }
  if (status === 'downloaded') {
    const label = ver ? `Restart to install v${ver}` : 'Restart to install update'
    return {
      menuLabel: label,
      menuEnabled: true,
      settingsText: ver ? `Update v${ver} ready to install` : 'Update ready to install',
      buttonLabel: label,
      buttonDisabled: false,
    }
  }
  if (status === 'upToDate') {
    return {
      menuLabel: 'Check for updates…',
      menuEnabled: true,
      settingsText: cur ? `Up to date (v${cur})` : 'Up to date',
      buttonLabel: 'Check for updates',
      buttonDisabled: false,
    }
  }
  if (status === 'error') {
    return {
      menuLabel: 'Check for updates…',
      menuEnabled: true,
      settingsText: err ? `Update failed: ${err}` : 'Update check failed',
      buttonLabel: 'Retry update check',
      buttonDisabled: false,
    }
  }
  return {
    menuLabel: 'Check for updates…',
    menuEnabled: true,
    settingsText: '',
    buttonLabel: 'Check for updates',
    buttonDisabled: false,
  }
}

function validateAction(action) {
  if (!action || typeof action !== 'object') return 'Invalid action'
  if (typeof action.label !== 'string' || !action.label.trim()) return 'Label required'
  if (action.label.trim().length > MAX_LABEL) return 'Label too long'
  const kind = actionKind(action)
  if (kind !== 'keys' && kind !== 'macro' && kind !== 'packedNotify') return 'Unknown kind'
  if (kind === 'packedNotify') return null
  if (kind === 'macro') {
    if (!Array.isArray(action.steps) || !action.steps.length) return 'At least one step required'
    try {
      action.steps.forEach(normalizeStep)
    } catch (error) {
      return error.message
    }
    return null
  }
  return validateKeys(normalizeHold(action.hold), normalizeTap(action.tap))
}

function normalizeColor(value) {
  const hex = String(value || '').trim().toLowerCase()
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : DEFAULT_COLOR
}

function normalizeSlot(slot, index) {
  const n = Number(slot)
  if (Number.isInteger(n) && n >= 0 && n < MAX_ACTIONS) return n
  return index
}

function normalizeAction(action, index) {
  const error = validateAction(action)
  if (error) throw new Error(error)
  const kind = actionKind(action)
  const base = {
    id: typeof action.id === 'string' && action.id ? action.id : `action-${index + 1}`,
    label: String(action.label).trim(),
    fontSize: clamp(Number(action.fontSize) || DEFAULT_FONT, MIN_FONT, MAX_FONT),
    color: normalizeColor(action.color),
    enabled: action.enabled !== false,
    kind,
    slot: normalizeSlot(action.slot, index),
  }
  if (kind === 'packedNotify') return base
  if (kind === 'macro') {
    return { ...base, steps: action.steps.map(normalizeStep) }
  }
  return {
    ...base,
    hold: normalizeHold(action.hold),
    tap: normalizeTap(action.tap),
  }
}

function assignSlots(actions) {
  const used = new Set()
  const out = actions.map((action, index) => {
    let slot = action.slot
    if (used.has(slot) || slot < 0 || slot >= MAX_ACTIONS) {
      slot = slotIndexes().find(item => !used.has(item))
      if (slot == null) slot = index % MAX_ACTIONS
    }
    used.add(slot)
    return { ...action, slot }
  })
  return out
}

function normalizeActions(actions) {
  if (!Array.isArray(actions)) throw new Error('Actions must be an array')
  if (actions.length > MAX_ACTIONS) throw new Error('At most eight buttons')
  const out = []
  for (let i = 0; i < actions.length; i += 1) {
    try {
      out.push(normalizeAction(actions[i], i))
    } catch {
      // ponytail: drop unknown kind / bad button, keep the rest
    }
  }
  return assignSlots(out)
}

function withDefaultPacked(actions) {
  if (actions.some(action => action.id === 'packed' || action.kind === 'packedNotify')) return actions
  if (actions.length >= MAX_ACTIONS) return actions
  const packed = defaultActions().find(action => action.id === 'packed')
  return assignSlots([...actions, packed])
}

function toEvents(action) {
  const hold = normalizeHold(action.hold)
  const tap = normalizeTap(action.tap)
  const error = validateKeys(hold, tap)
  if (error) throw new Error(error)
  const events = []
  for (const name of hold) events.push({ vk: vk(name), up: false, name })
  for (const name of tap) {
    events.push({ vk: vk(name), up: false, name })
    events.push({ vk: vk(name), up: true, name })
  }
  for (const name of [...hold].reverse()) events.push({ vk: vk(name), up: true, name })
  return events
}

function eraFromCalendar(calendar) {
  return Number(calendar) === 7 ? 'be' : 'ce'
}

function eraFromShownYear(shown, now = new Date()) {
  const year = Number(shown)
  if (!Number.isInteger(year)) return 'ce'
  return year >= now.getFullYear() + 400 ? 'be' : 'ce'
}

function typeYearText(offset = -1, now = new Date(), era = 'ce') {
  const year = now.getFullYear() + Number(offset || 0)
  return String(era === 'be' ? year + 543 : year)
}

function yearEvents(offset = -1, now = new Date(), era = 'ce') {
  return toEvents({ hold: [], tap: typeYearText(offset, now, era).split('') })
}

function formatPasteText(step, inputText) {
  const raw = String(inputText ?? '')
  if (!step || step.type !== 'pasteInput' || (!step.prefix && !step.digits)) return raw
  const digitsOnly = raw.replace(/\D/g, '')
  const width = step.digits > 0 ? step.digits : 6
  return `${step.prefix || ''}${digitsOnly.padStart(width, '0')}`
}

function promptMeta(action) {
  if (action?.kind === 'packedNotify') {
    return { large: true, accent: 'pack', title: 'แจ้งแพ็คเสร็จ', placeholder: 'QW000123, W006 หรือ M001' }
  }
  const step = (action?.steps || []).find(item => item.type === 'pasteInput')
  if (!step) return { placeholder: 'Text to paste' }
  const large = /^Q/i.test(step.prefix || '')
  if (step.prefix || step.digits) {
    const sample = formatPasteText(step, '454')
    return {
      large,
      accent: large ? 'quote' : '',
      title: large ? 'เปิดใบเสนอ' : '',
      placeholder: large ? sample : `Number → ${sample}`,
    }
  }
  return { placeholder: 'Text to paste' }
}

function quotationPasteId(action, inputText) {
  const step = (action?.steps || []).find(item => item.type === 'pasteInput')
  if (!step) return ''
  const id = formatPasteText(step, inputText).toUpperCase()
  return /^Q[A-Z]\d{3,}$/.test(id) ? id : ''
}

function needsPrompt(action) {
  if (action?.kind === 'packedNotify') return true
  return action?.kind === 'macro' && (action.steps || []).some(step => step.type === 'pasteInput')
}

function swapSlots(actions, fromSlot, toSlot) {
  if (fromSlot === toSlot) return actions.map(action => ({ ...action }))
  const source = actions.find(action => action.slot === fromSlot)
  if (!source) return actions.map(action => ({ ...action }))
  const target = actions.find(action => action.slot === toSlot)
  return actions.map(action => {
    if (action.id === source.id) return { ...action, slot: toSlot }
    if (target && action.id === target.id) return { ...action, slot: fromSlot }
    return { ...action }
  })
}

function modifierReleaseEvents() {
  return ['Alt', 'Ctrl', 'Shift', 'Win'].map(name => ({ vk: vk(name), up: true, name }))
}

function slotIndexes() {
  return Array.from({ length: MAX_ACTIONS }, (_, i) => i)
}

function isRowLayout(layout) {
  return layout === '1x4' || layout === '1x8'
}

function normalizeLayout(value) {
  return isRowLayout(value) ? '1x4' : '2x2'
}

function overlayCells(actions) {
  const list = Array.isArray(actions) ? actions : []
  let needed = list.length
  for (const action of list) {
    const slot = Number(action.slot)
    if (Number.isInteger(slot) && slot + 1 > needed) needed = slot + 1
  }
  return clamp(needed, 4, MAX_ACTIONS)
}

function layoutGrid(layout, actions) {
  const needed = overlayCells(actions)
  const row = isRowLayout(layout)
  if (row) return { cells: needed, columns: needed, rows: 1 }
  const columns = Math.max(2, Math.ceil(needed / 2))
  return { cells: columns * 2, columns, rows: 2 }
}

function layoutPreset(layout, count = 4) {
  const fake = Array.from({ length: count }, (_, i) => ({ slot: i }))
  const grid = layoutGrid(layout, fake)
  if (isRowLayout(layout)) {
    const four = LAYOUTS['1x4']
    return {
      width: Math.round(four.width * grid.columns / 4),
      height: four.height,
      maxWidth: LAYOUTS['1x8'].maxWidth,
      maxHeight: four.maxHeight,
    }
  }
  const two = LAYOUTS['2x2']
  return {
    width: Math.round(two.width * grid.columns / 2),
    height: two.height,
    maxWidth: LAYOUTS['2x4'].maxWidth,
    maxHeight: two.maxHeight,
  }
}

function scalePanelWidth(preferred, fromColumns, toColumns, layout) {
  if (!fromColumns || fromColumns === toColumns) return { ...preferred }
  const preset = layoutPreset(layout, toColumns)
  const next = Math.round((Number(preferred?.width) || preset.width) * toColumns / fromColumns)
  return {
    ...preferred,
    width: clamp(next, MIN_WIDTH, preset.maxWidth),
  }
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n))
}

function clampToWorkArea(bounds, area) {
  const width = Math.min(bounds.width, area.width)
  const height = Math.min(bounds.height, area.height)
  return {
    x: Math.min(area.x + area.width - width, Math.max(area.x, bounds.x)),
    y: Math.min(area.y + area.height - height, Math.max(area.y, bounds.y)),
    width,
    height,
  }
}

function pointInWorkArea(x, y, area) {
  return x >= area.x && y >= area.y && x < area.x + area.width && y < area.y + area.height
}

function nearestDisplay(x, y, displays) {
  let best = null
  let bestDist = Infinity
  for (const display of displays) {
    const area = display.workArea
    const cx = clamp(x, area.x, area.x + area.width)
    const cy = clamp(y, area.y, area.y + area.height)
    const dist = Math.hypot(x - cx, y - cy)
    if (dist < bestDist) {
      bestDist = dist
      best = display
    }
  }
  return best
}

function displayForPreferred(preferred, displays, primary) {
  const byId = displays.find(display => display.id === preferred?.displayId)
  if (byId) return byId
  if (Number.isFinite(preferred?.x) && Number.isFinite(preferred?.y)) {
    const containing = displays.find(display => pointInWorkArea(preferred.x, preferred.y, display.workArea))
    if (containing) return containing
    return nearestDisplay(preferred.x, preferred.y, displays) || primary || displays[0]
  }
  return primary || displays[0]
}

function resolveBounds(preferred, displays, primary, layout = '2x2', count = 4) {
  const preset = layoutPreset(layout, count)
  const width = clamp(Number(preferred?.width) || preset.width, MIN_WIDTH, preset.maxWidth)
  const height = clamp(Number(preferred?.height) || preset.height, MIN_HEIGHT, preset.maxHeight)
  if (Number.isFinite(preferred?.x) && Number.isFinite(preferred?.y)) {
    const display = displayForPreferred(preferred, displays, primary)
    return {
      bounds: clampToWorkArea({ x: preferred.x, y: preferred.y, width, height }, display.workArea),
      temporary: false,
    }
  }
  const area = (primary || displays[0]).workArea
  return {
    bounds: { x: area.x + area.width - width - 12, y: area.y + 12, width, height },
    temporary: true,
  }
}

function applyInstallDefaults(parsed) {
  const defaults = defaultState()
  if (!parsed || typeof parsed !== 'object') return defaults
  const previous = mergeState(defaults, parsed)
  const fromColumns = layoutGrid(previous.panel.layout, previous.actions).columns
  const toColumns = layoutGrid(previous.panel.layout, defaults.actions).columns
  return {
    version: CONFIG_VERSION,
    actions: defaults.actions,
    panel: {
      ...previous.panel,
      preferred: scalePanelWidth(previous.panel.preferred, fromColumns, toColumns, previous.panel.layout),
    },
    startWithWindows: previous.startWithWindows,
    packed: previous.packed,
  }
}

function mergeState(defaults, parsed) {
  if (!parsed || typeof parsed !== 'object') return defaults
  let actions
  try {
    actions = normalizeActions(parsed.actions)
    if (!actions.length) actions = defaults.actions
  } catch {
    actions = defaults.actions
  }
  const panelIn = parsed.panel && typeof parsed.panel === 'object' ? parsed.panel : {}
  const pref = panelIn.preferred && typeof panelIn.preferred === 'object' ? panelIn.preferred : {}
  const locked = Boolean(panelIn.locked)
  return {
    version: CONFIG_VERSION,
    actions,
    panel: {
      preferred: {
        x: Number.isFinite(pref.x) ? pref.x : null,
        y: Number.isFinite(pref.y) ? pref.y : null,
        width: Number.isFinite(pref.width) ? pref.width : defaults.panel.preferred.width,
        height: Number.isFinite(pref.height) ? pref.height : defaults.panel.preferred.height,
        displayId: Number.isFinite(pref.displayId) ? pref.displayId : null,
      },
      layout: normalizeLayout(panelIn.layout),
      locked,
      visible: panelIn.visible !== false,
      arranging: locked ? false : Boolean(panelIn.arranging),
    },
    startWithWindows: parsed.startWithWindows !== false,
    packed: packedFromParsed(parsed),
  }
}

function loadState(filePath) {
  const defaults = defaultState()
  const read = parsed => {
    const state = mergeState(defaults, parsed)
    return { ...state, actions: withDefaultPacked(state.actions) }
  }
  try {
    return read(JSON.parse(fs.readFileSync(filePath, 'utf8')))
  } catch {
    try {
      return read(JSON.parse(fs.readFileSync(`${filePath}.bak`, 'utf8')))
    } catch {
      return defaults
    }
  }
}

function saveState(filePath, state) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.tmp`
  const bak = `${filePath}.bak`
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2))
  if (fs.existsSync(filePath)) {
    try { fs.unlinkSync(bak) } catch { /* ponytail: stale bak is fine */ }
    fs.renameSync(filePath, bak)
  }
  fs.renameSync(tmp, filePath)
  if (!fs.existsSync(bak)) fs.copyFileSync(filePath, bak)
}

module.exports = {
  MAX_ACTIONS,
  MAX_LABEL,
  MIN_FONT,
  MAX_FONT,
  DEFAULT_FONT,
  DEFAULT_COLOR,
  normalizeColor,
  MIN_WIDTH,
  MIN_HEIGHT,
  STEP_WAIT_MS,
  normalizeLayout,
  layoutPreset,
  layoutGrid,
  overlayCells,
  scalePanelWidth,
  slotIndexes,
  defaultState,
  defaultActions,
  defaultTxtSteps,
  defaultQpSteps,
  formatPasteText,
  normalizeUrlBase,
  normalizePacked,
  packedBranchName,
  packedFromParsed,
  viewState,
  packedResultText,
  packedChoiceLabel,
  packedDecision,
  packedOutcomeText,
  stripBarcodeFrame,
  isNoteMessageCode,
  normalizeNoteMessageCode,
  noteShortCode,
  noteResultText,
  noteConfirmDetail,
  formatUpdateStatus,
  quotationPasteId,
  promptMeta,
  validateAction,
  normalizeActions,
  toEvents,
  eraFromCalendar,
  eraFromShownYear,
  typeYearText,
  yearEvents,
  needsPrompt,
  swapSlots,
  modifierReleaseEvents,
  resolveBounds,
  loadState,
  saveState,
  mergeState,
  applyInstallDefaults,
  vk,
}
