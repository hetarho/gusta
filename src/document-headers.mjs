import { open } from 'node:fs/promises'
import path from 'node:path'
import { nativeDocuments } from './native.mjs'
import { quoteLine } from './spec-format.mjs'

// A board also needs the first title, which may come after the quote.
// Only complete lines qualify. Join raw bytes before decoding a split UTF-8 character.
async function readHeader(file, title) {
  let handle
  try {
    handle = await open(file, 'r')
    const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(8192))
    const bytes = buffer.subarray(0, bytesRead)
    const prefix = bytes.toString('utf8', 0, bytes.lastIndexOf(10) + 1)
    if ((!title || title.test(prefix)) && quoteLine(prefix) !== null) return prefix
    return Buffer.concat([bytes, await handle.readFile()]).toString('utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  } finally { await handle?.close() }
}

// Call through readInOrder. On Apple silicon the bounded reads beat launching a
// separate process for these headers. Full documents and Git blobs use their own readers.
export async function headerReader(directory, files, title) {
  const headers = process.platform === 'darwin' && process.arch === 'arm64'
    ? null : await nativeDocuments(directory, files, { headers: true })
  return name => {
    const header = headers?.get(name)
    if (header !== undefined && (!title || title.test(header))) return header
    return readHeader(path.join(directory, name), title)
  }
}
