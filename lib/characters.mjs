// 重要角色表：多行快照，沿用上游默认表的字段口径。
// 记录对剧情产生影响的关键角色及其动态状态；按轮保存完整角色列表到按轮信封 tables.importantCharacters。
import { unpackTurnData } from './storage.mjs'
import { normalizeAgeAnchor } from './timekeeping.mjs'
import { collectExtraColumns, columnName, isColumnVisible, visibleColumnKeys } from './columns.mjs'

export const CHARACTERS_VERSION = 1
export const CHARACTERS_KIND = 'important-characters-snapshot'
export const MAX_CHARACTER_ROWS = 100
export const CHARACTER_ABSENT_VALUES = ['是', '否']
export const MAX_CHARACTER_SECTION_ROWS = 20
export const MAX_CHARACTER_SECTION_CHARS = 2000
const LIMITS = { gender_age: 80, brief_intro: 15, appearance: 500, key_items: 300, past_experience: 300 }
const LABELS = {
  gender_age: '性别/年龄', brief_intro: '一句话介绍', appearance: '外貌特征',
  key_items: '持有的重要物品', past_experience: '过往经历',
}
const CANONICAL_KEYS = new Set(['name', 'is_absent', 'gender_age', 'gender', 'age_anchor', 'brief_intro', 'appearance', 'key_items', 'past_experience'])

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

export function normalizeImportantCharacters(input, options = {}) {
  const rawRows = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.rows) ? input.rows : null
  if (!rawRows) throw new Error('重要角色必须是一个数组。')
  if (rawRows.length > MAX_CHARACTER_ROWS) throw new Error(`重要角色不能超过 ${MAX_CHARACTER_ROWS} 项。`)
  const seen = new Set()
  const keys = visibleColumnKeys(options.columns)
  const visible = key => isColumnVisible(keys, key)
  const label = (key, fallback) => columnName(options.columns, key, fallback)
  const rows = rawRows.map((raw, index) => {
    if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 项角色必须是对象。`)
    const nameLabel = label('name', '角色姓名')
    const rawName = textField(raw.name, `第 ${index + 1} 项${nameLabel}`, 80, false)
    const name = visible('name') ? rawName : (rawName || `角色${index + 1}`)
    if (visible('name')) {
      if (!options.stored && !name) throw new Error(`第 ${index + 1} 项角色姓名不能为空。`)
      if (seen.has(name)) throw new Error(`角色姓名不能重复：${name}。`)
    }
    if (name) seen.add(name)
    const absentLabel = label('is_absent', '是否离场')
    const rawAbsent = raw.is_absent === undefined || raw.is_absent === null || raw.is_absent === '' ? '否' : raw.is_absent
    if (visible('is_absent') && (typeof rawAbsent !== 'string' || !CHARACTER_ABSENT_VALUES.includes(rawAbsent.trim())) && !options.stored) {
      throw new Error(`${nameLabel}“${name}”的${absentLabel}只能是“是”或“否”。`)
    }
    const is_absent = typeof rawAbsent === 'string' && CHARACTER_ABSENT_VALUES.includes(rawAbsent.trim()) ? rawAbsent.trim() : '否'
    const row = { name, is_absent }
    for (const key of ['gender_age', 'brief_intro', 'appearance', 'key_items', 'past_experience']) {
      row[key] = textField(raw[key], `${nameLabel}“${name}”的${label(key, LABELS[key])}`, LIMITS[key], false)
    }
    if (raw.gender !== undefined && raw.gender !== null) {
      if (typeof raw.gender !== 'string') throw new Error(`${nameLabel}“${name}”的${label('gender', '性别标签')}必须是文本。`)
      const gender = raw.gender.trim()
      if (Array.from(gender).length > 40) throw new Error(`${nameLabel}“${name}”的${label('gender', '性别标签')}不能超过 40 字。`)
      if (gender) row.gender = gender
    }
    const ageAnchor = normalizeAgeAnchor(raw.age_anchor)
    if (ageAnchor) row.age_anchor = ageAnchor
    Object.assign(row, collectExtraColumns(raw, CANONICAL_KEYS, options.columns))
    return row
  })
  return { version: CHARACTERS_VERSION, kind: CHARACTERS_KIND, rows }
}

export function validateImportantCharacters(data) {
  if (!isPlainObject(data) || data.version !== CHARACTERS_VERSION || data.kind !== CHARACTERS_KIND || !Array.isArray(data.rows)) {
    throw new Error('重要角色记录格式无效。')
  }
  return normalizeImportantCharacters(data.rows)
}

export function currentImportantCharactersFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.importantCharacters === undefined) continue
    const normalized = validateImportantCharacters(tables.importantCharacters)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), rows: normalized.rows }
    }
  }
  if (!latest) return null
  return { turn: latest.turn, textVersion: latest.textVersion, rows: latest.rows.map(row => ({ ...row })) }
}

// 注入下一轮正文请求的重要角色段落：最多 20 名、2000 字，超限时省略较早角色并标注未列条数。
export function renderImportantCharactersSection(rows, { maxRows = MAX_CHARACTER_SECTION_ROWS, maxChars = MAX_CHARACTER_SECTION_CHARS } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return ''
  const header = '【龙血玄黄·重要角色表】\n以下为当前剧情线已登场的重要角色（供信息参考）：\n'
  const renderRow = row => `- ${row.name}${row.is_absent === '是' ? '（离场）' : ''}｜${row.brief_intro || '（无简介）'}${row.gender_age ? `｜${row.gender_age}` : ''}${row.appearance ? `｜外貌：${row.appearance}` : ''}${row.key_items ? `｜持有：${row.key_items}` : ''}${row.past_experience ? `｜经历：${row.past_experience}` : ''}\n`
  const footerFor = omitted => omitted > 0 ? `（另有 ${omitted} 名重要角色未列出）\n` : ''
  const selected = []
  let bodyLength = 0
  const rowLimit = Math.max(1, maxRows)
  for (let i = 0; i < rows.length && selected.length < rowLimit; i += 1) {
    const line = renderRow(rows[i])
    const omitted = rows.length - (selected.length + 1)
    if (header.length + bodyLength + line.length + footerFor(omitted).length > maxChars) break
    selected.push(rows[i])
    bodyLength += line.length
  }
  if (selected.length === 0) return ''
  return (header + selected.map(renderRow).join('') + footerFor(rows.length - selected.length)).trimEnd()
}
