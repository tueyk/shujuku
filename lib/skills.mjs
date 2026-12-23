// 主角技能表：多行快照，沿用上游默认表的口径。
// 每轮保存当前完整技能列表到按轮信封 tables.protagonistSkills；没有提交的轮次由上一条可见快照沿用。
import { unpackTurnData } from './storage.mjs'

export const SKILLS_VERSION = 1
export const SKILLS_KIND = 'protagonist-skills'
export const MAX_SKILL_ROWS = 100
const SKILL_TYPES = ['主动', '被动']

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textField(value, label, limit, required) {
  if (value === undefined || value === null) {
    if (required) throw new Error(`${label}不能为空。`)
    return ''
  }
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (required && !trimmed) throw new Error(`${label}不能为空。`)
  if (Array.from(trimmed).length > limit) throw new Error(`${label}不能超过 ${limit} 字。`)
  return trimmed
}

export function normalizeProtagonistSkills(input) {
  const rawRows = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.rows) ? input.rows : null
  if (!rawRows) throw new Error('主角技能必须是一个数组。')
  if (rawRows.length > MAX_SKILL_ROWS) throw new Error(`主角技能不能超过 ${MAX_SKILL_ROWS} 项。`)
  const seen = new Set()
  const rows = rawRows.map((raw, index) => {
    if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 项技能必须是对象。`)
    const skill_name = textField(raw.skill_name, `第 ${index + 1} 项技能名称`, 80, true)
    if (seen.has(skill_name)) throw new Error(`技能名称不能重复：${skill_name}。`)
    seen.add(skill_name)
    const skill_type = textField(raw.skill_type, `技能“${skill_name}”的类型`, 20, true)
    if (!SKILL_TYPES.includes(skill_type)) throw new Error(`技能“${skill_name}”的类型只能是“主动”或“被动”。`)
    return {
      skill_name,
      skill_type,
      skill_level: textField(raw.skill_level, `技能“${skill_name}”的等级/阶段`, 80, false),
      effect_desc: textField(raw.effect_desc, `技能“${skill_name}”的效果描述`, 500, false),
    }
  })
  return { version: SKILLS_VERSION, kind: SKILLS_KIND, rows }
}

export function validateProtagonistSkills(data) {
  if (!isPlainObject(data) || data.version !== SKILLS_VERSION || data.kind !== SKILLS_KIND || !Array.isArray(data.rows)) {
    throw new Error('主角技能记录格式无效。')
  }
  return normalizeProtagonistSkills(data.rows)
}

export function currentProtagonistSkillsFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.protagonistSkills === undefined) continue
    const normalized = validateProtagonistSkills(tables.protagonistSkills)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), rows: normalized.rows }
    }
  }
  if (!latest) return null
  return { turn: latest.turn, textVersion: latest.textVersion, rows: latest.rows.map(row => ({ ...row })) }
}
