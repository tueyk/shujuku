// 选项表：主角下一轮可采取的四个行动选项，沿用上游默认表的单行口径。
import { unpackTurnData } from './storage.mjs'

export const OPTIONS_VERSION = 1
export const OPTIONS_KIND = 'options-info'
export const OPTIONS_FIELDS = ['option_1', 'option_2', 'option_3', 'option_4']
const OPTIONS_LABELS = ['选项一', '选项二', '选项三', '选项四']
const OPTION_LIMIT = 120

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeOptionsInfo(input) {
  if (!isPlainObject(input)) throw new Error('选项数据必须是对象。')
  const out = { version: OPTIONS_VERSION, kind: OPTIONS_KIND }
  for (let i = 0; i < OPTIONS_FIELDS.length; i += 1) {
    const key = OPTIONS_FIELDS[i]
    const value = input[key]
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${OPTIONS_LABELS[i]}不能为空。`)
    const trimmed = value.trim()
    if (Array.from(trimmed).length > OPTION_LIMIT) throw new Error(`${OPTIONS_LABELS[i]}不能超过 ${OPTION_LIMIT} 字。`)
    out[key] = trimmed
  }
  return out
}

export function validateOptionsInfo(data) {
  if (!isPlainObject(data) || data.version !== OPTIONS_VERSION || data.kind !== OPTIONS_KIND) {
    throw new Error('选项记录格式无效。')
  }
  return normalizeOptionsInfo(data)
}

export function currentOptionsFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.options === undefined) continue
    const normalized = validateOptionsInfo(tables.options)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), ...normalized }
    }
  }
  if (!latest) return null
  return {
    turn: latest.turn,
    textVersion: latest.textVersion,
    option_1: latest.option_1,
    option_2: latest.option_2,
    option_3: latest.option_3,
    option_4: latest.option_4,
  }
}
