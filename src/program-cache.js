// PTC workers outlive plugin hot reloads. Node caches ES modules by URL, and a
// query on single.js does not reach its static imports. Pin each host module
// generation to an immutable, content-addressed copy of the whole PTC source
// graph so every relative import resolves inside that same generation.
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const sourceRoot = fileURLToPath(new URL('.', import.meta.url))
const cacheBase = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'cache', 'dsh-skydive', 'ptc')
const FORMAT = 'dsh-skydive-ptc-v1'

function collect(directory, base = directory, found = []) {
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) collect(path, base, found)
    else if (entry.isFile() && entry.name.endsWith('.js')) {
      found.push({ path: relative(base, path).split(sep).join('/'), bytes: readFileSync(path) })
    }
  }
  return found
}

function complete(directory, hash) {
  try {
    const manifest = JSON.parse(readFileSync(join(directory, '.manifest.json'), 'utf8'))
    return manifest.format === FORMAT && manifest.hash === hash && existsSync(join(directory, 'single.js'))
  } catch {
    return false
  }
}

export function createProgramGeneration({ sourceDir = sourceRoot, cacheRoot = cacheBase } = {}) {
  const files = collect(sourceDir).sort((a, b) => a.path.localeCompare(b.path))
  if (!files.some(file => file.path === 'single.js')) throw new Error('PTC source snapshot is missing single.js')
  const digest = createHash('sha256').update(FORMAT).update('\0')
  for (const file of files) digest.update(file.path).update('\0').update(file.bytes).update('\0')
  const hash = digest.digest('hex')
  const directory = join(cacheRoot, hash)
  if (!complete(directory, hash)) {
    mkdirSync(cacheRoot, { recursive: true, mode: 0o700 })
    const temporary = join(cacheRoot, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`)
    mkdirSync(temporary, { mode: 0o700 })
    try {
      for (const file of files) {
        const target = join(temporary, ...file.path.split('/'))
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
        writeFileSync(target, file.bytes, { mode: 0o600 })
      }
      // The cache lives outside the package scope, so declare module type here.
      writeFileSync(join(temporary, 'package.json'), '{"type":"module"}\n', { mode: 0o600 })
      writeFileSync(join(temporary, '.manifest.json'),
        JSON.stringify({ format: FORMAT, hash, files: files.map(file => file.path) }), { mode: 0o600 })
      try {
        renameSync(temporary, directory)
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code) || !complete(directory, hash)) throw error
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true })
    }
  }
  if (!complete(directory, hash)) throw new Error('Unable to materialize PTC program generation')
  return {
    hash,
    directory,
    file: name => pathToFileURL(join(directory, name)).href,
  }
}

let current

export function getProgramGeneration() {
  if (!current) current = createProgramGeneration()
  return current
}

export function getProgramUrl(name = 'single.js') {
  return getProgramGeneration().file(name)
}
