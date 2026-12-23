// 背包物品表：多行快照，沿用上游默认表的单行字段口径。
// 每轮保存当前完整背包列表到按轮信封 tables.inventory；没有提交的轮次由上一条可见快照沿用。
import { unpackTurnData } from './storage.mjs'

export const INVENTORY_VERSION = 1
export const INVENTORY_KIND = 'inventory-snapshot'
export const MAX_INVENTORY_ROWS = 200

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

function normalizeQuantity(value, label) {
  let number = value
  if (typeof value === 'string') {
    if (!/^\d+$/.test(value.trim())) throw new Error(`${label}必须是正整数。`)
    number = Number(value.trim())
  }
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${label}必须是正整数。`)
  if (number > 1000000000) throw new Error(`${label}不能超过 1000000000。`)
  return number
}

export function normalizeInventory(input) {
  const rawRows = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.rows) ? input.rows : null
  if (!rawRows) throw new Error('背包物品必须是一个数组。')
  if (rawRows.length > MAX_INVENTORY_ROWS) throw new Error(`背包物品不能超过 ${MAX_INVENTORY_ROWS} 项。`)
  const seen = new Set()
  const rows = rawRows.map((raw, index) => {
    if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 项物品必须是对象。`)
    const item_name = textField(raw.item_name, `第 ${index + 1} 项物品名称`, 80, true)
    if (seen.has(item_name)) throw new Error(`物品名称不能重复：${item_name}。`)
    seen.add(item_name)
    return {
      item_name,
      quantity: normalizeQuantity(raw.quantity, `物品“${item_name}”的数量`),
      description: textField(raw.description, `物品“${item_name}”的描述/效果`, 500, false),
      category: textField(raw.category, `物品“${item_name}”的类别`, 40, false),
    }
  })
  return { version: INVENTORY_VERSION, kind: INVENTORY_KIND, rows }
}

export function validateInventory(data) {
  if (!isPlainObject(data) || data.version !== INVENTORY_VERSION || data.kind !== INVENTORY_KIND || !Array.isArray(data.rows)) {
    throw new Error('背包物品记录格式无效。')
  }
  return normalizeInventory(data.rows)
}

export function currentInventoryFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.inventory === undefined) continue
    const normalized = validateInventory(tables.inventory)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), rows: normalized.rows }
    }
  }
  if (!latest) return null
  return { turn: latest.turn, textVersion: latest.textVersion, rows: latest.rows.map(row => ({ ...row })) }
}
