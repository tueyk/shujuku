// 压缩接管的总开关、单局开关与默认判定（纯逻辑，不读写宿主存储）。

export const COMPACTION_CONTROL_KEY = 'compactionControl'
export const COMPACTION_ENABLED_KEY = 'compactionEnabled'

export function createDefaultCompactionControl() {
  return { version: 1, masterEnabled: false, intervals: [] }
}

// 只信任本插件写入的形状：intervals 中的每段 [from, to) 表示总开关开着的时间段，
// 当前开着的那段 to 为 null；总开关关闭时不得有未闭合段。
export function normalizeCompactionControl(raw) {
  const fallback = createDefaultCompactionControl()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fallback
  const rawIntervals = Array.isArray(raw.intervals) ? raw.intervals : []
  const intervals = []
  for (const item of rawIntervals) {
    if (!item || typeof item !== 'object') continue
    const from = Number(item.from)
    if (!Number.isFinite(from) || from < 0) continue
    let to = null
    if (item.to !== null && item.to !== undefined) {
      const value = Number(item.to)
      if (!Number.isFinite(value) || value < from) continue
      to = value
    }
    intervals.push({ from, to })
  }
  intervals.sort((a, b) => a.from - b.from)
  // 只有最后一段允许未闭合；前面的未闭合段在下一段开始时闭合。
  for (let i = 0; i < intervals.length - 1; i += 1) {
    if (intervals[i].to === null) intervals[i].to = intervals[i + 1].from
  }
  const last = intervals[intervals.length - 1]
  const masterEnabled = raw.masterEnabled === true && last?.to === null
  if (!masterEnabled && last && last.to === null) last.to = last.from
  return { version: 1, masterEnabled, intervals }
}

export function enableMasterCompaction(control, at) {
  const next = normalizeCompactionControl(control)
  if (next.masterEnabled) return next
  const from = Number.isFinite(at) && at >= 0 ? at : 0
  const last = next.intervals[next.intervals.length - 1]
  const start = last && last.to !== null && from < last.to ? last.to : from
  next.intervals.push({ from: start, to: null })
  next.masterEnabled = true
  return next
}

export function disableMasterCompaction(control, at) {
  const next = normalizeCompactionControl(control)
  if (!next.masterEnabled) return next
  const last = next.intervals[next.intervals.length - 1]
  const end = Number.isFinite(at) && at >= 0 ? Math.max(at, last.from) : last.from
  last.to = end
  next.masterEnabled = false
  return next
}

export function defaultGameCompactionEnabled(control, createdAt) {
  const normalized = normalizeCompactionControl(control)
  if (createdAt === null || createdAt === undefined || createdAt === '') {
    // 宿主列表暂时查不到的对局按“当前总开关开着时的新局”处理；关闭时一律不默认开。
    return normalized.masterEnabled === true
  }
  const created = Number(createdAt)
  if (!Number.isFinite(created) || created < 0) {
    return normalized.masterEnabled === true
  }
  return normalized.intervals.some(interval => created >= interval.from && (interval.to === null || created < interval.to))
}

// explicit 为 null/undefined 表示本局没有手动设置；否则以手动设置为准。
export function gameCompactionSetting(control, { explicit = null, createdAt = null } = {}) {
  if (explicit === true || explicit === false) return explicit
  return defaultGameCompactionEnabled(control, createdAt)
}

export function effectiveGameCompactionEnabled(control, options = {}) {
  const normalized = normalizeCompactionControl(control)
  if (!normalized.masterEnabled) return false
  return gameCompactionSetting(normalized, options)
}
