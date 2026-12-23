// 按轮数据的兼容信封：
// - 只有纪要表时继续保存旧的 chronicle-delta 原始记录，已有记录与旧代码口径不变；
// - 同一轮同时有纪要表与全局数据表（或以后更多表）时，保存为 shujuku-data 信封；
// - 没有纪要表的全局数据记录不参与纪要重建，但会保留在同一按轮键下。
import { RECORD_VERSION, RECORD_KIND } from './chronicle.mjs'

export const ENVELOPE_VERSION = 2
export const ENVELOPE_KIND = 'shujuku-data'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function unpackTurnData(data) {
  if (isPlainObject(data) && data.version === ENVELOPE_VERSION && data.kind === ENVELOPE_KIND) {
    if (!isPlainObject(data.tables)) throw new Error('按轮数据信封格式无效。')
    return { ...data.tables }
  }
  if (isPlainObject(data) && data.version === RECORD_VERSION && data.kind === RECORD_KIND) {
    return { chronicle: data }
  }
  throw new Error('按轮数据格式无效。')
}

export function packTurnData(tables) {
  if (!isPlainObject(tables)) throw new Error('按轮数据表集合无效。')
  const keys = Object.keys(tables).filter(key => tables[key] !== undefined && tables[key] !== null)
  if (keys.length === 0) throw new Error('没有可保存的表数据。')
  if (keys.length === 1 && keys[0] === 'chronicle') return tables.chronicle
  const selected = {}
  for (const key of keys) selected[key] = tables[key]
  return { version: ENVELOPE_VERSION, kind: ENVELOPE_KIND, tables: selected }
}

// 过滤掉没有纪要表的记录（例如只保存了全局数据的轮次），交给纪要纯逻辑重建。
export function chronicleRecordsFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) throw new Error('按轮数据列表无效。')
  const out = []
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) throw new Error('按轮数据项无效。')
    const tables = unpackTurnData(raw.data)
    if (tables.chronicle === undefined) continue
    out.push({ turn: raw.turn, textVersion: raw.textVersion, data: tables.chronicle })
  }
  return out
}

export function findHostRecord(hostRecords, turn, textVersion) {
  if (!Array.isArray(hostRecords)) return null
  for (const raw of hostRecords) {
    if (isPlainObject(raw) && raw.turn === turn && raw.textVersion === textVersion) return raw
  }
  return null
}
