import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import * as plugin from '../index.mjs'

test('package.json 与宿主入口一致', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.exports['.'], './index.mjs')
  assert.equal(plugin.name, pkg.name)
  assert.deepEqual(plugin.inject, ['tavern'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply 在宿主接口缺失或版本不足时安全返回', () => {
  assert.doesNotThrow(() => plugin.apply({}))
  assert.doesNotThrow(() => plugin.apply({ tavern: { apiVersion: 0 } }))
  assert.doesNotThrow(() => plugin.apply({ tavern: { apiVersion: 2 } }))
})
