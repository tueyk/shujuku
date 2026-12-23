// 主角信息表：沿用上游默认表的单行口径。
// 与纪要、全局数据共用按轮信封的 tables.protagonist；当前值取当前剧情线最高轮次可见记录。
import { unpackTurnData } from './storage.mjs'
import { normalizeAgeAnchor } from './timekeeping.mjs'

export const PROTAGONIST_VERSION = 1
export const PROTAGONIST_KIND = 'protagonist-info'
export const PROTAGONIST_FIELDS = ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality']
const LIMITS = {
  char_name: 80,
  gender_age: 80,
  appearance: 500,
  occupation: 80,
  past_experience: 300,
  personality: 500,
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeTextField(value, label, limit) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (Array.from(trimmed).length > limit) throw new Error(`${label}不能超过 ${limit} 字。`)
  return trimmed
}

export function normalizeProtagonistInfo(input) {
  if (!isPlainObject(input)) throw new Error('主角信息必须是对象。')
  const char_name = normalizeTextField(input.char_name, '人物名称', LIMITS.char_name)
  if (!char_name) throw new Error('人物名称不能为空。')
  const result = {
    version: PROTAGONIST_VERSION,
    kind: PROTAGONIST_KIND,
    char_name,
    gender_age: normalizeTextField(input.gender_age, '性别/年龄', LIMITS.gender_age),
    appearance: normalizeTextField(input.appearance, '外貌特征', LIMITS.appearance),
    occupation: normalizeTextField(input.occupation, '职业/身份', LIMITS.occupation),
    past_experience: normalizeTextField(input.past_experience, '过往经历', LIMITS.past_experience),
    personality: normalizeTextField(input.personality, '性格特点', LIMITS.personality),
  }
  if (input.gender !== undefined && input.gender !== null) {
    const gender = normalizeTextField(input.gender, '性别标签', 40)
    if (gender) result.gender = gender
  }
  const ageAnchor = normalizeAgeAnchor(input.age_anchor)
  if (ageAnchor) result.age_anchor = ageAnchor
  return result
}

export function validateProtagonistInfo(data) {
  if (!isPlainObject(data) || data.version !== PROTAGONIST_VERSION || data.kind !== PROTAGONIST_KIND) {
    throw new Error('主角信息记录格式无效。')
  }
  return normalizeProtagonistInfo(data)
}

export function currentProtagonistFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.protagonist === undefined) continue
    const normalized = validateProtagonistInfo(tables.protagonist)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), ...normalized }
    }
  }
  if (!latest) return null
  return {
    turn: latest.turn,
    textVersion: latest.textVersion,
    ...normalizedToSnapshot(latest),
  }
}

function normalizedToSnapshot(normalized) {
  const snapshot = {
    char_name: normalized.char_name,
    gender_age: normalized.gender_age,
    appearance: normalized.appearance,
    occupation: normalized.occupation,
    past_experience: normalized.past_experience,
    personality: normalized.personality,
  }
  if (normalized.gender !== undefined) snapshot.gender = normalized.gender
  if (normalized.age_anchor !== undefined) snapshot.age_anchor = normalized.age_anchor
  return snapshot
}
