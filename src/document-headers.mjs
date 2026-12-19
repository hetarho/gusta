import { open, read, readFile, close } from 'node:fs'
import path from 'node:path'
import { nativeDocuments } from './native.mjs'
import { quoteLine } from './spec-format.mjs'

// A single promise per file keeps short header reads cheap. The buffer belongs
// to this call until the result is a string. Close even on a read or decode error.
function readHeader(file, title, buffers) {
  return new Promise((resolve, reject) => {
    const buffer = buffers.pop() ?? Buffer.allocUnsafe(8192)
    open(file, 'r', (error, fd) => {
      if (error) {
        buffers.push(buffer)
        return error.code === 'ENOENT' ? resolve(null) : reject(error)
      }
      function finish(problem, text) {
        buffers.push(buffer)
        close(fd, closeError => {
          if (problem || closeError) reject(problem ?? closeError)
          else resolve(text)
        })
      }
      read(fd, buffer, 0, buffer.length, null, (err, count) => {
        if (err) return finish(err)
        // Never inspect unused bytes left by the previous file.
        const bytes = buffer.subarray(0, count)
        const prefix = bytes.toString('utf8', 0, bytes.lastIndexOf(10) + 1)
        let complete
        try { complete = (!title || title.test(prefix)) && quoteLine(prefix) !== null }
        catch (error) { return finish(error) }
        if (complete) return finish(null, prefix)
        // The title can follow the quote. A partial UTF-8 character must
        // be joined to the rest of the same file before decoding.
        readFile(fd, (failure, rest) => {
          if (failure) return finish(failure)
          let text
          try { text = Buffer.concat([bytes, rest]).toString('utf8') }
          catch (error) { return finish(error) }
          finish(null, text)
        })
      })
    })
  })
}

// Call through readInOrder. On Apple silicon the bounded reads beat launching a
// separate process for these headers. Full documents and Git blobs use their own readers.
export async function headerReader(directory, files, title) {
  const headers = process.platform === 'darwin' && process.arch === 'arm64'
    ? null : await nativeDocuments(directory, files, { headers: true })
  const buffers = []
  return name => {
    const header = headers?.get(name)
    if (header !== undefined && (!title || title.test(header))) return header
    return readHeader(path.join(directory, name), title, buffers)
  }
}
