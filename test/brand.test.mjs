import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = file => readFileSync(new URL('../' + file, import.meta.url))
const extension = JSON.parse(read('vscode/package.json'))

test('the favicon and both VS Code sidebars preserve the website mark in monochrome', () => {
  const geometry = file => read(file).toString().match(/<circle[^>]+>|\bd="[^"]+"/g)
  const mark = geometry('site/assets/img/gusta.svg')
  assert.equal(mark.length, 9)
  assert.deepEqual(geometry('site/favicon.svg'), mark)
  for (const [view] of Object.values(extension.contributes.viewsContainers)) {
    assert.deepEqual(geometry('vscode/' + view.icon), mark)
  }
})

test('the Marketplace and both public skills ship the same local icon as the website', () => {
  const icon = read('site/assets/img/gusta.png')
  assert.equal(icon.toString('ascii', 1, 4), 'PNG')
  assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [512, 512])
  assert.ok(extension.files.includes(extension.icon))
  assert.deepEqual(read('vscode/' + extension.icon), icon)
  for (const skill of ['gusta', 'gusta-yammy']) {
    const directory = 'skills/' + skill + '/'
    const metadata = read(directory + 'agents/openai.yaml').toString()
    for (const key of ['icon_small', 'icon_large']) {
      const [, file] = metadata.match(new RegExp(key + ': "([^"]+)"'))
      assert.deepEqual(read(directory + file), icon)
    }
  }
})
