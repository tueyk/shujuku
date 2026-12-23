// shujuku 调试日志：只留在宿主进程内存里的环形缓冲，不写文件、不外发、不保存到插件数据。
export const DEFAULT_LOG_LIMIT = 120
export const MAX_LOG_MESSAGE_CHARS = 300
export const MAX_LOG_DETAIL_CHARS = 1600

function truncate(text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…（截断）` : value
}

function detailText(detail) {
  if (detail === undefined || detail === null) return ''
  let text
  if (typeof detail === 'string') text = detail
  else {
    try { text = JSON.stringify(detail) } catch { text = String(detail) }
  }
  return truncate(text, MAX_LOG_DETAIL_CHARS)
}

export function createLogger({ now = () => new Date(), limit = DEFAULT_LOG_LIMIT } = {}) {
  const entries = []
  let seq = 0
  const maxEntries = Number.isSafeInteger(limit) && limit > 0 ? limit : DEFAULT_LOG_LIMIT

  function add(level, stage, message, extra = {}) {
    const at = now()
    const detail = detailText(extra?.detail)
    seq += 1
    const entry = {
      seq,
      at: at instanceof Date ? at.toISOString() : String(at),
      level: ['info', 'warn', 'error'].includes(level) ? level : 'info',
      stage: String(stage ?? ''),
      ...(extra?.gameId ? { gameId: String(extra.gameId) } : {}),
      message: truncate(message, MAX_LOG_MESSAGE_CHARS),
      ...(detail ? { detail } : {}),
    }
    entries.push(entry)
    if (entries.length > maxEntries) entries.splice(0, entries.length - maxEntries)
    return entry
  }

  return {
    info: (stage, message, extra) => add('info', stage, message, extra),
    warn: (stage, message, extra) => add('warn', stage, message, extra),
    error: (stage, message, extra) => add('error', stage, message, extra),
    entries({ limit: count } = {}) {
      const take = Number.isSafeInteger(count) && count > 0 ? Math.min(count, maxEntries) : maxEntries
      return entries.slice(-take).map(entry => ({ ...entry }))
    },
    clear() { entries.length = 0 },
  }
}
