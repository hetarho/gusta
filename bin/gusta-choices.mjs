#!/usr/bin/env node
import { serveGallery } from '../src/choice-server.mjs'

if (!process.send) throw new Error('Use gusta choices serve')
process.once('message', async ({ file, language, id }) => {
  const { key, port, pid, close } = await serveGallery({ root: process.cwd(), file, language, id })
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
  process.send({ key, port, pid })
})
