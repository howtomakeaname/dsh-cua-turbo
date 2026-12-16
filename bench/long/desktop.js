import { mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { closeApp } from '../apps/desktop.js'
import { connectPage, waitForPort } from './cdp.js'

const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

export async function launchBrowser(folder, spec) {
  const profile = join(folder, 'profile')
  mkdirSync(join(profile, 'Default'), { recursive: true })
  writeFileSync(join(profile, 'Default', 'Preferences'), JSON.stringify({
    translate: { enabled: false },
    intl: { accept_languages: 'zh-CN,zh,en-US,en' },
  }))
  const child = spawn(spec.edge ? edge : chrome, [
    '--user-data-dir=' + profile,
    '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-sync', '--disable-extensions',
    '--disable-translate', '--disable-features=Translate,TranslateUI,MediaRouter', '--force-renderer-accessibility',
    spec.record ? '--window-size=1100,980' : '--window-size=1100,850',
    spec.start, ...(spec.tabs ?? []),
  ], { stdio: 'ignore' })
  if (!child.pid) throw new Error('Failed to start the browser')
  try {
    const port = await waitForPort(profile)
    const cdp = await connectPage(port)
    const deadline = performance.now() + 20000
    for (;;) {
      const state = await cdp.evaluate('({ ready: document.readyState, href: location.href })').catch(() => null)
      if (state?.ready === 'complete' && /^https?:/.test(state.href)) break
      if (performance.now() >= deadline) throw new Error('Browser page did not finish loading')
      await delay(150)
    }
    return {
      folder, profile, selector: String(child.pid), name: spec.edge ? 'Microsoft Edge' : 'Google Chrome', port, cdp,
      close: async () => { cdp.close(); await closeApp(child) },
    }
  } catch (error) {
    await closeApp(child).catch(() => {})
    throw error
  }
}
