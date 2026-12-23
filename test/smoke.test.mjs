import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import * as plugin from '../index.mjs'

test('package.json、宿主入口与浏览器入口一致', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.exports['.'], './index.mjs')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.deepEqual(pkg.dsh?.client?.inject, ['dsh-tavern-plugin'])
  assert.equal(plugin.name, pkg.name)
  assert.deepEqual(plugin.inject, ['tavern'])
  assert.equal(typeof plugin.apply, 'function')
})

test('apply 在宿主接口缺失或版本不足时安全返回', () => {
  assert.doesNotThrow(() => plugin.apply({}))
  assert.doesNotThrow(() => plugin.apply({ tavern: { apiVersion: 0 } }))
  assert.doesNotThrow(() => plugin.apply({ tavern: { apiVersion: 2 } }))
})
