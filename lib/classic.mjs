// 固定经典表格记忆模式：全局窗口偏好、阶段大总结、隐藏纪要与补总结的纯逻辑。
// 不依赖宿主对象；按轮数据信封仍由 storage.mjs 负责。
import { unpackTurnData } from './storage.mjs'

export const CLASSIC_SETTINGS_VERSION = 1
export const RECENT_CHRONICLE_ROWS_DEFAULT = 15
export const RECENT_CHRONICLE_ROWS_MIN = 1
export const RECENT_CHRONICLE_ROWS_MAX = 200
export const HISTORY_ROUNDS_DEFAULT = 5
export const HISTORY_ROUNDS_MIN = 0
export const HISTORY_ROUNDS_MAX = 100

export const BIG_SUMMARY_DELTA_VERSION = 1
export const BIG_SUMMARY_DELTA_KIND = 'classic-big-summary-delta'
export const CLASSIC_STATE_VERSION = 1
export const CLASSIC_STATE_KIND = 'classic-state'
export const CLASSIC_MODE_VERSION = 1
export const CLASSIC_MODE_KIND = 'classic-mode'

const CODE_INDEX_PATTERN = /^AM\d{4}$/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isIntegerInRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max
}

export function defaultClassicSettings() {
  return {
    recentChronicleRows: RECENT_CHRONICLE_ROWS_DEFAULT,
    historyRounds: HISTORY_ROUNDS_DEFAULT,
  }
}

export function normalizeClassicSettings(value) {
  const raw = isPlainObject(value) ? value : {}
  return {
    recentChronicleRows: isIntegerInRange(raw.recentChronicleRows, RECENT_CHRONICLE_ROWS_MIN, RECENT_CHRONICLE_ROWS_MAX)
      ? raw.recentChronicleRows
      : RECENT_CHRONICLE_ROWS_DEFAULT,
    historyRounds: isIntegerInRange(raw.historyRounds, HISTORY_ROUNDS_MIN, HISTORY_ROUNDS_MAX)
      ? raw.historyRounds
      : HISTORY_ROUNDS_DEFAULT,
  }
}

export function readClassicSettingsFromPluginData(pluginData) {
  return normalizeClassicSettings(isPlainObject(pluginData) ? pluginData.classicSettings : null)
}

export function validateClassicSettingsPatch(patch) {
  if (!isPlainObject(patch)) throw new Error('经典记忆设置无效。')
  const keys = Object.keys(patch)
  if (keys.length === 0) throw new Error('没有要修改的经典记忆设置。')
  const refined = {}
  if (Object.prototype.hasOwnProperty.call(patch, 'recentChronicleRows')) {
    if (!isIntegerInRange(patch.recentChronicleRows, RECENT_CHRONICLE_ROWS_MIN, RECENT_CHRONICLE_ROWS_MAX)) {
      throw new Error(`可见纪要窗口必须是 ${RECENT_CHRONICLE_ROWS_MIN}–${RECENT_CHRONICLE_ROWS_MAX} 的整数。`)
    }
    refined.recentChronicleRows = patch.recentChronicleRows
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'historyRounds')) {
    if (!isIntegerInRange(patch.historyRounds, HISTORY_ROUNDS_MIN, HISTORY_ROUNDS_MAX)) {
      throw new Error(`保留正文轮数必须是 ${HISTORY_ROUNDS_MIN}–${HISTORY_ROUNDS_MAX} 的整数。`)
    }
    refined.historyRounds = patch.historyRounds
  }
  if (Object.keys(refined).length === 0) throw new Error('没有可识别的经典记忆设置。')
  return refined
}

// 返回新的插件根对象；保留其它根字段与 classicSettings 内未知字段。
export function writeClassicSettingsToPluginData(pluginData, patch) {
  const root = isPlainObject(pluginData) ? { ...pluginData } : {}
  const current = normalizeClassicSettings(root.classicSettings)
  const previous = isPlainObject(root.classicSettings) ? root.classicSettings : {}
  const refined = validateClassicSettingsPatch(patch)
  root.classicSettings = {
    ...previous,
    version: CLASSIC_SETTINGS_VERSION,
    ...current,
    ...refined,
  }
  return root
}

export function normalizeHiddenRowIds(input) {
  if (!Array.isArray(input)) throw new Error('隐藏纪要状态必须是数组。')
  const seen = new Set()
  const out = []
  for (const value of input) {
    if (typeof value !== 'string' || !CODE_INDEX_PATTERN.test(value)) {
      throw new Error(`隐藏纪要编码无效：${String(value)}`)
    }
    if (seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out.sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
}

export function normalizeSummaryRow(row) {
  if (!isPlainObject(row)) throw new Error('大总结行必须是对象。')
  if (!Number.isSafeInteger(row.row_id) || row.row_id < 1) throw new Error('大总结行号无效。')
  if (typeof row.summary_text !== 'string') throw new Error('大总结内容必须是文本。')
  const summary_text = row.summary_text.trim()
  if (!summary_text) throw new Error('大总结内容不能为空。')
  return { row_id: row.row_id, summary_text }
}

export function normalizeBigSummaryRows(input) {
  if (!Array.isArray(input)) throw new Error('大总结列表必须是数组。')
  const seen = new Set()
  return input.map(row => {
    const normalized = normalizeSummaryRow(row)
    if (seen.has(normalized.row_id)) throw new Error(`大总结行号重复：${normalized.row_id}`)
    seen.add(normalized.row_id)
    return normalized
  })
}

export function normalizeBigSummaryDelta(data) {
  if (!isPlainObject(data) || data.version !== BIG_SUMMARY_DELTA_VERSION || data.kind !== BIG_SUMMARY_DELTA_KIND) {
    throw new Error('大总结增量记录格式无效。')
  }
  if (data.cleared !== undefined && typeof data.cleared !== 'boolean') {
    throw new Error('大总结清空标记无效。')
  }
  const additions = normalizeBigSummaryRows(data.additions)
  if (data.cleared !== true && additions.length === 0) {
    throw new Error('大总结增量记录没有内容。')
  }
  return {
    version: BIG_SUMMARY_DELTA_VERSION,
    kind: BIG_SUMMARY_DELTA_KIND,
    ...(data.cleared === true ? { cleared: true } : {}),
    additions,
  }
}

export function createClearedBigSummaryDelta() {
  return { version: BIG_SUMMARY_DELTA_VERSION, kind: BIG_SUMMARY_DELTA_KIND, cleared: true, additions: [] }
}

export function createBigSummaryDelta(additions, { cleared = false } = {}) {
  return normalizeBigSummaryDelta({
    version: BIG_SUMMARY_DELTA_VERSION,
    kind: BIG_SUMMARY_DELTA_KIND,
    ...(cleared ? { cleared: true } : {}),
    additions,
  })
}

export function appendBigSummaryAdditions(existingDelta, additions) {
  const base = existingDelta === undefined || existingDelta === null
    ? { version: BIG_SUMMARY_DELTA_VERSION, kind: BIG_SUMMARY_DELTA_KIND, additions: [] }
    : normalizeBigSummaryDelta(existingDelta)
  return createBigSummaryDelta([...base.additions, ...normalizeBigSummaryRows(additions)], {
    cleared: base.cleared === true,
  })
}

export function nextBigSummaryRowId(rows) {
  let max = 0
  for (const row of normalizeBigSummaryRows(rows)) max = Math.max(max, row.row_id)
  if (max >= Number.MAX_SAFE_INTEGER) throw new Error('大总结行号已达到上限。')
  return max + 1
}

export function normalizeClassicState(data) {
  if (!isPlainObject(data) || data.version !== CLASSIC_STATE_VERSION || data.kind !== CLASSIC_STATE_KIND) {
    throw new Error('经典记忆状态格式无效。')
  }
  return {
    version: CLASSIC_STATE_VERSION,
    kind: CLASSIC_STATE_KIND,
    hiddenRowIds: normalizeHiddenRowIds(data.hiddenRowIds),
  }
}

export function createClassicState(hiddenRowIds = []) {
  return {
    version: CLASSIC_STATE_VERSION,
    kind: CLASSIC_STATE_KIND,
    hiddenRowIds: normalizeHiddenRowIds(hiddenRowIds),
  }
}

export function normalizeClassicMode(data) {
  if (!isPlainObject(data) || data.version !== CLASSIC_MODE_VERSION || data.kind !== CLASSIC_MODE_KIND) {
    throw new Error('经典记忆模式标记格式无效。')
  }
  if (data.initialized !== true) throw new Error('经典记忆模式标记无效。')
  return { version: CLASSIC_MODE_VERSION, kind: CLASSIC_MODE_KIND, initialized: true }
}

export function createClassicModeState() {
  return { version: CLASSIC_MODE_VERSION, kind: CLASSIC_MODE_KIND, initialized: true }
}

export function hiddenRowsAfterBigSummary(rowsBefore, currentHiddenRowIds) {
  const hidden = new Set(normalizeHiddenRowIds(currentHiddenRowIds))
  for (const row of Array.isArray(rowsBefore) ? rowsBefore : []) {
    if (typeof row?.code_index === 'string' && CODE_INDEX_PATTERN.test(row.code_index)) hidden.add(row.code_index)
  }
  return normalizeHiddenRowIds([...hidden])
}

function sortedClassicEntries(hostRecords, getValue) {
  if (!Array.isArray(hostRecords)) return []
  const entries = []
  for (const raw of hostRecords) {
    if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    let tables
    try {
      tables = unpackTurnData(raw.data)
    } catch {
      continue
    }
    if (tables[getValue.key] === undefined) continue
    entries.push({ turn: raw.turn, order: entries.length, value: getValue.parse(tables[getValue.key]) })
  }
  entries.sort((a, b) => a.turn - b.turn || a.order - b.order)
  return entries.map(entry => entry.value)
}

export function bigSummaryRowsFromHost(hostRecords) {
  const deltas = sortedClassicEntries(hostRecords, {
    key: 'classicSummary',
    parse: normalizeBigSummaryDelta,
  })
  const rows = []
  for (const delta of deltas) {
    if (delta.cleared === true) rows.length = 0
    for (const row of delta.additions) rows.push(row)
  }
  return rows
}

export function hiddenRowIdsFromHost(hostRecords) {
  const states = sortedClassicEntries(hostRecords, {
    key: 'classicState',
    parse: normalizeClassicState,
  })
  if (states.length === 0) return []
  return states[states.length - 1].hiddenRowIds
}

// 固定经典模式标记随按轮记录保存：只认当前可见剧情线仍有效的标记，回退/分叉/换版本不会串线。
export function classicModeInitializedFromHost(hostRecords) {
  const modes = sortedClassicEntries(hostRecords, {
    key: 'classicMode',
    parse: normalizeClassicMode,
  })
  return modes.some(mode => mode.initialized === true)
}

export function classicMemoryFromHost(hostRecords, chronicleRows) {
  const rows = Array.isArray(chronicleRows) ? chronicleRows : []
  const bigSummaries = bigSummaryRowsFromHost(hostRecords)
  const hiddenRowIds = hiddenRowIdsFromHost(hostRecords)
  const hiddenSet = new Set(hiddenRowIds)
  return {
    bigSummaries,
    // 存储字段沿用 hiddenRowIds（旧按轮记录与 v2 导出的兼容名）；语义是「已被大总结归纳」的纪要行，
    // 至于本轮注不注入由记忆策略决定，注入层不再拿它预裁来源。
    hiddenRowIds,
    consolidatedRowIds: hiddenRowIds,
    visibleRows: rows.filter(row => !hiddenSet.has(row.code_index)),
    initialized: classicModeInitializedFromHost(hostRecords),
  }
}

export function planClassicBackfill({ rows = [], recentChronicleRows = RECENT_CHRONICLE_ROWS_DEFAULT } = {}) {
  const list = Array.isArray(rows) ? rows : []
  const limit = isIntegerInRange(recentChronicleRows, RECENT_CHRONICLE_ROWS_MIN, RECENT_CHRONICLE_ROWS_MAX)
    ? recentChronicleRows
    : RECENT_CHRONICLE_ROWS_DEFAULT
  const overflowCount = Math.max(0, list.length - limit)
  if (overflowCount === 0) return { needed: false, overflowRows: [], batches: [], recentRows: list.slice() }
  const overflowRows = list.slice(0, overflowCount)
  const batchSize = Math.max(5, Math.min(25, limit))
  const batches = []
  for (let i = 0; i < overflowRows.length; i += batchSize) {
    batches.push(overflowRows.slice(i, i + batchSize))
  }
  return { needed: true, overflowRows, batches, recentRows: list.slice(overflowCount) }
}

function summaryPayloadRow(row) {
  return {
    code_index: row.code_index,
    time_span: row.time_span,
    location: row.location,
    summary: row.summary,
    chronicle_text: row.chronicle_text,
  }
}

export function buildClassicSummarySystemPrompt() {
  return [
    '你是经典模式「大总结」归档生成器。仅根据提供的这一阶段纪要行，输出一段连贯、紧凑、高信息密度的阶段大总结。',
    '规则：',
    '1. 按时间与因果顺序完整概括本阶段核心人物、地点、关键事件、关系/状态变化、重要物品与未解伏笔。',
    '2. 只依据输入纪要行归纳，严禁编造输入中未出现的剧情。',
    '3. 直接输出纯文本总结段落（不要 Markdown 标题、不要表格、不要前缀解释）。',
  ].join('\n')
}

export function buildClassicBackfillPrompt({ batchRows, batchIndex, totalBatches }) {
  const rows = (Array.isArray(batchRows) ? batchRows : []).map(summaryPayloadRow)
  return `${buildClassicSummarySystemPrompt()}\n\n输入：\n${JSON.stringify({
    stage: `${batchIndex + 1}/${totalBatches}`,
    rows,
  })}`
}

export function parseClassicBigSummaryResponse(rawText) {
  let cleaned = String(rawText ?? '').trim()
  const fence = cleaned.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n```$/)
  if (fence) cleaned = fence[1].trim()
  if (!cleaned) throw new Error('模型返回空大总结内容。')
  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed = JSON.parse(cleaned)
      const candidate = parsed?.summary ?? parsed?.summary_text ?? parsed?.text ?? parsed?.['总结']
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
    } catch {
      // 不是 JSON 时按普通文本处理。
    }
  }
  return cleaned
}
