import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

// Both the destination of a screen share and its credentials are local
// decisions. Never consult a file in the agent's project or follow a symlink.
export async function privateSetting(home, name) {
  const invalid = () => new Error('Expected an owner-only ~/.dsh/' + name + ' file (chmod 600)')
  const file = await open(join(home, '.dsh', name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (error.code !== 'ENOENT') throw invalid()
  })
  if (!file) return
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096) throw invalid()
    return await file.readFile('utf8')
  } finally { await file.close() }
}
