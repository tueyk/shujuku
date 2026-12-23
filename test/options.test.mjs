import test from 'node:test'
import assert from 'node:assert/strict'
import { OPTIONS_KIND, currentOptionsFromHost, normalizeOptionsInfo, validateOptionsInfo } from '../lib/options.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function options(overrides = {}) {
  return {
    option_1: '主角向掌柜打听失踪货物线索',
    option_2: '主角留在原地暗中观察来客',
    option_3: '主角递出清水安抚受惊的同行者',
    option_4: '主角借机凑近低声试探对方真实意图',
    ...overrides,
  }
}

test('选项表校验：四项必填、修剪空白、单项不超过 120 字', () => {
  const normalized = normalizeOptionsInfo(options())
  assert.equal(normalized.version, 1)
  assert.equal(normalized.kind, OPTIONS_KIND)
  assert.equal(normalized.option_1, '主角向掌柜打听失踪货物线索')
  assert.deepEqual(validateOptionsInfo(normalized), normalized)
  assert.throws(() => normalizeOptionsInfo(null), /必须是对象/)
  assert.throws(() => normalizeOptionsInfo(options({ option_1: '  ' })), /选项一不能为空/)
  assert.throws(() => normalizeOptionsInfo(options({ option_2: undefined })), /选项二不能为空/)
  assert.throws(() => normalizeOptionsInfo(options({ option_3: 3 })), /选项三不能为空/)
  assert.throws(() => normalizeOptionsInfo(options({ option_4: '甲'.repeat(121) })), /选项四不能超过 120 字/)
  assert.throws(() => validateOptionsInfo({ ...normalized, kind: 'other' }), /选项记录格式无效/)
})

test('当前选项取当前剧情线最高轮次的记录，没有时为 null', () => {
  assert.equal(currentOptionsFromHost([]), null)
  assert.equal(currentOptionsFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeOptionsInfo(options())
  const second = normalizeOptionsInfo(options({ option_1: '主角先检查账册缺页', option_4: '主角直问掌柜隐瞒之事' }))
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, options: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, options: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentOptionsFromHost(records)
  assert.equal(current.turn, 4)
  assert.equal(current.option_1, '主角先检查账册缺页')
  assert.equal(current.option_2, '主角留在原地暗中观察来客')
  assert.equal(current.option_4, '主角直问掌柜隐瞒之事')
})
