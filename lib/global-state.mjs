// 全局数据表：当前地点与时间状态，按上游默认表口径只有一行。
// 保存在按轮信封的 tables.globalState 中；没有显式更新的轮次沿用最近一条可见记录。
import { unpackTurnData } from './storage.mjs'

export const GLOBAL_STATE_VERSION = 1
export const GLOBAL_STATE_KIND = 'global-state'
export const GLOBAL_STATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
export const GLOBAL_STATE_ELAPSED_PATTERN = /^(?:\d+(?:\.\d+)?(?:年|个月|月|周|天|日|小时|时|分钟|分|秒))+$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value, label) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label}不能为空。`)
  return trimmed
}

export function normalizeGlobalState(input) {
  if (!isPlainObject(input)) throw new Error('全局数据必须是对象。')
  const current_location = requireString(input.current_location, '当前地点')
  if (Array.from(current_location).length > 80) throw new Error('当前地点不能超过 80 字。')
  const cur_time = requireString(input.cur_time, '当前时间')
  if (!GLOBAL_STATE_TIME_PATTERN.test(cur_time)) throw new Error('当前时间格式必须为 YYYY-MM-DD HH:MM。')
  let prev_scene_time = input.prev_scene_time
  if (prev_scene_time === null || prev_scene_time === undefined) prev_scene_time = ''
  if (typeof prev_scene_time !== 'string') throw new Error('上轮场景时间必须是文本或空。')
  prev_scene_time = prev_scene_time.trim() || null
  if (prev_scene_time && !GLOBAL_STATE_TIME_PATTERN.test(prev_scene_time)) {
    throw new Error('上轮场景时间格式必须为 YYYY-MM-DD HH:MM 或留空。')
  }
  const elapsed_time = requireString(input.elapsed_time, '经过的时间')
  if (!GLOBAL_STATE_ELAPSED_PATTERN.test(elapsed_time)) {
    throw new Error('经过的时间格式必须为紧连无空格的“数值+单位”，例如“3小时20分”“2天”“0分”。')
  }
  return {
    version: GLOBAL_STATE_VERSION,
    kind: GLOBAL_STATE_KIND,
    current_location,
    cur_time,
    prev_scene_time,
    elapsed_time,
  }
}

export function validateGlobalState(data) {
  if (!isPlainObject(data) || data.version !== GLOBAL_STATE_VERSION || data.kind !== GLOBAL_STATE_KIND) {
    throw new Error('全局数据记录格式无效。')
  }
  return normalizeGlobalState(data)
}

// 返回当前剧情线中按轮次最新的有效全局数据（只有一行），没有时为 null。
export function currentGlobalStateFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return null
  let latest = null
  for (const raw of hostRecords) {
    if (!isPlainObject(raw)) continue
    if (!Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.globalState === undefined) continue
    const normalized = validateGlobalState(tables.globalState)
    if (!latest || raw.turn > latest.turn) {
      latest = { turn: raw.turn, textVersion: String(raw.textVersion || ''), ...normalized }
    }
  }
  if (!latest) return null
  return {
    turn: latest.turn,
    textVersion: latest.textVersion,
    current_location: latest.current_location,
    cur_time: latest.cur_time,
    prev_scene_time: latest.prev_scene_time,
    elapsed_time: latest.elapsed_time,
  }
}
