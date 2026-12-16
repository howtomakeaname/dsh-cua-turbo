import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const libre = '/Applications/LibreOffice.app/Contents/MacOS/soffice'
const ended = child => child.exitCode !== null || child.signalCode !== null

function within(promise, ms) {
  let timer
  return Promise.race([
    promise.then(() => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), ms) }),
  ]).finally(() => clearTimeout(timer))
}

// Wait for the process itself to end; SIGKILL is a last resort. The caller
// only proceeds once the previous app is gone, so the next trial starts clean.
export async function closeApp(child, { termMs = 3000, killMs = 3000 } = {}) {
  if (!child || ended(child)) return
  const exit = new Promise(resolve => child.once('exit', resolve))
  child.kill('SIGTERM')
  if (!(await within(exit, termMs)) && !ended(child)) {
    child.kill('SIGKILL')
    await within(exit, killMs)
  }
  if (!ended(child)) throw new Error('Test application did not exit')
}

export async function launch(folder, task, data) {
  const profile = join(folder, 'profile')
  mkdirSync(profile, { recursive: true })
  const office = ['writer', 'calc', 'slides'].includes(task)
  let child
  if (office) {
    const user = join(profile, 'user')
    mkdirSync(user)
    writeFileSync(join(user, 'registrymodifications.xcu'), `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="ShowTipOfTheDay" oor:op="fuse"><value>false</value></prop></item>
<item oor:path="/org.openoffice.Office.Common/Misc"><prop oor:name="FirstRun" oor:op="fuse"><value>false</value></prop></item>
</oor:items>`)
    const base = data.documentName ?? 'Quarterly'
    const ext = { writer: 'odt', calc: 'ods', slides: 'odp' }[task]
    const doc = join(folder, base + '.' + ext)
    const source = join(folder, base + (task === 'writer' ? '.txt' : '.f' + ext))
    writeFileSync(source, task === 'writer' ? data.original.join('\n') + '\n' : data.xml)
    const flags = ['-env:UserInstallation=' + pathToFileURL(profile).href, '--nologo', '--nofirststartwizard', '--norestore']
    const convert = spawn(libre, [...flags, '--headless', '--convert-to', ext, '--outdir', folder, source], { stdio: 'ignore' })
    await new Promise((resolve, reject) => { convert.on('exit', resolve); convert.on('error', reject) })
    if (convert.exitCode !== 0 || !existsSync(doc)) throw new Error('Failed to create test document')
    child = spawn(libre, [...flags, doc], { stdio: 'ignore' })
  } else {
    const initial = join(profile, 'Default')
    mkdirSync(initial)
    const roots = {}
    for (const [i, key] of ['bookmark_bar', 'other', 'synced'].entries()) {
      roots[key] = { type: 'folder', id: String(i + 1), name: key, children: [] }
    }
    const items = data.bookmarks ?? [{ name: 'Project notes', url: 'https://example.invalid/notes' }]
    roots.bookmark_bar.children = items.map(({ name, url }, index) => ({ type: 'url', id: String(index + 4), name, url }))
    writeFileSync(join(initial, 'Bookmarks'), JSON.stringify({ version: 1, roots }))
    child = spawn(chrome, ['--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-sync', '--disable-extensions', '--force-renderer-accessibility',
      '--window-size=1150,830', data.bookmarkManager === true ? 'chrome://bookmarks/' : 'about:blank'], { stdio: 'ignore' })
  }
  if (!child.pid) throw new Error('Failed to start test application')
  const exit = new Promise(resolve => { if (ended(child)) resolve(); else child.once('exit', resolve) })
  const close = () => closeApp(child)
  await within(exit, 3300)
  if (ended(child)) throw new Error('Isolated process ended')
  return { folder, profile, selector: String(child.pid), name: office ? 'LibreOffice' : 'Google Chrome', close }
}
