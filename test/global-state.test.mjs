import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ENVELOPE_KIND,
  ENVELOPE_VERSION,
  chronicleRecordsFromHost,
  findHostRecord,
  packTurnData,
  unpackTurnData,
} from '../lib/storage.mjs'
import {
  GLOBAL_STATE_KIND,
  currentGlobalStateFromHost,
  normalizeGlobalState,
  validateGlobalState,
} from '../lib/global-state.mjs'
import { createClearedRecord } from '../lib/chronicle.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }

function globalState(overrides = {}) {
  return {
    current_location: '旧城区·茶馆',
    cur_time: '0407-10-20 09:00',
    prev_scene_time: null,
    elapsed_time: '0分',
    ...overrides,
  }
}

test('按轮数据信封：只有纪要时保持旧格式，多表时封装并保留未知表', () => {
  assert.equal(packTurnData({ chronicle: legacy }), legacy)
  assert.deepEqual(unpackTurnData(legacy), { chronicle: legacy })
  const state = normalizeGlobalState(globalState())
  const envelope = packTurnData({ chronicle: legacy, globalState: state, futureTable: { x: 1 } })
  assert.equal(envelope.version, ENVELOPE_VERSION)
  assert.equal(envelope.kind, ENVELOPE_KIND)
  assert.deepEqual(unpackTurnData(envelope), { chronicle: legacy, globalState: state, futureTable: { x: 1 } })
  assert.throws(() => packTurnData({}), /没有可保存/)
  assert.throws(() => unpackTurnData({ version: 99 }), /按轮数据格式无效/)
  assert.throws(() => unpackTurnData({ version: ENVELOPE_VERSION, kind: ENVELOPE_KIND, tables: null }), /信封格式无效/)
})

test('纪要重建忽略只含全局数据的记录；按轮原键仍可找到宿主记录', () => {
  const state = normalizeGlobalState(globalState())
  const hostRecords = [
    { turn: 2, textVersion: 'v1', data: legacy },
    { turn: 3, textVersion: 'v1', data: packTurnData({ globalState: state }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, globalState: state }) },
  ]
  const chronicleRecords = chronicleRecordsFromHost(hostRecords)
  assert.deepEqual(chronicleRecords.map(item => item.turn), [2, 4])
  assert.equal(chronicleRecords[0].data, legacy)
  assert.equal(findHostRecord(hostRecords, 3, 'v1').data.kind, ENVELOPE_KIND)
  assert.equal(findHostRecord(hostRecords, 3, 'v2'), null)
})

test('全局数据校验：地点、时间格式、上轮时间可空、经过时间单位紧连无空格', () => {
  const normalized = normalizeGlobalState(globalState())
  assert.deepEqual(normalized, {
    version: 1,
    kind: GLOBAL_STATE_KIND,
    current_location: '旧城区·茶馆',
    cur_time: '0407-10-20 09:00',
    prev_scene_time: null,
    elapsed_time: '0分',
  })
  assert.equal(normalizeGlobalState(globalState({ prev_scene_time: '0407-10-19 20:00' })).prev_scene_time, '0407-10-19 20:00')
  assert.equal(normalizeGlobalState(globalState({ prev_scene_time: '' })).prev_scene_time, null)
  assert.equal(normalizeGlobalState(globalState({ elapsed_time: '3小时20分' })).elapsed_time, '3小时20分')
  assert.equal(normalizeGlobalState(globalState({ elapsed_time: '2天' })).elapsed_time, '2天')
  assert.deepEqual(validateGlobalState(normalized), normalized)
  assert.throws(() => normalizeGlobalState(null), /必须是对象/)
  assert.throws(() => normalizeGlobalState(globalState({ current_location: '   ' })), /当前地点不能为空/)
  assert.throws(() => normalizeGlobalState(globalState({ cur_time: '0407-10-20' })), /当前时间格式/)
  assert.throws(() => normalizeGlobalState(globalState({ prev_scene_time: '昨天' })), /上轮场景时间格式/)
  assert.throws(() => normalizeGlobalState(globalState({ elapsed_time: '3 小时' })), /经过的时间格式/)
  assert.throws(() => normalizeGlobalState(globalState({ elapsed_time: '一会儿' })), /经过的时间格式/)
  assert.throws(() => validateGlobalState({ ...normalized, version: 2 }), /全局数据记录格式无效/)
})

test('当前全局数据取当前剧情线最高轮次的记录；没有记录时为 null', () => {
  assert.equal(currentGlobalStateFromHost([]), null)
  assert.equal(currentGlobalStateFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeGlobalState(globalState())
  const second = normalizeGlobalState(globalState({ current_location: '城东·诊所', cur_time: '0407-10-20 10:30', prev_scene_time: '0407-10-20 09:00', elapsed_time: '1小时30分' }))
  const hostRecords = [
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, globalState: second }) },
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, globalState: first }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...createClearedRecord(), throughTurn: 5 } }) },
  ]
  const current = currentGlobalStateFromHost(hostRecords)
  assert.deepEqual(current, {
    turn: 4,
    textVersion: 'v1',
    current_location: '城东·诊所',
    cur_time: '0407-10-20 10:30',
    prev_scene_time: '0407-10-20 09:00',
    elapsed_time: '1小时30分',
  })
})
