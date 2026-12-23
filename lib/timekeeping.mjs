// 代码计时：公历式日期算术（按故事纪年数字）、经过时间解析与年龄计算。
// 不依赖 JS Date，避免 0–99 年映射到 19xx、时区和夏令时问题。
export const STORY_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/
export const MANAGED_ELAPSED_PATTERN = /^(?:(\d+)天)?(?:(\d+)小时)?(?:(\d+)分)?$/
export const DURATION_MINUTES = Object.freeze({ 天: 1440, 小时: 60, 分: 1 })
export const AGE_ANCHOR_UNITS = Object.freeze(['岁', '个月', '天'])
const DAY_MINUTES = 1440
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireText(value, label) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label}不能为空。`)
  return trimmed
}

export function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}

export function daysInMonth(year, month) {
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || month < 1 || month > 12) throw new Error('日期无效。')
  if (month === 2 && isLeapYear(year)) return 29
  return MONTH_DAYS[month - 1]
}

export function parseStoryTime(value, label = '时间') {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  const match = STORY_TIME_PATTERN.exec(trimmed)
  if (!match) throw new Error(`${label}格式必须为 YYYY-MM-DD HH:MM。`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59) {
    throw new Error(`${label}不是有效的公历式日期时间。`)
  }
  return { year, month, day, hour, minute }
}

export function formatStoryTime(parts) {
  const { year, month, day, hour, minute } = parts
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error('计算结果超出可表示的故事时间范围。')
  }
  const pad = (value, length) => String(value).padStart(length, '0')
  return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)} ${pad(hour, 2)}:${pad(minute, 2)}`
}

export function normalizeStoryTime(value, label = '时间') {
  return formatStoryTime(parseStoryTime(value, label))
}

function daysFromCivil(year, month, day) {
  const y = year - (month <= 2 ? 1 : 0)
  const era = Math.floor(y / 400)
  const yoe = y - era * 400
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy
  return era * 146097 + doe - 719468
}

function civilFromDays(days) {
  const z = days + 719468
  const era = Math.floor(z / 146097)
  const doe = z - era * 146097
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365)
  let year = yoe + era * 400
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100))
  const mp = Math.floor((5 * doy + 2) / 153)
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1
  const month = mp + (mp < 10 ? 3 : -9)
  year += month <= 2 ? 1 : 0
  return { year, month, day }
}

export function normalizeManagedElapsed(value) {
  const text = requireText(value, '经过的时间')
  if (!MANAGED_ELAPSED_PATTERN.test(text) || text === '') {
    throw new Error('经过的时间格式必须为紧连无空格的整数“数值+单位”，只允许按 天→小时→分 顺序，例如“0分”“3小时20分”“1天2小时30分”。')
  }
  const match = MANAGED_ELAPSED_PATTERN.exec(text)
  const days = match[1] === undefined ? null : Number(match[1])
  const hours = match[2] === undefined ? null : Number(match[2])
  const minutes = match[3] === undefined ? null : Number(match[3])
  if (match.slice(1).every(part => part === undefined)) throw new Error('经过的时间格式无效。')
  if ((hours !== null && hours > 23) || (minutes !== null && minutes > 59) || (days !== null && days > 1000000)) {
    throw new Error('经过的时间数值超出范围：小时需为 0–23，分需为 0–59。')
  }
  if (!Number.isSafeInteger(days ?? 0) || !Number.isSafeInteger(hours ?? 0) || !Number.isSafeInteger(minutes ?? 0)) {
    throw new Error('经过的时间必须是整数。')
  }
  const total = (days ?? 0) * DAY_MINUTES + (hours ?? 0) * 60 + (minutes ?? 0)
  return formatElapsedMinutes(total)
}

export function parseManagedElapsedMinutes(value) {
  const normalized = normalizeManagedElapsed(value)
  const match = MANAGED_ELAPSED_PATTERN.exec(normalized)
  return (Number(match[1] ?? 0)) * DAY_MINUTES + (Number(match[2] ?? 0)) * 60 + Number(match[3] ?? 0)
}

export function formatElapsedMinutes(totalMinutes) {
  if (!Number.isSafeInteger(totalMinutes) || totalMinutes < 0) throw new Error('经过的分钟数无效。')
  if (totalMinutes === 0) return '0分'
  const days = Math.floor(totalMinutes / DAY_MINUTES)
  const hours = Math.floor((totalMinutes % DAY_MINUTES) / 60)
  const minutes = totalMinutes % 60
  return `${days > 0 ? `${days}天` : ''}${hours > 0 ? `${hours}小时` : ''}${minutes > 0 ? `${minutes}分` : ''}`
}

function storyTimeToMinutes(parts) {
  return parts.hour * 60 + parts.minute
}

function totalMinutesFromCivil(parts) {
  return daysFromCivil(parts.year, parts.month, parts.day) * DAY_MINUTES + storyTimeToMinutes(parts)
}

export function minutesBetweenStoryTimes(fromText, toText) {
  const from = parseStoryTime(fromText)
  const to = parseStoryTime(toText)
  return totalMinutesFromCivil(to) - totalMinutesFromCivil(from)
}

export function addMinutesToStoryTime(timeText, minutes, label = '时间') {
  if (!Number.isSafeInteger(minutes)) throw new Error('经过的分钟数无效。')
  const base = parseStoryTime(timeText, label)
  const total = totalMinutesFromCivil(base) + minutes
  const days = Math.floor(total / DAY_MINUTES)
  const minuteOfDay = total - days * DAY_MINUTES
  if (minuteOfDay < 0) throw new Error('经过时间不能为负。')
  const civil = civilFromDays(days)
  return formatStoryTime({ ...civil, hour: Math.floor(minuteOfDay / 60), minute: minuteOfDay % 60 })
}

export function normalizeAgeAnchor(input) {
  if (input === null || input === undefined) return null
  if (!isPlainObject(input)) throw new Error('年龄锚点必须是对象或留空。')
  const kind = input.kind
  if (kind !== 'birth' && kind !== 'age') throw new Error('年龄锚点 kind 只能是 birth 或 age。')
  const time = normalizeStoryTime(input.time, kind === 'birth' ? '出生时间' : '年龄基准时间')
  if (kind === 'birth') return { kind: 'birth', time }
  if (!Number.isSafeInteger(input.value) || input.value < 0 || input.value > 100000) throw new Error('年龄锚点的数值必须是 0–100000 的整数。')
  if (!AGE_ANCHOR_UNITS.includes(input.unit)) throw new Error('年龄锚点的单位只能是岁、个月或天。')
  if (input.approximate !== undefined && typeof input.approximate !== 'boolean') throw new Error('年龄锚点的 approximate 必须是布尔值。')
  return { kind: 'age', time, value: input.value, unit: input.unit, approximate: input.approximate !== false }
}

export function computeAgeText(anchor, nowText) {
  if (!anchor || !nowText) return null
  const now = parseStoryTime(nowText, '当前时间')
  const anchorTime = parseStoryTime(anchor.time, '年龄锚点时间')
  if (totalMinutesFromCivil(now) < totalMinutesFromCivil(anchorTime)) {
    if (anchor.kind === 'birth') return '未出生'
    return `${anchor.approximate ? '约' : ''}${anchor.value}${anchor.unit}`
  }
  if (anchor.kind === 'birth') {
    let years = now.year - anchorTime.year
    let months = now.month - anchorTime.month
    let days = now.day - anchorTime.day
    if (storyTimeToMinutes(now) < storyTimeToMinutes(anchorTime)) days -= 1
    if (days < 0) {
      months -= 1
      let borrowMonth = now.month - 1
      let borrowYear = now.year
      if (borrowMonth < 1) { borrowMonth = 12; borrowYear -= 1 }
      days += daysInMonth(borrowYear, borrowMonth)
    }
    if (months < 0) { years -= 1; months += 12 }
    if (years > 0) return `${years}岁${months > 0 ? `${months}个月` : ''}`
    if (months > 0) return `${months}个月${days > 0 ? `${days}天` : ''}`
    return `${Math.max(0, days)}天`
  }
  const elapsedDays = Math.max(0, Math.floor(minutesBetweenStoryTimes(anchor.time, nowText) / DAY_MINUTES))
  const unitDays = anchor.unit === '岁' ? 365 : anchor.unit === '个月' ? 30 : 1
  const value = anchor.value + Math.floor(elapsedDays / unitDays)
  return `${anchor.approximate ? '约' : ''}${value}${anchor.unit}`
}

export function deriveGenderAge(row, nowText) {
  if (!row || !row.age_anchor || !nowText) return row?.gender_age
  const ageText = computeAgeText(row.age_anchor, nowText)
  if (!ageText) return row.gender_age
  const gender = typeof row.gender === 'string' ? row.gender.trim() : ''
  return gender ? `${gender}·${ageText}` : ageText
}

export function applyAgesToProtagonist(protagonist, nowText) {
  if (!protagonist) return null
  if (!protagonist.age_anchor || !nowText) return { ...protagonist }
  return { ...protagonist, gender_age: deriveGenderAge(protagonist, nowText) }
}

export function applyAgesToImportantCharacters(snapshot, nowText) {
  if (!snapshot) return null
  if (!Array.isArray(snapshot.rows)) return { ...snapshot }
  return {
    ...snapshot,
    rows: snapshot.rows.map(row => row && row.age_anchor && nowText ? { ...row, gender_age: deriveGenderAge(row, nowText) } : { ...row }),
  }
}

export function mergeAgeMetaFromExisting(row, existingRow) {
  if (!isPlainObject(row) || !isPlainObject(existingRow)) return row
  const merged = { ...row }
  if (merged.age_anchor === undefined && existingRow.age_anchor !== undefined) merged.age_anchor = existingRow.age_anchor
  if (merged.gender === undefined && existingRow.gender !== undefined) merged.gender = existingRow.gender
  return merged
}

export function validateStoryTimeRange(timeText, label) {
  return normalizeStoryTime(timeText, label)
}
