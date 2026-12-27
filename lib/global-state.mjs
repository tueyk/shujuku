// 全局数据表：当前地点与时间状态，按上游默认表口径只有一行。
// 保存在按轮信封的 tables.globalState 中；没有显式更新的轮次沿用最近一条可见记录。
import { unpackTurnData } from './storage.mjs'
import {
  addMinutesToStoryTime,
  normalizeManagedElapsed,
  normalizeStoryTime,
  parseManagedElapsedMinutes,
} from './timekeeping.mjs'
import { collectExtraColumns } from './columns.mjs'

export const GLOBAL_STATE_VERSION = 1
export const GLOBAL_STATE_KIND = 'global-state'
export const GLOBAL_STATE_MODE_MANAGED = 'managed'
export const GLOBAL_STATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
export const GLOBAL_STATE_ELAPSED_PATTERN = /^(?:\d+(?:\.\d+)?(?:年|个月|月|周|天|日|小时|时|分钟|分|秒))+$/
const CANONICAL_KEYS = new Set(['time_mode', 'baseline_time', 'current_location', 'cur_time', 'prev_scene_time', 'elapsed_time'])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireString(value, label) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label}不能为空。`)
  return trimmed
}

function normalizeLegacyGlobalState(input) {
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
    ...collectExtraColumns(input, CANONICAL_KEYS),
  }
}

function normalizeManagedGlobalState(input) {
  if (!isPlainObject(input)) throw new Error('全局数据必须是对象。')
  if (input.time_mode !== GLOBAL_STATE_MODE_MANAGED) throw new Error('代码计时的全局数据模式无效。')
  const baseline_time = normalizeStoryTime(requireString(input.baseline_time, '基线时间'), '基线时间')
  const current_location = requireString(input.current_location, '当前地点')
  if (Array.from(current_location).length > 80) throw new Error('当前地点不能超过 80 字。')
  let prev_scene_time = input.prev_scene_time
  if (prev_scene_time === null || prev_scene_time === undefined) prev_scene_time = ''
  if (typeof prev_scene_time !== 'string') throw new Error('上轮场景时间必须是文本或空。')
  prev_scene_time = prev_scene_time.trim() || null
  if (prev_scene_time) prev_scene_time = normalizeStoryTime(prev_scene_time, '上轮场景时间')
  const elapsed_time = normalizeManagedElapsed(input.elapsed_time)
  const cur_text = requireString(input.cur_time, '当前时间')
  const cur_time = normalizeStoryTime(cur_text, '当前时间')
  const baseTime = prev_scene_time || baseline_time
  const expected = addMinutesToStoryTime(baseTime, parseManagedElapsedMinutes(elapsed_time))
  if (cur_time !== expected) throw new Error('代码计时的当前时间应等于基线/上轮时间加经过时间。')
  return {
    version: GLOBAL_STATE_VERSION,
    kind: GLOBAL_STATE_KIND,
    time_mode: GLOBAL_STATE_MODE_MANAGED,
    baseline_time,
    current_location,
    cur_time,
    prev_scene_time,
    elapsed_time,
    ...collectExtraColumns(input, CANONICAL_KEYS),
  }
}

export function normalizeGlobalState(input) {
  if (isPlainObject(input) && (input.time_mode === GLOBAL_STATE_MODE_MANAGED || (
    input.cur_time === undefined && input.prev_scene_time === undefined && input.baseline_time !== undefined
  ))) {
    return normalizeManagedGlobalState(input.time_mode === GLOBAL_STATE_MODE_MANAGED
      ? input
      : { ...input, time_mode: GLOBAL_STATE_MODE_MANAGED })
  }
  return normalizeLegacyGlobalState(input)
}

// 代码计时提交：只接收基线/上轮时间、地点和本轮经过时间，当前时间与上轮场景时间由代码算出。
export function buildManagedGlobalState({ baseline_time, prev_scene_time, current_location, elapsed_time }) {
  const baseline = normalizeStoryTime(requireString(baseline_time, '基线时间'), '基线时间')
  let prev = prev_scene_time === null || prev_scene_time === undefined ? '' : prev_scene_time
  if (typeof prev !== 'string') throw new Error('上轮场景时间必须是文本或空。')
  prev = prev.trim() || null
  if (prev) prev = normalizeStoryTime(prev, '上轮场景时间')
  const elapsed = normalizeManagedElapsed(elapsed_time)
  const cur_time = addMinutesToStoryTime(prev || baseline, parseManagedElapsedMinutes(elapsed))
  return normalizeGlobalState({
    time_mode: GLOBAL_STATE_MODE_MANAGED,
    baseline_time: baseline,
    current_location,
    prev_scene_time: prev,
    elapsed_time: elapsed,
    cur_time,
  })
}

export function isManagedGlobalState(state) {
  return isPlainObject(state) && state.time_mode === GLOBAL_STATE_MODE_MANAGED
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
    ...(isManagedGlobalState(latest)
      ? { time_mode: GLOBAL_STATE_MODE_MANAGED, baseline_time: latest.baseline_time }
      : {}),
    ...collectExtraColumns(latest, CANONICAL_KEYS),
  }
}

// 当前剧情线可见的代码计时记录（按轮排序，供历史经过时间编辑使用）。
export function managedTimeHistoryFromHost(hostRecords) {
  if (!Array.isArray(hostRecords)) return []
  const entries = []
  for (const raw of hostRecords) {
    if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.globalState === undefined) continue
    const normalized = validateGlobalState(tables.globalState)
    if (!isManagedGlobalState(normalized)) continue
    entries.push({
      turn: raw.turn,
      textVersion: String(raw.textVersion || ''),
      baseline_time: normalized.baseline_time,
      current_location: normalized.current_location,
      cur_time: normalized.cur_time,
      prev_scene_time: normalized.prev_scene_time,
      elapsed_time: normalized.elapsed_time,
    })
  }
  entries.sort((a, b) => a.turn - b.turn)
  return entries
}
