import test from 'node:test'
import assert from 'node:assert/strict'
import { INVENTORY_KIND, currentInventoryFromHost, normalizeInventory, validateInventory } from '../lib/inventory.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function items() {
  return [
    { item_name: '急救绷带', quantity: 3, description: '处理外伤的基础用品', category: '消耗品' },
    { item_name: '铜钥匙', quantity: 1, description: '旧档案室侧门钥匙', category: '关键物品' },
  ]
}

test('背包物品校验：名称必填唯一、数量为正整数、可选描述类别、最多 200 项', () => {
  const normalized = normalizeInventory(items())
  assert.equal(normalized.version, 1)
  assert.equal(normalized.kind, INVENTORY_KIND)
  assert.deepEqual(normalized.rows, items())
  assert.deepEqual(normalizeInventory([{ item_name: '干粮', quantity: '2' }]).rows, [
    { item_name: '干粮', quantity: 2, description: '', category: '' },
  ])
  assert.deepEqual(normalizeInventory([]).rows, [])
  assert.deepEqual(validateInventory(normalized), normalized)
  assert.throws(() => normalizeInventory(null), /必须是一个数组/)
  assert.throws(() => normalizeInventory([null]), /第 1 项物品必须是对象/)
  assert.throws(() => normalizeInventory([{ item_name: '  ', quantity: 1 }]), /第 1 项物品名称不能为空/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: 0 }]), /数量必须是正整数/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: -1 }]), /数量必须是正整数/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: 1.5 }]), /数量必须是正整数/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: '两把' }]), /数量必须是正整数/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: 1 }, { item_name: '钥匙', quantity: 2 }]), /物品名称不能重复/)
  assert.throws(() => normalizeInventory([{ item_name: '钥匙', quantity: 1, category: '甲'.repeat(41) }]), /类别不能超过 40 字/)
  assert.throws(() => normalizeInventory(Array.from({ length: 201 }, (_, i) => ({ item_name: `物品${i}`, quantity: 1 }))), /不能超过 200 项/)
  assert.throws(() => validateInventory({ ...normalized, kind: 'other' }), /背包物品记录格式无效/)
})

test('当前背包取当前剧情线最高轮次快照，没有时为 null', () => {
  assert.equal(currentInventoryFromHost([]), null)
  assert.equal(currentInventoryFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeInventory(items())
  const second = normalizeInventory([{ item_name: '铜钥匙', quantity: 1, description: '侧门钥匙', category: '关键物品' }])
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, inventory: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, inventory: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentInventoryFromHost(records)
  assert.equal(current.turn, 4)
  assert.deepEqual(current.rows, second.rows)
})
