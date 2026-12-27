// 任务与事件表：多行快照，沿用上游默认表的字段口径。
// 记录当前进行中的主线、支线任务或明确待办事件；按轮保存完整列表到按轮信封 tables.quests。
import { unpackTurnData } from './storage.mjs'
import { collectExtraColumns, columnName, isColumnVisible, visibleColumnKeys } from './columns.mjs'

export const QUESTS_VERSION = 1
export const QUESTS_KIND = 'quests-events-snapshot'
export const MAX_QUEST_ROWS = 100
export const QUEST_TYPES = ['主线任务', '支线任务']
const LIMITS = { issuer: 80, detail_desc: 1000, current_progress: 500, time_limit: 80, reward: 200, penalty: 200 }
const LABELS = {
  issuer: '发布者', detail_desc: '详细描述', current_progress: '当前进度',
  time_limit: '任务时限', reward: '奖励', penalty: '惩罚',
}
const CANONICAL_KEYS = new Set(['quest_name', 'quest_type', 'issuer', 'detail_desc', 'current_progress', 'time_limit', 'reward', 'penalty'])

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

export function normalizeQuests(input, options = {}) {
  const rawRows = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.rows) ? input.rows : null
  if (!rawRows) throw new Error('任务与事件必须是一个数组。')
  if (rawRows.length > MAX_QUEST_ROWS) throw new Error(`任务与事件不能超过 ${MAX_QUEST_ROWS} 项。`)
  const seen = new Set()
  const keys = visibleColumnKeys(options.columns)
  const visible = key => isColumnVisible(keys, key)
  const label = (key, fallback) => columnName(options.columns, key, fallback)
  const rows = rawRows.map((raw, index) => {
    if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 项任务必须是对象。`)
    const nameLabel = label('quest_name', '任务名称')
    const rawName = textField(raw.quest_name, `第 ${index + 1} 项${nameLabel}`, 80, false)
    const quest_name = visible('quest_name') ? rawName : (rawName || `任务${index + 1}`)
    if (visible('quest_name')) {
      if (!options.stored && !quest_name) throw new Error(`第 ${index + 1} 项${nameLabel}不能为空。`)
      if (seen.has(quest_name)) throw new Error(`${nameLabel}不能重复：${quest_name}。`)
    }
    if (quest_name) seen.add(quest_name)
    const typeLabel = label('quest_type', '类型')
    let quest_type
    if (visible('quest_type')) {
      quest_type = textField(raw.quest_type, `${nameLabel}“${quest_name}”的${typeLabel}`, 20, !options.stored)
      if (!options.stored && !QUEST_TYPES.includes(quest_type)) throw new Error(`${nameLabel}“${quest_name}”的${typeLabel}只能是“主线任务”或“支线任务”。`)
    } else {
      const rawType = typeof raw.quest_type === 'string' ? raw.quest_type.trim() : ''
      quest_type = QUEST_TYPES.includes(rawType) ? rawType : '支线任务'
    }
    const row = { quest_name, quest_type }
    for (const key of ['issuer', 'detail_desc', 'current_progress', 'time_limit', 'reward', 'penalty']) {
      row[key] = textField(raw[key], `${nameLabel}“${quest_name}”的${label(key, LABELS[key])}`, LIMITS[key], false)
    }
    Object.assign(row, collectExtraColumns(raw, CANONICAL_KEYS, options.columns))
    return row
  })
  return { version: QUESTS_VERSION, kind: QUESTS_KIND, rows }
}

export function validateQuests(data) {
  if (!isPlainObject(data) || data.version !== QUESTS_VERSION || data.kind !== QUESTS_KIND || !Array.isArray(data.rows)) {
    throw new Error('任务与事件记录格式无效。')
  }
  return normalizeQuests(data.rows)
}

export function currentQuestsFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.quests === undefined) continue
    const normalized = validateQuests(tables.quests)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), rows: normalized.rows }
    }
  }
  if (!latest) return null
  return { turn: latest.turn, textVersion: latest.textVersion, rows: latest.rows.map(row => ({ ...row })) }
}
