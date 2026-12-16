import { childEnvironment } from '../src/environment.js'
import { execFileSync } from 'node:child_process'
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { buildPanel } from '../src/voice/build.js'

const run = (file, args) => execFileSync(file, args, { env: childEnvironment() })
const dist = resolve('dist')
await mkdir(dist, { recursive: true })
const root = await mkdtemp(join(dist, 'build-'))
const app = join(root, 'SkyDive.app')
const contents = join(app, 'Contents')
const resources = join(contents, 'Resources')
const destination = join(dist, 'SkyDive.app')

try {
  const binary = await buildPanel(AbortSignal.timeout(90000), join(root, 'cache'), true)
  await mkdir(resources, { recursive: true })
  await mkdir(join(contents, 'MacOS'))
  await cp(binary, join(contents, 'MacOS', 'SkyDive'))
  const info = (await readFile('src/realtime/Info.plist', 'utf8'))
    .replace('DSH SkyDive Realtime', 'SkyDive').replace('org.dsh-skydive.realtime', 'org.dsh-skydive.client')
    .replace('<string>Panel</string>', '<string>SkyDive</string>')
    .replace('<key>LSUIElement</key><true/>', '<key>SkyDiveClient</key><true/><key>CFBundleIconFile</key><string>SkyDive</string>')
  await writeFile(join(contents, 'Info.plist'), info)
  for (const path of ['src', 'locale', 'package.json', 'SKILL.md']) {
    await cp(path, join(resources, path), { recursive: true, async filter(file) {
      const stat = await lstat(file)
      if (stat.isSymbolicLink() || basename(file).startsWith('.')) return false
      if (stat.isDirectory() || path === 'SKILL.md' || path === 'package.json') return true
      return path === 'locale' ? file.endsWith('.json') : /\.(?:js|plist)$/.test(file)
    } })
  }
  const iconset = join(root, 'SkyDive.iconset')
  await mkdir(iconset)
  run('/usr/bin/swift', ['client/Icon.swift', iconset])
  run('/usr/bin/iconutil', ['-c', 'icns', '-o', join(resources, 'SkyDive.icns'), iconset])
  run('/usr/bin/codesign', ['--force', '--sign', '-', app])
  run('/usr/bin/codesign', ['--verify', '--strict', app])
  // Stage and sign everything before replacing the previous local build.
  try { await rename(destination, join(root, 'previous.app')) } catch (e) { if (e.code !== 'ENOENT') throw e }
  try { await rename(app, destination) } catch (e) {
    await rename(join(root, 'previous.app'), destination).catch(() => {})
    throw e
  }
  console.log(destination)
} finally {
  await rm(root, { force: true, recursive: true })
}
