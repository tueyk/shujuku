import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PROTAGONIST_KIND,
  currentProtagonistFromHost,
  normalizeProtagonistInfo,
  validateProtagonistInfo,
} from '../lib/protagonist.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function protagonist(overrides = {}) {
  return {
    char_name: '沈砚',
    gender_age: '男，27岁',
    appearance: '瘦高，左手有旧伤',
    occupation: '调查员',
    past_experience: '曾在旧档案室任职',
    personality: '谨慎，寡言',
    ...overrides,
  }
}

test('主角信息表校验：人物名称必填，其余可空，过往经历不超过 300 字', () => {
  const normalized = normalizeProtagonistInfo(protagonist())
  assert.deepEqual(normalized, {
    version: 1,
    kind: PROTAGONIST_KIND,
    char_name: '沈砚',
    gender_age: '男，27岁',
    appearance: '瘦高，左手有旧伤',
    occupation: '调查员',
    past_experience: '曾在旧档案室任职',
    personality: '谨慎，寡言',
  })
  const minimal = normalizeProtagonistInfo({ char_name: ' 沈砚 ' })
  assert.equal(minimal.char_name, '沈砚')
  assert.equal(minimal.gender_age, '')
  assert.equal(minimal.past_experience, '')
  assert.deepEqual(validateProtagonistInfo(normalized), normalized)
  assert.throws(() => normalizeProtagonistInfo(null), /必须是对象/)
  assert.throws(() => normalizeProtagonistInfo({ char_name: '   ' }), /人物名称不能为空/)
  assert.throws(() => normalizeProtagonistInfo(protagonist({ appearance: 3 })), /外貌特征必须是文本/)
  assert.throws(() => normalizeProtagonistInfo(protagonist({ past_experience: '甲'.repeat(301) })), /过往经历不能超过 300 字/)
  assert.throws(() => validateProtagonistInfo({ ...normalized, version: 2 }), /主角信息记录格式无效/)
})

test('当前主角信息取当前剧情线最高轮次的记录，没有记录时为 null', () => {
  assert.equal(currentProtagonistFromHost([]), null)
  assert.equal(currentProtagonistFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeProtagonistInfo(protagonist())
  const second = normalizeProtagonistInfo(protagonist({ occupation: '档案馆顾问', past_experience: '在旧档案室任职后离开' }))
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, protagonist: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, protagonist: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentProtagonistFromHost(records)
  assert.equal(current.turn, 4)
  assert.equal(current.occupation, '档案馆顾问')
  assert.equal(current.char_name, '沈砚')
  assert.equal(current.past_experience, '在旧档案室任职后离开')
})
