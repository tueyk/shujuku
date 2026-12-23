import test from 'node:test'
import assert from 'node:assert/strict'
import { SKILLS_KIND, currentProtagonistSkillsFromHost, normalizeProtagonistSkills, validateProtagonistSkills } from '../lib/skills.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function skills() {
  return [
    { skill_name: '野外急救', skill_type: '主动', skill_level: '熟练', effect_desc: '使用基础医疗用品处理外伤' },
    { skill_name: '过目不忘', skill_type: '被动', skill_level: '', effect_desc: '' },
  ]
}

test('主角技能校验：名称必填且唯一、类型只能主动或被动、可选字段留空、不超过 100 项', () => {
  const normalized = normalizeProtagonistSkills(skills())
  assert.equal(normalized.version, 1)
  assert.equal(normalized.kind, SKILLS_KIND)
  assert.equal(normalized.rows.length, 2)
  assert.deepEqual(normalized.rows[0], skills()[0])
  assert.deepEqual(normalized.rows[1], { skill_name: '过目不忘', skill_type: '被动', skill_level: '', effect_desc: '' })
  assert.deepEqual(validateProtagonistSkills(normalized), normalized)
  assert.deepEqual(normalizeProtagonistSkills([]).rows, [])
  assert.throws(() => normalizeProtagonistSkills(null), /必须是一个数组/)
  assert.throws(() => normalizeProtagonistSkills([null]), /第 1 项技能必须是对象/)
  assert.throws(() => normalizeProtagonistSkills([{ skill_name: '  ', skill_type: '主动' }]), /第 1 项技能名称不能为空/)
  assert.throws(() => normalizeProtagonistSkills([{ skill_name: '急救', skill_type: '装备' }]), /只能是“主动”或“被动”/)
  assert.throws(() => normalizeProtagonistSkills([{ skill_name: '急救', skill_type: '主动' }, { skill_name: '急救', skill_type: '被动' }]), /技能名称不能重复/)
  assert.throws(() => normalizeProtagonistSkills([{ skill_name: '急救', skill_type: '主动', effect_desc: '甲'.repeat(501) }]), /效果描述不能超过 500 字/)
  assert.throws(() => normalizeProtagonistSkills(Array.from({ length: 101 }, (_, i) => ({ skill_name: `技能${i}`, skill_type: '被动' }))), /不能超过 100 项/)
  assert.throws(() => validateProtagonistSkills({ ...normalized, kind: 'other' }), /主角技能记录格式无效/)
})

test('当前主角技能取当前剧情线最高轮次快照，没有时为 null', () => {
  assert.equal(currentProtagonistSkillsFromHost([]), null)
  assert.equal(currentProtagonistSkillsFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeProtagonistSkills(skills())
  const second = normalizeProtagonistSkills([{ skill_name: '野外急救', skill_type: '主动', skill_level: '精通', effect_desc: '可在低光环境下快速止血' }])
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, protagonistSkills: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, protagonistSkills: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentProtagonistSkillsFromHost(records)
  assert.equal(current.turn, 4)
  assert.deepEqual(current.rows, [{ skill_name: '野外急救', skill_type: '主动', skill_level: '精通', effect_desc: '可在低光环境下快速止血' }])
})
