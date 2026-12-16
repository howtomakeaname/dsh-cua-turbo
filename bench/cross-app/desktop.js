import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launch } from '../apps/desktop.js'
import { launchBrowser } from '../long/desktop.js'
import { readItems } from '../office/tasks.js'
import { readDocument } from '../scenarios/documents.js'

async function web(folder, spec) {
  const server = createServer((req, res) => {
    if (req.url !== '/') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(spec.html)
  })
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port + '/'
  const stop = () => {
    server.close()
    server.closeAllConnections()
  }
  try {
    const app = await launchBrowser(folder, { start: url, edge: true })
    return {
      ...app,
      inspect: () => app.cdp.evaluate(spec.inspect),
      close: async () => {
        try {
          await app.close()
        } finally {
          stop()
        }
      },
    }
  } catch (error) {
    stop()
    throw error
  }
}

export async function openApp(folder, spec) {
  if (spec.task === 'web') return web(folder, spec)
  if (spec.task === 'text') {
    mkdirSync(folder)
    const path = join(folder, spec.documentName + '.txt')
    writeFileSync(path, spec.original.join('\n'))
    const selector = execFileSync(process.env.FLOW_TEXT_LAUNCHER, [path], {
      encoding: 'utf8',
      timeout: 15000,
    }).trim()
    if (!/^[1-9]\d+$/.test(selector)) throw new Error('Expected new TextEdit process')
    return {
      selector,
      name: 'TextEdit',
      inspect: () => readFileSync(path, 'utf8').split('\n'),
      async close() {
        const pid = Number(selector)
        // Never terminate an application that predated the trial.
        if (
          execFileSync('/bin/ps', ['-p', selector, '-o', 'comm='], { encoding: 'utf8' })
            .trim()
            .endsWith('/TextEdit')
        ) {
          process.kill(pid, 'SIGTERM')
        }
      },
    }
  }
  const app = await launch(folder, spec.task, spec)
  return {
    ...app,
    inspect: () =>
      spec.task === 'writer' ? readItems(app, spec) : readDocument(join(folder, spec.documentName + '.ods')),
  }
}
