const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { modifierReleaseEvents, eraFromShownYear, typeYearText } = require('../src/main/config')

const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const SCRIPT = path.join(__dirname, '..', 'scripts', 'send-input.ps1')

function startHelper() {
  const child = spawn(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  child.stdout.setEncoding('utf8')
  let buf = ''
  const waiters = []
  child.stdout.on('data', chunk => {
    buf += chunk
    let index
    while ((index = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, index).trim()
      buf = buf.slice(index + 1)
      if (!line) continue
      const waiter = waiters.shift()
      if (waiter) waiter(JSON.parse(line))
    }
  })
  return {
    child,
    request(payload) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('helper timeout')), 15000)
        waiters.push(reply => {
          clearTimeout(timer)
          resolve(reply)
        })
        child.stdin.write(`${JSON.stringify(payload)}\n`)
      })
    },
    close() {
      child.stdin.end()
      child.kill()
    },
  }
}

test('helper getfg and modifier-up burst', async () => {
  const helper = startHelper()
  try {
    const fg = await helper.request({ id: '1', cmd: 'getfg' })
    assert.equal(fg.ok, true)
    assert.ok(Number(fg.hwnd) > 0)
    const top = await helper.request({ id: '1b', cmd: 'keeptop', hwnd: fg.hwnd })
    assert.equal(top.ok, true)
    const sent = await helper.request({
      id: '2',
      events: modifierReleaseEvents().map(event => ({ vk: event.vk, up: event.up })),
    })
    assert.equal(sent.ok, true)
    const cal = await helper.request({ id: 'cal', cmd: 'calendar' })
    assert.equal(cal.ok, true)
    const shown = Number(cal.year)
    const ce = new Date().getFullYear()
    assert.ok(shown === ce || shown === ce + 543, `Windows year ${shown}`)
    const now = new Date()
    const era = eraFromShownYear(shown, now)
    assert.equal(typeYearText(-1, now, era), String(shown - 1))
  } finally {
    helper.close()
  }
})
