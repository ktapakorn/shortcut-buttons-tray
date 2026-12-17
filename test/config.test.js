const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  MAX_ACTIONS,
  layoutGrid,
  scalePanelWidth,
  defaultActions,
  defaultQpSteps,
  formatPasteText,
  viewState,
  normalizePacked,
  packedDecision,
  packedOutcomeText,
  packedChoiceLabel,
  stripBarcodeFrame,
  isNoteMessageCode,
  normalizeNoteMessageCode,
  noteShortCode,
  noteResultText,
  noteConfirmDetail,
  formatUpdateStatus,
  quotationPasteId,
  promptMeta,
  MAX_LABEL,
  DEFAULT_COLOR,
  normalizeActions,
  validateAction,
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
  defaultState,
  vk,
} = require('../src/main/config')

function names(events) {
  return events.map(event => `${event.name}:${event.up ? 'up' : 'down'}`)
}

test('defaults match the current till setup', () => {
  const actions = defaultActions()
  assert.deepEqual(actions.map(action => [action.id, action.label, action.slot, action.color]), [
    ['ss', 'รายการขาย', 0, '#d61f1f'],
    ['txt', 'เปิดใบเสนอ', 1, '#2563eb'],
    ['sts', 'รายการใบเสนอ', 2, '#2563eb'],
    ['drawer', 'ลิ้นชัก', 3, '#21fd6e'],
    ['packed', 'แจ้งแพ็คเสร็จ', 4, '#0f766e'],
  ])
  const txt = actions.find(action => action.id === 'txt')
  assert.deepEqual(txt.steps.map(step => step.type), defaultQpSteps().map(step => step.type))
  assert.deepEqual(txt.steps[0], { type: 'keys', hold: [], tap: ['Alt', 'S', 'T', 'S'] })
  assert.equal(txt.steps[2].prefix, 'QP')
  assert.equal(txt.steps[2].digits, 6)
  assert.ok(needsPrompt(txt))
  assert.deepEqual(actions.find(action => action.id === 'ss').steps[0].tap, ['Alt', 'S', 'V'])
  assert.equal(defaultState().panel.layout, '1x4')
  assert.equal(defaultState().panel.preferred.width, 450)
  const packed = actions.find(action => action.id === 'packed')
  assert.equal(packed.kind, 'packedNotify')
  assert.equal(packed.url, undefined)
  assert.equal(needsPrompt(packed), true)
  assert.deepEqual(promptMeta(packed), { large: true, accent: 'pack', title: 'แจ้งแพ็คเสร็จ', placeholder: 'QW000123, W006 หรือ M001' })
  assert.equal(defaultState().packed.base, 'https://qt.rcwos.com')
  assert.equal(defaultState().packed.token, '')
})

test('ask-for-input adds a paste step and removing it clears the prompt', () => {
  const [plain] = normalizeActions([{ label: 'New', hold: ['Alt'], tap: ['S'] }])
  assert.equal(needsPrompt(plain), false)
  const withPaste = normalizeActions([{
    label: 'New',
    kind: 'macro',
    steps: [
      { type: 'keys', hold: ['Alt'], tap: ['S'] },
      { type: 'pasteInput' },
    ],
  }])[0]
  assert.equal(needsPrompt(withPaste), true)
  assert.equal(withPaste.steps.some(step => step.type === 'pasteInput'), true)
  const removed = {
    ...withPaste,
    steps: withPaste.steps.filter(step => step.type !== 'pasteInput'),
  }
  assert.equal(needsPrompt(removed), false)
})

test('QP paste pads to 6 digits then adds prefix', () => {
  const step = { type: 'pasteInput', prefix: 'QP', digits: 6 }
  assert.equal(formatPasteText(step, '454'), 'QP000454')
  assert.equal(formatPasteText(step, '000454'), 'QP000454')
  assert.equal(formatPasteText(step, '1234567'), 'QP1234567')
  assert.equal(formatPasteText(step, ' 4-5-4 '), 'QP000454')
  assert.equal(formatPasteText({ type: 'pasteInput' }, 'hello'), 'hello')
  assert.match(promptMeta({ kind: 'macro', steps: [step] }).placeholder, /QP000454/)
  assert.equal(promptMeta({ kind: 'macro', steps: [step] }).large, true)
  assert.equal(promptMeta({ kind: 'macro', steps: [step] }).title, 'เปิดใบเสนอ')
  assert.equal(promptMeta({ kind: 'macro', steps: [step] }).accent, 'quote')
  assert.equal(quotationPasteId({ steps: [step] }, '454'), 'QP000454')
  assert.equal(quotationPasteId({ steps: [{ type: 'pasteInput' }] }, 'hello'), '')
})

test('rejects a ninth button and grows the grid at five', () => {
  const extra = Array.from({ length: MAX_ACTIONS + 1 }, (_, i) => ({
    label: `B${i}`,
    hold: ['Alt'],
    tap: ['S'],
  }))
  assert.throws(() => normalizeActions(extra), /eight/)
  const eight = extra.slice(0, 8)
  assert.equal(normalizeActions(eight).length, 8)
  const four = layoutGrid('2x2', defaultActions().slice(0, 4))
  assert.deepEqual(four, { cells: 4, columns: 2, rows: 2 })
  assert.deepEqual(layoutGrid('2x2', defaultActions()), { cells: 6, columns: 3, rows: 2 })
  const wide = layoutGrid('2x2', eight)
  assert.deepEqual(wide, { cells: 8, columns: 4, rows: 2 })
  const row = layoutGrid('1x4', eight)
  assert.deepEqual(row, { cells: 8, columns: 8, rows: 1 })
  const five = defaultActions().slice(0, 4).concat([{ label: 'X', hold: ['Alt'], tap: ['S'], slot: 4 }])
  assert.deepEqual(layoutGrid('1x4', five), { cells: 5, columns: 5, rows: 1 })
  assert.deepEqual(layoutGrid('2x2', five), { cells: 6, columns: 3, rows: 2 })
  assert.equal(scalePanelWidth({ width: 350 }, 4, 5, '1x4').width, Math.round(350 * 5 / 4))
})

test('label can be 32 characters and each button keeps its font size', () => {
  const label = 'A'.repeat(MAX_LABEL)
  assert.equal(validateAction({ label, hold: ['Alt'], tap: ['S'] }), null)
  assert.match(validateAction({ label: `${label}X`, hold: ['Alt'], tap: ['S'] }), /long/)
  const [action] = normalizeActions([{ label: 'Sale', fontSize: 22, hold: ['Alt'], tap: ['S'] }])
  assert.equal(action.fontSize, 22)
  const [tiny] = normalizeActions([{ label: 'Sale', fontSize: 2, hold: ['Alt'], tap: ['S'] }])
  assert.equal(tiny.fontSize, 8)
})

test('button color keeps valid hex and falls back for junk', () => {
  const [ok] = normalizeActions([{ label: 'Sale', color: '#dc2626', hold: ['Alt'], tap: ['S'] }])
  assert.equal(ok.color, '#dc2626')
  const [upper] = normalizeActions([{ label: 'Sale', color: '#ABC123', hold: ['Alt'], tap: ['S'] }])
  assert.equal(upper.color, '#abc123')
  const [bad] = normalizeActions([{ label: 'Sale', color: 'blue', hold: ['Alt'], tap: ['S'] }])
  assert.equal(bad.color, DEFAULT_COLOR)
  const [missing] = normalizeActions([{ label: 'Sale', hold: ['Alt'], tap: ['S'] }])
  assert.equal(missing.color, DEFAULT_COLOR)
})

test('validates keys and empty taps', () => {
  assert.match(validateAction({ label: 'X', hold: ['Alt'], tap: [] }), /key/)
  assert.match(validateAction({ label: 'X', hold: ['Alt'], tap: ['Nope'] }), /Unknown/)
  assert.equal(validateAction({ label: 'X', hold: ['Alt'], tap: ['S'] }), null)
})

test('Alt+V hold vs Alt then V tap', () => {
  assert.deepEqual(names(toEvents({ hold: ['Alt'], tap: ['V'] })), [
    'Alt:down', 'V:down', 'V:up', 'Alt:up',
  ])
  assert.deepEqual(names(toEvents({ hold: [], tap: ['Alt', 'V'] })), [
    'Alt:down', 'Alt:up', 'V:down', 'V:up',
  ])
  assert.equal(validateAction({ label: 'X', hold: [], tap: ['Alt', 'V'] }), null)
})

test('SS and STS event order, then modifier release', () => {
  assert.deepEqual(names(toEvents({ label: 'SS', hold: ['Alt'], tap: ['S', 'S'] })), [
    'Alt:down', 'S:down', 'S:up', 'S:down', 'S:up', 'Alt:up',
  ])
  assert.deepEqual(names(toEvents({ label: 'STS', hold: ['Alt'], tap: ['S', 'T', 'S'] })), [
    'Alt:down', 'S:down', 'S:up', 'T:down', 'T:up', 'S:down', 'S:up', 'Alt:up',
  ])
  assert.equal(vk('Alt'), 0xA4)
  assert.equal(vk('S'), 0x53)
  assert.deepEqual(modifierReleaseEvents().map(event => event.name), ['Alt', 'Ctrl', 'Shift', 'Win'])
})

test('typeYear offset -1 follows พ.ศ. or ค.ศ.', () => {
  const now = new Date('2026-08-17T00:00:00')
  assert.equal(eraFromCalendar(7), 'be')
  assert.equal(eraFromCalendar(1), 'ce')
  assert.equal(eraFromCalendar(undefined), 'ce')
  assert.equal(eraFromShownYear(2026, now), 'ce')
  assert.equal(eraFromShownYear(2569, now), 'be')
  assert.equal(eraFromShownYear(undefined, now), 'ce')
  assert.equal(typeYearText(-1, now, 'be'), '2568')
  assert.deepEqual(names(yearEvents(-1, now, 'be')), [
    '2:down', '2:up', '5:down', '5:up', '6:down', '6:up', '8:down', '8:up',
  ])
  assert.equal(typeYearText(-1, now, 'ce'), '2025')
  assert.deepEqual(names(yearEvents(-1, now, 'ce')), [
    '2:down', '2:up', '0:down', '0:up', '2:down', '2:up', '5:down', '5:up',
  ])
})

test('swapSlots snaps and swaps occupied cells', () => {
  const actions = normalizeActions(defaultActions())
  const moved = swapSlots(actions, 0, 3)
  assert.equal(moved.find(action => action.id === 'ss').slot, 3)
  const swapped = swapSlots(actions, 0, 1)
  assert.equal(swapped.find(action => action.id === 'ss').slot, 1)
  assert.equal(swapped.find(action => action.id === 'txt').slot, 0)
})

test('unknown kind is dropped; SS and STS remain', () => {
  const actions = normalizeActions([
    { id: 'ss', label: 'SS', hold: ['Alt'], tap: ['S', 'S'], slot: 0 },
    { id: 'bad', label: 'Bad', kind: 'nope', hold: ['Alt'], tap: ['S'] },
    { id: 'sts', label: 'STS', hold: ['Alt'], tap: ['S', 'T', 'S'], slot: 1 },
  ])
  assert.deepEqual(actions.map(action => action.id), ['ss', 'sts'])
})

test('atomic save and corrupt recovery', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scb-'))
  const file = path.join(dir, 'config.json')
  const state = {
    version: 1,
    actions: defaultActions(),
    panel: { preferred: { x: 10, y: 20, width: 140, height: 156, displayId: 1 }, locked: true, visible: true },
    startWithWindows: false,
  }
  saveState(file, state)
  const loaded = loadState(file)
  assert.equal(loaded.panel.locked, true)
  assert.equal(loaded.startWithWindows, false)
  assert.equal(loaded.actions[2].label, 'รายการใบเสนอ')
  assert.equal(loaded.actions[3].label, 'ลิ้นชัก')
  fs.writeFileSync(file, '{not json')
  const recovered = loadState(file)
  assert.equal(recovered.panel.locked, true)
  fs.writeFileSync(file, '{not json')
  fs.unlinkSync(`${file}.bak`)
  const defaults = loadState(file)
  assert.equal(defaults.actions[0].label, 'รายการขาย')
  assert.equal(defaults.startWithWindows, true)
})

test('reinstall keeps panel position and replaces the button recipes', () => {
  const previous = {
    version: 1,
    actions: [
      { label: 'Old', hold: ['Ctrl'], tap: ['C'], slot: 0 },
      { label: 'Extra', hold: ['Alt'], tap: ['X'], slot: 4 },
    ],
    panel: {
      preferred: { x: 852, y: 93, width: 351, height: 81, displayId: 371532091 },
      layout: '1x4',
      locked: true,
      visible: true,
    },
    startWithWindows: false,
  }
  const next = applyInstallDefaults(previous)
  assert.deepEqual(next.actions.map(action => action.id), ['ss', 'txt', 'sts', 'drawer', 'packed'])
  assert.deepEqual(next.actions.find(action => action.id === 'txt').steps[0], {
    type: 'keys',
    hold: [],
    tap: ['Alt', 'S', 'T', 'S'],
  })
  assert.deepEqual(next.panel.preferred, previous.panel.preferred)
  const widened = applyInstallDefaults({
    actions: defaultActions().slice(0, 4),
    panel: { layout: '1x4', preferred: { x: 10, y: 20, width: 350, height: 81 } },
  })
  assert.equal(widened.panel.preferred.width, Math.round(350 * 5 / 4))
  assert.equal(widened.panel.preferred.x, 10)
  assert.equal(next.panel.locked, true)
  assert.equal(next.startWithWindows, false)
  const fresh = applyInstallDefaults(null)
  assert.equal(fresh.actions[0].label, 'รายการขาย')
  assert.equal(fresh.panel.preferred.x, null)
})

test('reinstall keeps the packed login and drops the old browser button', () => {
  const next = applyInstallDefaults({
    actions: [{ id: 'packed', label: 'แจ้งแพ็คเสร็จ', kind: 'openUrl', url: 'https://shop.example.com/packed-notify', slot: 4 }],
    packed: { base: 'https://shop.example.com', token: 'till-token', user: 'แพ็ค' },
    panel: { layout: '1x4', preferred: { x: 12, y: 24, width: 450, height: 81 } },
    startWithWindows: true,
  })
  assert.equal(next.actions.find(action => action.id === 'packed').kind, 'packedNotify')
  assert.equal(next.packed.token, 'till-token')
  assert.equal(next.packed.user, 'แพ็ค')
  assert.equal(next.packed.base, 'https://shop.example.com')
  assert.equal(viewState(next).packed.token, undefined)
  assert.equal(viewState(next).packed.signedIn, true)
})

test('packed branch is required and named', () => {
  assert.equal(normalizePacked({ branch: '2' }).branch, '2')
  assert.equal(normalizePacked({ branch: '9' }).branch, '')
  assert.equal(normalizePacked({}).branch, '')
  const view = viewState({ packed: { branch: '5', token: 'till-token', user: 'แพ็ค' } })
  assert.equal(view.packed.branch, '5')
  assert.equal(view.packed.branchName, 'เซ็นทรัลแพค')
  assert.equal(view.packed.token, undefined)
})

test('old packed url becomes the api origin', () => {
  const merged = mergeState(defaultState(), {
    actions: [{ id: 'packed', label: 'แจ้งแพ็คเสร็จ', kind: 'openUrl', url: 'http://till.local/packed-notify?q=1', slot: 4 }],
  })
  assert.equal(merged.actions[0].kind, 'packedNotify')
  assert.equal(merged.packed.base, 'http://till.local')
  assert.equal(merged.packed.token, '')
})

test('packed decision sends, skips, or asks when several match', () => {
  const linked = { id: 'QW000123', customer: 'สมชาย', pickupNumber: 'W006', canSend: true, line: { kind: 'ready' } }
  assert.equal(packedDecision([]).type, 'missing')
  assert.equal(packedDecision([]).message, 'ไม่พบออเดอร์')
  assert.equal(packedDecision([linked]).type, 'send')
  assert.equal(packedDecision([{ ...linked, packedNotice: 'sent' }]).type, 'already')
  for (const scan of [2, 3, 4]) {
    const later = packedDecision([{ ...linked, packedNotice: 'sent' }])
    assert.equal(later.type, 'already', `scan ${scan}`)
    assert.equal(later.message, 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ · สมชาย · W006')
    assert.deepEqual(later.warn, {
      title: 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ',
      titleTone: 'alert',
      figure: 'W006',
      detail: 'QW000123\nสมชาย',
    })
  }
  assert.equal(packedDecision([{ id: 'QW1', blockReason: 'ยังไม่ชำระเงิน', canSend: false }]).type, 'blocked')
  assert.equal(packedDecision([{ id: 'QW1', canSkip: true, line: { kind: 'none' } }]).type, 'skip')
  const skipped = packedDecision([{ id: 'QW1', customer: 'เอ', pickupNumber: 'P1', packedNotice: 'skipped', canSend: false, line: { kind: 'blocked' } }])
  assert.equal(skipped.type, 'alreadySkipped')
  assert.equal(skipped.message, 'แพ็คแล้ว · ลูกค้าบล็อก LINE · เอ · P1')
  const choose = packedDecision([linked, { ...linked, id: 'QW000124', pickupNumber: 'P006' }])
  assert.equal(choose.type, 'choose')
  assert.equal(choose.matches.length, 2)
  const duplicate = packedDecision([
    { ...linked, id: 'NEW', customer: 'ใหม่', date: '04/12/2026' },
    { ...linked, id: 'OLD', customer: 'เก่า', date: '01/12/2026' },
  ])
  assert.equal(duplicate.type, 'send')
  assert.equal(duplicate.order.id, 'NEW')
  assert.equal(packedChoiceLabel({ id: 'QW9', customer: 'บี', pickupNumber: 'W9', shipMethod: 'รับเอง' }), 'QW9 · W9 · บี · มารับเอง')
  assert.equal(packedOutcomeText('send', { ok: true, order: linked }), 'ส่งแล้ว · สมชาย · W006')
  assert.equal(packedOutcomeText('send', { ok: true, alreadySent: true, order: linked }), 'แจ้งลูกค้าแล้ว ห้ามแจ้งซ้ำ · สมชาย · W006')
  assert.equal(packedOutcomeText('skip', { ok: true, order: { customer: 'เอ', pickupNumber: 'P1', line: { kind: 'none' } } }), 'แพ็คแล้ว · ไม่ได้แจ้ง LINE · เอ · P1')
  assert.equal(packedOutcomeText('send', { ok: false, error: 'ยังไม่ชำระเงิน' }), 'ยังไม่ชำระเงิน')
})

test('saved shorter config keeps its buttons and gains packed notice', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scb-packed-'))
  const file = path.join(dir, 'config.json')
  saveState(file, {
    version: 1,
    actions: defaultActions().slice(0, 3),
    panel: { preferred: {} },
  })
  const loaded = loadState(file)
  assert.deepEqual(loaded.actions.map(action => action.id), ['ss', 'txt', 'sts', 'packed'])
  assert.equal(loaded.actions.find(action => action.id === 'packed').kind, 'packedNotify')
})

test('layout 1x4 is stored and unknown layout falls back to 2x2', () => {
  const row = mergeState(defaultState(), {
    actions: defaultActions(),
    panel: { layout: '1x4', preferred: {} },
  })
  assert.equal(row.panel.layout, '1x4')
  const bad = mergeState(defaultState(), {
    actions: defaultActions(),
    panel: { layout: '3x3', preferred: {} },
  })
  assert.equal(bad.panel.layout, '2x2')
  assert.equal(defaultState().panel.layout, '1x4')
})

test('locked panel clears arranging', () => {
  const merged = mergeState(defaultState(), {
    actions: defaultActions(),
    panel: { arranging: true, locked: true, preferred: {} },
  })
  assert.equal(merged.panel.arranging, false)
})

test('resolveBounds allows a short 1x4 overlay', () => {
  const preferred = { x: 10, y: 10, width: 360, height: 48, displayId: 1 }
  const displays = [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]
  const result = resolveBounds(preferred, displays, displays[0], '1x4')
  assert.equal(result.temporary, false)
  assert.equal(result.bounds.height, 48)
})

test('saved x y survive a changed display id after restart', () => {
  const preferred = { x: 988, y: 35, width: 350, height: 81, displayId: 99 }
  const displays = [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]
  const result = resolveBounds(preferred, displays, displays[0], '1x4')
  assert.equal(result.temporary, false)
  assert.equal(result.bounds.x, 988)
  assert.equal(result.bounds.y, 35)
  const home = resolveBounds(
    { ...preferred, x: 2020 },
    [{ id: 99, workArea: { x: 1920, y: 0, width: 1920, height: 1080 } }],
    displays[0],
  )
  assert.equal(home.temporary, false)
  assert.equal(home.bounds.x, 2020)
})

test('detects and normalizes 80mm note message codes without catching order numbers', () => {
  assert.equal(stripBarcodeFrame(' ^*m261215-001* '), 'M261215-001')
  assert.equal(isNoteMessageCode('M001'), true)
  assert.equal(isNoteMessageCode('m1'), true)
  assert.equal(isNoteMessageCode('M261215-001'), true)
  assert.equal(isNoteMessageCode('^*M261215-01*'), true)
  assert.equal(isNoteMessageCode('M0'), false)
  assert.equal(isNoteMessageCode('M000'), false)
  assert.equal(isNoteMessageCode('M261215-0'), false)
  assert.equal(isNoteMessageCode('QW000123'), false)
  assert.equal(isNoteMessageCode('W006'), false)
  assert.equal(isNoteMessageCode(''), false)

  assert.equal(normalizeNoteMessageCode('m1'), 'M001')
  assert.equal(normalizeNoteMessageCode('M01'), 'M001')
  assert.equal(normalizeNoteMessageCode('M001'), 'M001')
  assert.equal(normalizeNoteMessageCode('M1234'), 'M1234')
  assert.equal(normalizeNoteMessageCode('^*M261215-01*'), 'M261215-001')

  assert.equal(noteShortCode({ id: 'M261215-001', shortCode: 'M001' }), 'M001')
  assert.equal(noteShortCode({ id: 'M261215-001', shortCode: '' }), 'M261215-001')
  assert.equal(noteResultText('complete', { id: 'M261215-001', shortCode: 'M001' }), 'บันทึกแล้ว · M001 · ครบ')
  assert.equal(noteResultText('incomplete', { id: 'M261215-001', shortCode: 'M001' }), 'บันทึกแล้ว · M001 · ไม่ครบ')

  assert.equal(
    noteConfirmDetail({ status: 'complete', customer: 'สมชาย', quotationId: 'QW000123', items: [] }),
    'สมชาย · QW000123',
  )
  assert.equal(
    noteConfirmDetail({
      status: 'incomplete',
      items: [
        { name: 'A', qty: 4, unit: 'ผืน', isShort: true, availableQty: 1 },
        { name: 'B', qty: 2, unit: 'ม้วน', isShort: true, availableQty: 0 },
        { name: 'C', qty: 3, unit: 'ใบ', isShort: true, availableQty: 2 },
        { name: 'D', qty: 5, unit: 'เส้น', isShort: true, availableQty: 0 },
        { name: 'E', qty: 1, unit: 'กล่อง', isShort: true, availableQty: 0 },
      ],
    }),
    'A (มี 1/4 ผืน)\nB (มี 0/2 ม้วน)\nC (มี 2/3 ใบ)\nและอีก 2 รายการ',
  )
})

test('formats updater status across all lifecycle states', () => {
  assert.deepEqual(formatUpdateStatus({ status: 'idle' }, '0.3.2'), {
    menuLabel: 'Check for updates…',
    menuEnabled: true,
    settingsText: '',
    buttonLabel: 'Check for updates',
    buttonDisabled: false,
  })
  assert.deepEqual(formatUpdateStatus({ status: 'checking' }, '0.3.2'), {
    menuLabel: 'Checking for updates…',
    menuEnabled: false,
    settingsText: 'Checking for updates…',
    buttonLabel: 'Checking…',
    buttonDisabled: true,
  })
  assert.deepEqual(formatUpdateStatus({ status: 'downloading', version: '0.3.3', percent: 42.6 }, '0.3.2'), {
    menuLabel: 'Downloading v0.3.3 (43%)…',
    menuEnabled: false,
    settingsText: 'Downloading v0.3.3 (43%)…',
    buttonLabel: 'Downloading 43%…',
    buttonDisabled: true,
  })
  assert.deepEqual(formatUpdateStatus({ status: 'downloaded', version: '0.3.3', percent: 100 }, '0.3.2'), {
    menuLabel: 'Restart to install v0.3.3',
    menuEnabled: true,
    settingsText: 'Update v0.3.3 ready to install',
    buttonLabel: 'Restart to install v0.3.3',
    buttonDisabled: false,
  })
  assert.deepEqual(formatUpdateStatus({ status: 'upToDate' }, '0.3.2'), {
    menuLabel: 'Check for updates…',
    menuEnabled: true,
    settingsText: 'Up to date (v0.3.2)',
    buttonLabel: 'Check for updates',
    buttonDisabled: false,
  })
  assert.deepEqual(formatUpdateStatus({ status: 'error', error: 'net::ERR_INTERNET_DISCONNECTED' }, '0.3.2'), {
    menuLabel: 'Check for updates…',
    menuEnabled: true,
    settingsText: 'Update failed: net::ERR_INTERNET_DISCONNECTED',
    buttonLabel: 'Retry update check',
    buttonDisabled: false,
  })
})
