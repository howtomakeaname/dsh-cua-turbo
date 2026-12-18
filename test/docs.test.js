import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { firstInputChart } from '../bench/office/first-input.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => readFileSync(root + file, 'utf8').replaceAll('\r\n', '\n')
const project = 'https://github.com/howtomakeaname/dsh-cua-turbo/'

test('README charts match the recorded cross-app trials', () => {
  for (const lang of ['zh', 'en']) {
    const chart = read('docs/assets/first-input.' + lang + '.svg')
    assert.equal(chart, firstInputChart(lang), 'Regenerate with node bench/office/first-input.js')
  }
})

function checkLinks(file, packed) {
  const text = read(file).replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '')
  const links = text.matchAll(/\]\(([^)\s]+)\)|\b(?:src|href)="([^"]+)"/g)
  for (const [, markdown, html] of links) {
    const url = markdown || html
    const [path, anchor] = decodeURI(url).split('#')
    const context = file + ' → ' + url
    let target
    if (path.startsWith(project + 'blob/main/')) {
      target = path.slice((project + 'blob/main/').length)
    } else if (path.startsWith(project + 'actions/workflows/')) {
      target = '.github/' + path.slice((project + 'actions/').length)
    } else if (/^https?:/.test(path)) {
      continue
    } else {
      target = path ? posix.join(posix.dirname(file), path) : file
      if (packed) assert.ok(packed.has(target), 'Not packed: ' + context)
    }
    assert.ok(!target.startsWith('../') && existsSync(root + target), context)
    if (anchor) {
      const headings = [...read(target).matchAll(/^#+ (.+)$/gm)]
      assert.ok(headings.some(([, title]) => title.toLowerCase().replaceAll(' ', '-') === anchor), context)
    }
  }
}

test('guide links, headings and images resolve in the checkout', () => {
  for (const dir of ['', 'docs/', 'bench/']) {
    for (const file of readdirSync(root + dir, { recursive: Boolean(dir) })) {
      if (file.endsWith('.md')) checkLinks(dir + file.split(sep).join('/'))
    }
  }
})

test('the npm archive contains the DSH bundle and self-contained user guides', t => {
  const cache = mkdtempSync(join(tmpdir(), 'dsh-pack-'))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  const args = ['pack', '--cache', cache, '--offline', '--dry-run', '--ignore-scripts', '--json']
  // Windows ships npm.cmd. Invoke its JS entry point directly without a shell.
  const cli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  const [bin, ...commands] = process.platform === 'win32' ? [process.execPath, cli, ...args] : ['npm', ...args]
  const [archive] = JSON.parse(execFileSync(bin, commands, { cwd: root, encoding: 'utf8' }))
  const packed = new Set(archive.files.map(entry => entry.path))
  const manifest = JSON.parse(read('package.json'))
  for (const file of [manifest.main, manifest.icon, manifest.dsh.bundle.patch, 'src/ptc.js', 'SKILL.md',
    'locale/en.json', 'locale/zh.json', 'profiles/pointer-macos.yml', 'README.md', 'docs/README.en.md']) {
    assert.ok(packed.has(posix.normalize(file)), file)
  }
  for (const file of packed) {
    assert.doesNotMatch(file, /^(?:test\/|bench\/|\.local\/|\.github\/|docs\/handoff\.md$)/)
    if (file.endsWith('.md')) checkLinks(file, packed)
  }
})

test('the README badge matches the package and both demos support reduced motion', () => {
  const { version } = JSON.parse(read('package.json'))
  const badge = read('docs/assets/npm.svg')
  assert.match(read('docs/assets/wordmark.svg'), /DSH CUA Turbo/)
  assert.ok(badge.includes('>v' + version + '</text>'))
  for (const [lang, file] of [['zh', 'README.md'], ['en', 'docs/README.en.md']]) {
    const page = read(file)
    const demo = 'assets/rename.' + lang + '.svg'
    assert.ok(page.includes('alt="npm v' + version + '"'))
    assert.ok(page.includes('href="https://www.npmjs.com/package/dsh-cua-turbo"'))
    assert.ok(page.includes(demo))
    const svg = read('docs/' + demo)
    assert.match(svg, /prefers-reduced-motion:\s*reduce/)
    assert.doesNotMatch(svg, /<script|href="(?!#)/)
  }
})

test('the handover replay uses the input timestamps of the first successful sample', async () => {
  const { handover } = await import('../bench/office/handover.js')
  const { rows } = JSON.parse(read('bench/office/extended-natural-result.json'))
  const sample = rows.find(r => r.group === 'flow' && r.task === 'handover' && r.pair === 1)
  for (const lang of ['zh', 'en']) {
    const svg = read('docs/assets/handover.' + lang + '.svg')
    assert.equal(svg, handover(lang), 'Regenerate with node bench/office/handover.js')
    assert.equal(svg.match(/269v16/g).length, sample.inputs.length)
    assert.ok(svg.includes((sample.totalMs / 1000).toFixed(2) + ' s'))
    const cycle = Number(svg.match(/animation:play ([\d.]+)s/)[1])
    const moving = Number(svg.match(/(\d+)%,100%\{transform:translateX/)[1]) / 100
    assert.ok(Math.abs(cycle * moving * 8 - sample.totalMs / 1000) < 0.005)
  }
})
