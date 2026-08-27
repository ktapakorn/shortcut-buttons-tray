const fs = require('fs')
const path = require('path')

const required = [
  'src/main/main.js',
  'src/main/preload.js',
  'src/main/config.js',
  'src/renderer/overlay.html',
  'src/renderer/settings.html',
  'src/renderer/prompt.html',
  'scripts/send-input.ps1',
  'build/installer.nsh',
]

const root = path.resolve(__dirname, '..')
const missing = required.filter(file => !fs.existsSync(path.join(root, file)))
if (missing.length) {
  console.error(`Missing required files:\n${missing.map(file => `- ${file}`).join('\n')}`)
  process.exit(1)
}
console.log('Package files verified.')
