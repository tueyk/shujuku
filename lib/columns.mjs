// 模板列的通用辅助：系统表与自定义表一样按列定义决定可编辑字段。
export const MAX_EXTRA_CELL_CHARS = 1000

const RESERVED_META = new Set(['version', 'kind', '__rowId', 'schema', 'turn', 'textVersion'])

// columns 为模板的列定义数组（{key,name} 或字符串）；为空时返回 null，表示沿用该表全部默认列。
export function visibleColumnKeys(columns) {
  if (!Array.isArray(columns) || columns.length === 0) return null
  const keys = columns.map(column => (typeof column === 'string' ? column : column?.key)).filter(Boolean)
  return keys.length ? new Set(keys) : null
}

export function isColumnVisible(keys, key) {
  return !keys || keys.has(key)
}

export function columnName(columns, key, fallback) {
  if (Array.isArray(columns)) {
    const found = columns.find(column => column && typeof column === 'object' && column.key === key)
    if (found && found.name) return found.name
  }
  return fallback
}

export function extraColumnKeys(columns, canonicalKeys) {
  if (!Array.isArray(columns) || columns.length === 0) return []
  return columns
    .map(column => (typeof column === 'string' ? column : column?.key))
    .filter(key => key && !canonicalKeys.has(key) && !RESERVED_META.has(key))
}

function extraCellText(value, key, limit) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (Array.from(trimmed).length > limit) throw new Error(`字段「${key}」不能超过 ${limit} 字。`)
    return trimmed
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  throw new Error(`字段「${key}」必须是文本。`)
}

// 保留模板里新增的普通列（非系统表原有字段）；键不在模板列中时不写入。
export function collectExtraColumns(raw, canonicalKeys, columns, { limit = MAX_EXTRA_CELL_CHARS } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const keys = visibleColumnKeys(columns)
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (canonicalKeys.has(key) || RESERVED_META.has(key)) continue
    if (keys && !keys.has(key)) continue
    out[key] = extraCellText(value, key, limit)
  }
  return out
}

// 按模板列投影一条记录（只含可见列 + 内部保留的指定字段）；用于只读展示与提示词。
export function projectColumns(raw, columns, { keep = [] } = {}) {
  if (!raw || typeof raw !== 'object') return raw
  const out = {}
  const keepSet = new Set(keep)
  const seen = new Set()
  for (const column of Array.isArray(columns) ? columns : []) {
    const key = typeof column === 'string' ? column : column?.key
    if (!key || seen.has(key)) continue
    seen.add(key)
    if (raw[key] !== undefined) out[key] = raw[key]
  }
  for (const key of keepSet) {
    if (raw[key] !== undefined) out[key] = raw[key]
  }
  return out
}
