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
  openPackedUrl,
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
  assert.equal(packed.kind, 'openUrl')
  assert.equal(packed.url, 'https://qt.rcwos.com')
  assert.equal(needsPrompt(packed), true)
  assert.deepEqual(promptMeta(packed), { title: 'แจ้งแพ็คเสร็จ', placeholder: 'QW000123 หรือ W006' })
  assert.equal(openPackedUrl(packed.url, 'W006'), 'https://qt.rcwos.com/packed-notify?q=W006')
  assert.equal(openPackedUrl(packed.url, '454'), 'https://qt.rcwos.com/packed-notify?q=454')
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

test('saved shorter config is not rewritten with extra defaults', () => {
  const merged = mergeState(defaultState(), {
    actions: defaultActions().slice(0, 3),
    panel: { preferred: {} },
  })
  assert.equal(merged.actions.length, 3)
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
