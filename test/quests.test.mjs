import test from 'node:test'
import assert from 'node:assert/strict'
import { QUESTS_KIND, currentQuestsFromHost, normalizeQuests, validateQuests } from '../lib/quests.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function quests() {
  return [
    {
      quest_name: '核查仓库失窃案', quest_type: '主线任务', issuer: '老周',
      detail_desc: '查明城东仓库物资去向', current_progress: '刚接手', time_limit: '3天', reward: '', penalty: '',
    },
    { quest_name: '打听旧账册缺页', quest_type: '支线任务' },
  ]
}

test('任务与事件校验：名称必填唯一、类型枚举、可选字段可空、不超过 100 项', () => {
  const normalized = normalizeQuests(quests())
  assert.equal(normalized.version, 1)
  assert.equal(normalized.kind, QUESTS_KIND)
  assert.equal(normalized.rows.length, 2)
  assert.deepEqual(normalized.rows[0], quests()[0])
  assert.deepEqual(normalized.rows[1], {
    quest_name: '打听旧账册缺页', quest_type: '支线任务', issuer: '', detail_desc: '',
    current_progress: '', time_limit: '', reward: '', penalty: '',
  })
  assert.deepEqual(normalizeQuests([]).rows, [])
  assert.deepEqual(validateQuests(normalized), normalized)
  assert.throws(() => normalizeQuests(null), /必须是一个数组/)
  assert.throws(() => normalizeQuests([null]), /第 1 项任务必须是对象/)
  assert.throws(() => normalizeQuests([{ quest_name: '  ', quest_type: '主线任务' }]), /第 1 项任务名称不能为空/)
  assert.throws(() => normalizeQuests([{ quest_name: '任务', quest_type: '日常任务' }]), /只能是“主线任务”或“支线任务”/)
  assert.throws(() => normalizeQuests([{ quest_name: '任务', quest_type: '主线' }]), /只能是“主线任务”或“支线任务”/)
  assert.throws(() => normalizeQuests([quests()[0], { quest_name: '核查仓库失窃案', quest_type: '支线任务' }]), /任务名称不能重复/)
  assert.throws(() => normalizeQuests([{ quest_name: '任务', quest_type: '主线任务', issuer: '甲'.repeat(81) }]), /发布者不能超过 80 字/)
  assert.throws(() => normalizeQuests([{ quest_name: '任务', quest_type: '主线任务', detail_desc: '甲'.repeat(1001) }]), /详细描述不能超过 1000 字/)
  assert.throws(() => normalizeQuests(Array.from({ length: 101 }, (_, i) => ({ quest_name: `任务${i}`, quest_type: '支线任务' }))), /不能超过 100 项/)
  assert.throws(() => validateQuests({ ...normalized, kind: 'other' }), /任务与事件记录格式无效/)
})

test('当前任务取当前剧情线最高轮次快照，没有时为 null', () => {
  assert.equal(currentQuestsFromHost([]), null)
  assert.equal(currentQuestsFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeQuests(quests())
  const second = normalizeQuests([{ ...quests()[0], current_progress: '已取得值班记录', time_limit: '剩余2天' }])
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, quests: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, quests: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentQuestsFromHost(records)
  assert.equal(current.turn, 4)
  assert.equal(current.rows.length, 1)
  assert.equal(current.rows[0].current_progress, '已取得值班记录')
  assert.equal(current.rows[0].time_limit, '剩余2天')
})
