// A Desktop program receives a local path instead of the host's attachment
// service. Accept only bytes matching the image ID from this screenshot.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export async function labImage(ref, signal) {
  const digest = /^sha256:([a-f0-9]{64})$/.exec(ref?.attachmentId)?.[1]
  if (!digest || typeof ref.path !== 'string') throw new Error('Missing lab screenshot reference')
  const data = await readFile(ref.path, { signal })
  if (createHash('sha256').update(data).digest('hex') !== digest) throw new Error('Wrong screenshot content')
  return { data }
}
