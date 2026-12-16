import { childEnvironment } from '../environment.js'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { arch, homedir, release } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const execute = (file, args, options) => run(file, args, { ...options, env: childEnvironment() })

// No install script. Compile only an explicitly enabled local panel, once per
// source revision. Build in a private directory and publish the bundle atomically.
export async function buildPanel(signal, root = join(homedir(), 'Library', 'Caches', 'dsh-skydive'), realtime = false) {
  if (process.platform !== 'darwin' || parseInt(release()) < 25) throw new Error('The voice panel requires macOS 26 or later')
  const source = await readFile(new URL(realtime ? '../realtime/Panel.swift' : './Panel.swift', import.meta.url))
  const transcriber = await readFile(new URL(realtime ? '../realtime/Audio.swift' : './Transcriber.swift', import.meta.url))
  const display = realtime ? await readFile(new URL('../realtime/Display.swift', import.meta.url)) : ''
  const plist = await readFile(new URL(realtime ? '../realtime/Info.plist' : './Info.plist', import.meta.url))
  const key = createHash('sha256').update(arch()).update(source).update(transcriber).update(display).update(plist).digest('hex')
  const destination = join(root, key, realtime ? 'Skydive Realtime.app' : 'Skydive Voice.app')
  const binary = join('Contents', 'MacOS', 'Panel')
  await mkdir(join(root, key), { recursive: true, mode: 0o700 })
  try {
    await access(join(destination, binary))
  } catch {
    const dir = await mkdtemp(join(root, 'build-'))
    const app = join(dir, realtime ? 'Skydive Realtime.app' : 'Skydive Voice.app')
    const code = join(dir, 'main.swift')
    const audio = join(dir, 'Transcriber.swift')
    const sources = [code, audio]
    try {
      if (realtime) {
        const file = join(dir, 'Display.swift')
        await writeFile(file, display)
        sources.push(file)
      }
      await mkdir(join(app, 'Contents', 'MacOS'), { recursive: true })
      await writeFile(join(app, 'Contents', 'Info.plist'), plist)
      await writeFile(code, source)
      await writeFile(audio, transcriber)
      await execute('/usr/bin/swiftc', [...sources, '-o', join(app, binary)], { signal, timeout: 60000 })
      await execute('/usr/bin/codesign', ['--force', '--sign', '-', app], { signal })
      try { await rename(app, destination) } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  await execute('/usr/bin/codesign', ['--verify', '--strict', destination], { signal })
  return join(destination, binary)
}
