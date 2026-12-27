// 主角技能表：多行快照，沿用上游默认表的口径。
// 每轮保存当前完整技能列表到按轮信封 tables.protagonistSkills；没有提交的轮次由上一条可见快照沿用。
import { unpackTurnData } from './storage.mjs'
import { collectExtraColumns, columnName, isColumnVisible, visibleColumnKeys } from './columns.mjs'

export const SKILLS_VERSION = 1
export const SKILLS_KIND = 'protagonist-skills'
export const MAX_SKILL_ROWS = 100
const SKILL_TYPES = ['主动', '被动']
const CANONICAL_KEYS = new Set(['skill_name', 'skill_type', 'skill_level', 'effect_desc'])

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

export function normalizeProtagonistSkills(input, options = {}) {
  const rawRows = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.rows) ? input.rows : null
  if (!rawRows) throw new Error('主角技能必须是一个数组。')
  if (rawRows.length > MAX_SKILL_ROWS) throw new Error(`主角技能不能超过 ${MAX_SKILL_ROWS} 项。`)
  const seen = new Set()
  const keys = visibleColumnKeys(options.columns)
  const visible = key => isColumnVisible(keys, key)
  const label = (key, fallback) => columnName(options.columns, key, fallback)
  const rows = rawRows.map((raw, index) => {
    if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 项技能必须是对象。`)
    const nameLabel = label('skill_name', '技能名称')
    const rawName = textField(raw.skill_name, `第 ${index + 1} 项${nameLabel}`, 80, false)
    const skill_name = visible('skill_name') ? rawName : (rawName || `技能${index + 1}`)
    if (visible('skill_name')) {
      if (!options.stored && !skill_name) throw new Error(`第 ${index + 1} 项${nameLabel}不能为空。`)
      if (seen.has(skill_name)) throw new Error(`${nameLabel}不能重复：${skill_name}。`)
    }
    if (skill_name) seen.add(skill_name)
    const typeLabel = label('skill_type', '技能类型')
    let skill_type
    if (visible('skill_type')) {
      skill_type = textField(raw.skill_type, `${nameLabel}“${skill_name}”的${typeLabel}`, 20, !options.stored)
      if (!options.stored && !SKILL_TYPES.includes(skill_type)) throw new Error(`${nameLabel}“${skill_name}”的${typeLabel}只能是“主动”或“被动”。`)
    } else {
      const rawType = typeof raw.skill_type === 'string' ? raw.skill_type.trim() : ''
      skill_type = SKILL_TYPES.includes(rawType) ? rawType : '被动'
    }
    const row = {
      skill_name,
      skill_type,
      skill_level: textField(raw.skill_level, `${nameLabel}“${skill_name}”的${label('skill_level', '等级/阶段')}`, 80, false),
      effect_desc: textField(raw.effect_desc, `${nameLabel}“${skill_name}”的${label('effect_desc', '效果描述')}`, 500, false),
    }
    Object.assign(row, collectExtraColumns(raw, CANONICAL_KEYS, options.columns))
    return row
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
