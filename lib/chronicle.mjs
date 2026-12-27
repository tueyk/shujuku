// shujuku 首版：纪要表的纯逻辑（校验、编码索引、按轮增量、注入文本）。
// 不依赖宿主对象，便于单测；与上游 2.2.2 的默认纪要表口径对齐：
// 时间跨度、地点、纪要正文（240–480 字）、概览（≤30 字）、编码索引（AM0001 起四位递增）。
import { collectExtraColumns, columnName, isColumnVisible, visibleColumnKeys } from './columns.mjs'
import { BUILTIN_BY_KEY, BUILTIN_SHEETS, defaultColumnsForBuiltin, isBuiltinSheetActive, templateSheetColumns } from './templates.mjs'

export const CHRONICLE_SHEET_NAME = '纪要表'
export const RECORD_VERSION = 1
export const RECORD_KIND = 'chronicle-delta'

// 上游 fill-mode 的 classic 近期窗口默认值（CLASSIC_RECENT_CHRONICLE_ROWS_DEFAULT_ACU）。
export const RECENT_WINDOW_ROWS = 15
// 宿主 turnSection 单段上限 8000 字。
export const MAX_SECTION_CHARS = 8000
// 宿主 saveTurnData 单条记录上限 64 KB。
export const MAX_TURN_RECORD_BYTES = 64 * 1024

export const TIME_SPAN_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} ~ \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/
export const CODE_INDEX_PATTERN = /^AM\d{4}$/

const FIELD_KEYS = ['time_span', 'location', 'chronicle_text', 'summary']
const CANONICAL_KEYS = new Set([...FIELD_KEYS, 'code_index'])
export const DEFAULT_CHRONICLE_COLUMN_ORDER = ['time_span', 'location', 'chronicle_text', 'summary', 'code_index']

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function charCount(value) {
  return Array.from(String(value)).length
}

function requireString(value, label) {
  if (typeof value !== 'string') throw new Error(`${label}必须是文本。`)
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label}不能为空。`)
  return trimmed
}

// 校验并归一化模型/编辑提交的一行（不含 code_index）。
export function validateRowFields(input, options = {}) {
  if (!isPlainObject(input)) throw new Error('每条纪要必须是对象。')
  const keys = visibleColumnKeys(options.columns)
  const visible = key => isColumnVisible(keys, key)
  const label = (key, fallback) => columnName(options.columns, key, fallback)
  const stored = options.stored === true
  const readRequired = (key, fallback) => {
    if (!visible(key)) return ''
    if (stored) return typeof input[key] === 'string' ? input[key].trim() : ''
    return requireString(input[key], label(key, fallback))
  }
  const time_span = readRequired('time_span', '时间跨度')
  if (time_span && !TIME_SPAN_PATTERN.test(time_span)) {
    throw new Error('时间跨度格式必须为 YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM。')
  }
  const location = readRequired('location', '地点')
  const chronicle_text = readRequired('chronicle_text', '纪要正文')
  const textLength = charCount(chronicle_text)
  if (chronicle_text && (textLength < 240 || textLength > 480)) {
    throw new Error(`纪要正文必须为 240–480 字，当前为 ${textLength} 字。`)
  }
  const summary = readRequired('summary', '概览')
  const summaryLength = charCount(summary)
  if (summary && summaryLength > 30) throw new Error(`概览不能超过 30 字，当前为 ${summaryLength} 字。`)
  const values = { time_span, location, chronicle_text, summary }
  const result = {}
  for (const key of FIELD_KEYS) {
    if (visible(key)) result[key] = values[key]
  }
  Object.assign(result, collectExtraColumns(input, CANONICAL_KEYS, options.columns))
  return result
}

export function normalizeNewRows(rows, options = {}) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('rows 必须是非空的纪要数组。')
  return rows.map(row => validateRowFields(row, options))
}

export function validateStoredRow(row, options = {}) {
  if (!isPlainObject(row)) throw new Error('已保存的纪要行格式无效。')
  const code_index = row.code_index
  if (typeof code_index !== 'string' || !CODE_INDEX_PATTERN.test(code_index)) {
    throw new Error(`已保存的纪要编码索引无效：${String(code_index)}`)
  }
  return { ...validateRowFields(row, { ...options, stored: true }), code_index }
}

// 现有纪要中最大编号 + 1；没有时为 AM0001。
export function nextCodeIndex(rows) {
  let max = 0
  const seen = new Set()
  for (const row of rows) {
    const code = String(row?.code_index ?? '')
    if (!CODE_INDEX_PATTERN.test(code)) throw new Error(`现有纪要编码索引无效：${code || '空'}`)
    if (seen.has(code)) throw new Error(`纪要编码索引重复：${code}`)
    seen.add(code)
    max = Math.max(max, Number(code.slice(2)))
  }
  if (max >= 9999) throw new Error('纪要编码索引已达到 AM9999 上限。')
  return `AM${String(max + 1).padStart(4, '0')}`
}

export function recordByteLength(data) {
  return new TextEncoder().encode(JSON.stringify(data)).length
}

// 清空标记：宿主没有删除按轮数据的接口，重置时用一条不含纪要的空记录覆盖原记录。
// throughTurn 为 0 表示它不推进整理进度，还原时会被自动忽略。
export function createClearedRecord() {
  return { version: RECORD_VERSION, kind: RECORD_KIND, throughTurn: 0, rows: [] }
}

function normalizeNextCode(value, maxUsed) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 10000) throw new Error('纪要记录的下一编码索引无效。')
  if (value <= maxUsed) throw new Error('纪要记录的下一编码索引不能小于或等于已有最大编号。')
  return value
}

export function validateDeltaData(data) {
  if (!isPlainObject(data)) throw new Error('纪要记录格式无效。')
  if (data.version !== RECORD_VERSION || data.kind !== RECORD_KIND) throw new Error('纪要记录版本无效。')
  if (!Number.isSafeInteger(data.throughTurn) || data.throughTurn < 0) throw new Error('纪要记录的整理轮次无效。')
  if (!Array.isArray(data.rows)) throw new Error('纪要记录没有内容。')
  if (data.throughTurn === 0) {
    if (data.rows.length !== 0) throw new Error('已清空的纪要记录不能包含内容。')
    return { version: RECORD_VERSION, kind: RECORD_KIND, throughTurn: 0, rows: [] }
  }
  const hasNextCode = data.nextCode !== undefined
  const seen = new Set()
  let maxUsed = 0
  const rows = data.rows.map(row => {
    const normalized = validateStoredRow(row)
    if (seen.has(normalized.code_index)) throw new Error(`纪要编码索引重复：${normalized.code_index}`)
    seen.add(normalized.code_index)
    maxUsed = Math.max(maxUsed, Number(normalized.code_index.slice(2)))
    return normalized
  })
  if (rows.length === 0 && !hasNextCode) throw new Error('纪要记录没有内容。')
  const nextCode = hasNextCode ? normalizeNextCode(data.nextCode, maxUsed) : undefined
  return {
    version: RECORD_VERSION,
    kind: RECORD_KIND,
    throughTurn: data.throughTurn,
    ...(hasNextCode ? { nextCode } : {}),
    rows,
  }
}

// 把 listTurnData 返回的按轮增量记录还原为当前剧情线的完整纪要表。
export function reconstructChronicle(rawRecords) {
  if (!Array.isArray(rawRecords)) throw new Error('纪要记录列表无效。')
  const records = rawRecords.map(raw => {
    if (!isPlainObject(raw)) throw new Error('纪要记录列表项无效。')
    const turn = raw.turn
    if (!Number.isSafeInteger(turn) || turn < 1) throw new Error('纪要记录所属轮次无效。')
    if (typeof raw.textVersion !== 'string' || !raw.textVersion) throw new Error('纪要记录缺少正文版本。')
    return { turn, textVersion: raw.textVersion, data: validateDeltaData(raw.data) }
  }).sort((a, b) => a.turn - b.turn)

  const seenTurns = new Set()
  const seenCodes = new Set()
  const rows = []
  let coveredThrough = 0
  let nextCodeNumber = 1
  for (const record of records) {
    if (seenTurns.has(record.turn)) throw new Error(`第 ${record.turn} 轮存在多条纪要记录。`)
    seenTurns.add(record.turn)
    for (const row of record.data.rows) {
      if (seenCodes.has(row.code_index)) throw new Error(`纪要编码索引重复：${row.code_index}`)
      seenCodes.add(row.code_index)
      rows.push(row)
      nextCodeNumber = Math.max(nextCodeNumber, Number(row.code_index.slice(2)) + 1)
    }
    if (Number.isSafeInteger(record.data.nextCode)) nextCodeNumber = Math.max(nextCodeNumber, record.data.nextCode)
    coveredThrough = Math.max(coveredThrough, record.data.throughTurn)
  }
  return { records, rows, coveredThrough, nextCodeNumber }
}

// 为本次新生成的行分配编码索引并组装成一条按轮增量记录。
export function buildDeltaRecord({ existingRows, newRows, throughTurn, nextCode, columns }) {
  if (!Array.isArray(existingRows)) throw new Error('现有纪要无效。')
  const normalizedNewRows = normalizeNewRows(newRows, { columns })
  if (!Number.isSafeInteger(throughTurn) || throughTurn < 1) throw new Error('整理轮次无效。')
  if (nextCode !== undefined && (!Number.isSafeInteger(nextCode) || nextCode < 1 || nextCode > 10000)) {
    throw new Error('下一编码索引无效。')
  }
  let counter = Math.max(Number(nextCodeIndex(existingRows).slice(2)), nextCode ?? 1)
  const rows = []
  for (const fields of normalizedNewRows) {
    if (counter > 9999) throw new Error('纪要编码索引已达到 AM9999 上限。')
    const row = { ...fields, code_index: `AM${String(counter).padStart(4, '0')}` }
    validateStoredRow(row)
    rows.push(row)
    counter += 1
  }
  const data = { version: RECORD_VERSION, kind: RECORD_KIND, throughTurn, nextCode: counter, rows }
  validateDeltaData(data)
  const bytes = recordByteLength(data)
  if (bytes > MAX_TURN_RECORD_BYTES) {
    throw new Error(`本次整理生成的纪要记录约 ${bytes} 字节，超过宿主单轮 64 KB 的存储上限，请减少一次整理的轮数后重试。`)
  }
  return data
}

// 删除某一条纪要：只移除该行，不回退整理进度，也不重排其它编号。
// 记录中保留 nextCode 水位，使被删除的编号之后不会被重新分配（例如删除 AM0003 后下一条仍是 AM0004）。
export function applyRowDeleteToRecords(rawRecords, codeIndex) {
  if (typeof codeIndex !== 'string' || !CODE_INDEX_PATTERN.test(codeIndex)) {
    throw new Error('要删除的纪要编码索引无效。')
  }
  const chronicle = reconstructChronicle(rawRecords)
  const record = chronicle.records.find(item => item.data.rows.some(row => row.code_index === codeIndex))
  if (!record) throw new Error(`未找到编码索引为 ${codeIndex} 的纪要。`)
  const removed = record.data.rows.find(row => row.code_index === codeIndex)
  const nextRows = record.data.rows.filter(row => row.code_index !== codeIndex)
  let maxUsed = 0
  for (const row of nextRows) maxUsed = Math.max(maxUsed, Number(row.code_index.slice(2)))
  const nextCode = Math.max(record.data.nextCode ?? 1, Number(removed.code_index.slice(2)) + 1, maxUsed + 1)
  const data = validateDeltaData({ ...record.data, rows: nextRows, nextCode })
  const bytes = recordByteLength(data)
  if (bytes > MAX_TURN_RECORD_BYTES) {
    throw new Error(`删除后的纪要记录约 ${bytes} 字节，超过宿主单轮 64 KB 的存储上限。`)
  }
  return {
    record: { turn: record.turn, textVersion: record.textVersion, data: record.data },
    data,
    row: removed,
  }
}

// 编辑某一条纪要：定位到它所在的按轮记录，只改该记录，不动其它轮。
export function applyRowEditToRecords(rawRecords, codeIndex, patch, options = {}) {
  if (typeof codeIndex !== 'string' || !CODE_INDEX_PATTERN.test(codeIndex)) {
    throw new Error('要编辑的纪要编码索引无效。')
  }
  if (!isPlainObject(patch)) throw new Error('编辑内容无效。')
  if (Object.prototype.hasOwnProperty.call(patch, 'code_index') && patch.code_index !== codeIndex) {
    throw new Error('编码索引不能修改。')
  }
  const editableKeys = Array.isArray(options.columns) && options.columns.length
    ? options.columns.map(column => (typeof column === 'string' ? column : column?.key)).filter(key => key && key !== 'code_index')
    : FIELD_KEYS
  const allowed = editableKeys.filter(key => Object.prototype.hasOwnProperty.call(patch, key))
  if (allowed.length === 0) throw new Error('没有要修改的内容。')

  const chronicle = reconstructChronicle(rawRecords)
  const record = chronicle.records.find(item => item.data.rows.some(row => row.code_index === codeIndex))
  if (!record) throw new Error(`未找到编码索引为 ${codeIndex} 的纪要。`)

  const nextRows = record.data.rows.map(row => {
    if (row.code_index !== codeIndex) return row
    const merged = { ...row }
    for (const key of allowed) merged[key] = patch[key]
    return { ...validateRowFields(merged, { columns: options.columns, stored: Boolean(options.columns) }), code_index: row.code_index }
  })
  const data = validateDeltaData({ ...record.data, rows: nextRows })
  const bytes = recordByteLength(data)
  if (bytes > MAX_TURN_RECORD_BYTES) {
    throw new Error(`修改后的纪要记录约 ${bytes} 字节，超过宿主单轮 64 KB 的存储上限。`)
  }
  return {
    record: { turn: record.turn, textVersion: record.textVersion, data: record.data },
    data,
    row: nextRows.find(row => row.code_index === codeIndex),
  }
}

// 渲染给正文模型的纪要段落：最近至多 15 条（上游 classic 默认近期窗口），总长不超过宿主 8000 字上限。
export function renderChronicleSection(rows, { maxRows = RECENT_WINDOW_ROWS, maxChars = MAX_SECTION_CHARS, columns = null } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return ''
  const header = '【龙血玄黄·纪要表】\n以下为本局已生成的剧情纪要，按时间顺序排列：\n'
  const columnList = Array.isArray(columns) && columns.length ? columns : null
  const columnKeys = columnList ? columnList.map(column => column.key) : DEFAULT_CHRONICLE_COLUMN_ORDER
  const isDefaultOrder = DEFAULT_CHRONICLE_COLUMN_ORDER.every((key, index) => columnKeys[index] === key) && columnKeys.length === DEFAULT_CHRONICLE_COLUMN_ORDER.length
  const label = (key, fallback) => columnName(columnList, key, fallback)
  const renderRow = isDefaultOrder
    ? row => `- [${row.code_index}] ${row.time_span ?? ''}｜${label('location', '地点')}：${row.location ?? ''}｜${label('summary', '概览')}：${row.summary ?? ''}\n  ${label('chronicle_text', '纪要')}：${row.chronicle_text ?? ''}\n`
    : row => {
        const head = []
        const tail = []
        for (const column of columnList || []) {
          const value = key => String(row[key] ?? '').trim() || '—'
          if (column.key === 'code_index') head.push(`[${value(column.key)}]`)
          else if (column.key === 'chronicle_text') tail.push(`  ${column.name}：${value(column.key)}`)
          else head.push(`${column.name}：${value(column.key)}`)
        }
        return `- ${head.join('｜')}\n${tail.join('\n')}${tail.length ? '\n' : ''}`
      }
  const footerFor = omitted => omitted > 0 ? `（另有 ${omitted} 条更早的纪要未列出）\n` : ''
  const candidates = rows.slice(Math.max(0, rows.length - Math.max(1, maxRows)))
  const selected = []
  let bodyLength = 0
  for (let i = candidates.length - 1; i >= 0; i--) {
    const line = renderRow(candidates[i])
    const omitted = rows.length - (selected.length + 1)
    if (header.length + bodyLength + line.length + footerFor(omitted).length > maxChars) break
    selected.push(candidates[i])
    bodyLength += line.length
  }
  if (selected.length === 0) return ''
  selected.reverse()
  const text = header + selected.map(renderRow).join('') + footerFor(rows.length - selected.length)
  return text.trimEnd()
}

function promptCell(value) {
  if (value === undefined || value === null) return '（未填写）'
  if (typeof value === 'object') return JSON.stringify(value)
  const text = String(value).trim()
  return text || '（未填写）'
}

function renderPromptRecord(row, columns, { bracketCode = false } = {}) {
  return columns.map(column => {
    const value = promptCell(row?.[column.key])
    if (bracketCode && column.key === 'code_index') return `[${String(row?.[column.key] ?? '')}]`
    return `${column.name}：${value}`
  }).join('｜')
}

const PROMPT_TABLE_DEFAULTS = {
  chronicle: '纪要表', globalState: '全局数据表', protagonist: '主角信息表', options: '选项表',
  protagonistSkills: '主角技能表', inventory: '背包物品表', quests: '任务与事件表', importantCharacters: '重要角色表',
}

function tablePromptColumns(template, key) {
  return templateSheetColumns(template, key)
}

function isDefaultPromptColumns(columns, key) {
  const defaults = defaultColumnsForBuiltin(key)
  return columns.length === defaults.length && columns.every((column, index) => column.key === defaults[index].key && column.name === defaults[index].name)
}

function promptTableName(template, key) {
  const sheet = (template?.sheets || []).find(item => item && item.key === key)
  return (sheet && sheet.name) || PROMPT_TABLE_DEFAULTS[key] || key
}

// 人工整理时交给后台模型的工单，沿用上游默认纪要表的字段与口径，并附带经典大总结规则。
// template 提供时按模板列定义生成字段规则与提交格式；未提供时按各表默认列（与历史行为一致）。
export function buildSummaryPrompt({
  rows,
  bigSummaries = [],
  recentChronicleRows = RECENT_WINDOW_ROWS,
  storyTurns,
  fromTurn,
  toTurn,
  globalState,
  protagonist,
  options,
  protagonistSkills,
  inventory,
  quests,
  importantCharacters,
  customTables = [],
  customRows = {},
  dueKeys = null,
  template = null,
}) {
  const colsOf = key => tablePromptColumns(template, key)
  const canonicalOf = key => new Set((BUILTIN_BY_KEY[key]?.fields) || [])
  const extraColsOf = key => {
    const canonical = canonicalOf(key)
    return colsOf(key).filter(column => !canonical.has(column.key))
  }
  const customOf = key => Boolean(template) && !isDefaultPromptColumns(colsOf(key), key)
  const sheetNameOf = key => promptTableName(template, key)
  const activeOf = key => isBuiltinSheetActive(template, key)
  const existing = Array.isArray(rows) ? rows : []
  const existingSummaries = Array.isArray(bigSummaries) ? bigSummaries : []
  const windowRows = Number.isSafeInteger(recentChronicleRows) && recentChronicleRows >= 1 ? recentChronicleRows : RECENT_WINDOW_ROWS
  const previousSummaries = existingSummaries.length
    ? existingSummaries.map(row => `- [总结 ${row.row_id}] ${row.summary_text}`).join('\n')
    : '（尚无大总结。）'
  const chronicleCols = colsOf('chronicle')
  const visibleRowsText = existing.length
    ? (customOf('chronicle')
      ? existing.map(row => `- ${renderPromptRecord(row, chronicleCols, { bracketCode: true })}`).join('\n')
      : existing.map(row => `- [${row.code_index}] ${row.time_span}｜地点：${row.location}｜概览：${row.summary}\n  纪要正文：${row.chronicle_text}`).join('\n'))
    : (customOf('chronicle')
      ? '（现有纪要为空。）'
      : '（现有纪要为空；第一条编码索引由系统分配为 AM0001。）')
  const managedTime = globalState?.time_mode === 'managed'
  const previousGlobal = globalState
    ? (customOf('globalState')
      ? colsOf('globalState').map(column => `- ${column.name}：${promptCell(globalState[column.key])}`).join('\n')
      : [
        `- 当前地点：${globalState.current_location}`,
        `- 当前时间：${globalState.cur_time}`,
        `- 上轮场景时间：${globalState.prev_scene_time || '（无）'}`,
        `- 已经过的时间：${globalState.elapsed_time}`,
        ...(managedTime ? [`- 基线时间（代码计时，已固定）：${globalState.baseline_time}`] : []),
      ].join('\n'))
    : '（尚未建立全局状态；首次提交时请给出基线时间、开局地点与本轮经过时间。）'
  const previousProtagonist = protagonist
    ? (customOf('protagonist')
      ? colsOf('protagonist').map(column => `- ${column.name}：${promptCell(protagonist[column.key])}`).join('\n')
      : [
        `- 人物名称：${protagonist.char_name}`,
        `- 性别/年龄：${protagonist.gender_age || '（未填写）'}`,
        `- 外貌特征：${protagonist.appearance || '（未填写）'}`,
        `- 职业/身份：${protagonist.occupation || '（未填写）'}`,
        `- 过往经历：${protagonist.past_experience || '（未填写）'}`,
        `- 性格特点：${protagonist.personality || '（未填写）'}`,
      ].join('\n'))
    : '（尚未建立主角信息；首次提交请按正文与设定整理主角核心信息，人物名称必填。）'
  const previousOptions = options
    ? (customOf('options')
      ? colsOf('options').map(column => `- ${column.name}：${promptCell(options[column.key])}`).join('\n')
      : [
        `- 选项一：${options.option_1}`,
        `- 选项二：${options.option_2}`,
        `- 选项三：${options.option_3}`,
        `- 选项四：${options.option_4}`,
      ].join('\n'))
    : '（尚未生成选项。）'
  const previousSkills = protagonistSkills && Array.isArray(protagonistSkills.rows) && protagonistSkills.rows.length
    ? (customOf('protagonistSkills')
      ? protagonistSkills.rows.map(row => `- ${renderPromptRecord(row, colsOf('protagonistSkills'))}`).join('\n')
      : protagonistSkills.rows.map(row => `- ${row.skill_name}（${row.skill_type}）｜等级/阶段：${row.skill_level || '（无）'}｜效果：${row.effect_desc || '（无）'}`).join('\n'))
    : '（尚未记录主角技能；没有明确技能时不要编造，可提交空数组。）'
  const previousInventory = inventory && Array.isArray(inventory.rows) && inventory.rows.length
    ? (customOf('inventory')
      ? inventory.rows.map(row => `- ${renderPromptRecord(row, colsOf('inventory'))}`).join('\n')
      : inventory.rows.map(row => `- ${row.item_name} ×${row.quantity}｜${row.category || '未分类'}｜${row.description || '（无描述）'}`).join('\n'))
    : '（尚未记录背包物品；没有明确物品时不要编造，可提交空数组。）'
  const previousQuests = quests && Array.isArray(quests.rows) && quests.rows.length
    ? (customOf('quests')
      ? quests.rows.map(row => `- ${renderPromptRecord(row, colsOf('quests'))}`).join('\n')
      : quests.rows.map(row => `- [${row.quest_type}] ${row.quest_name}｜发布者：${row.issuer || '（无）'}｜进度：${row.current_progress || '（无）'}｜时限：${row.time_limit || '（无）'}`).join('\n'))
    : '（尚未记录任务与事件；没有明确任务或待办时不要编造，可提交空数组。）'
  const previousCharacters = importantCharacters && Array.isArray(importantCharacters.rows) && importantCharacters.rows.length
    ? (customOf('importantCharacters')
      ? importantCharacters.rows.map(row => `- ${renderPromptRecord(row, colsOf('importantCharacters'))}`).join('\n')
      : importantCharacters.rows.map(row => `- ${row.name}｜${row.gender_age || '（年龄未知）'}｜${row.brief_intro || '（无简介）'}｜离场：${row.is_absent}｜持有：${row.key_items || '（无）'}`).join('\n'))
    : '（尚未记录重要角色；没有明确重要角色时不要编造，可提交空数组。）'
  const story = storyTurns.map(item => {
    const input = String(item.input ?? '').trim()
    const text = String(item.text ?? '').trim()
    return `【第 ${item.turn} 轮】\n玩家输入：${input || '（无）'}\n正文：\n${text}`
  }).join('\n\n')
  const dueNote = Array.isArray(dueKeys) && dueKeys.length > 0
    ? `\n本次只更新以下表：${dueKeys.map(key => (BUILTIN_NAMES[key] || customTables.find(def => def.key === key)?.name || key)).join('、')}。其余表不要提交（提交也会被忽略），沿用已有内容。\n`
    : ''
  const customSection = Array.isArray(customTables) && customTables.length
    ? [
        '',
        '自定义表（模板定义，提交到 custom_tables 对象；每个表提交完整的最新行数组，每行保留原有 __rowId，新行可省略 __rowId 由系统分配；列只使用下列字段，值均为文本）：',
        ...customTables.flatMap(def => {
          const oldRows = Array.isArray(customRows?.[def.key]?.rows) ? customRows[def.key].rows : []
          const columns = def.columns.map(column => `${column.name}(${column.key})`).join('、')
          const rowsText = oldRows.length
            ? oldRows.map(row => Object.fromEntries([['__rowId', row.__rowId || ''], ...def.columns.map(column => [column.key, row[column.key] ?? ''])])).map(row => JSON.stringify(row)).join('\n')
            : '（尚无数据）'
          return [`表 ${def.key}「${def.name}」：列 ${columns}。已有行（供衔接）：`, rowsText]
        }),
      ].join('\n')
    : ''
  const elapsedRule = '- elapsed_time 经过的时间：每次整理 global_state 都必须提交，写本批新增剧情从上一状态到本批末尾净向前推进的精确时长；只允许按“天→小时→分”顺序紧连无空格的整数与单位，如“0分”“25分”“3小时20分”“1天2小时30分”；不要取整、不要写“约/左右/半月/几个月/年/负数/秒”，没有时间流逝写“0分”。'
  const globalGuidance = !globalState
    ? [
        '- current_location 当前地点：必填，只写主角当前所在的本级场景名，不拼上级前缀',
        elapsedRule,
        '- 本轮是首次建立时间状态：global_state 还必须提交 baseline_time（本批新增剧情开始前的基线时间，格式 YYYY-MM-DD HH:MM，沿用故事自身纪年数字）。插件按公历式月份长度与闰年规则计算时间。',
        '- 不要提交 cur_time 或 prev_scene_time，它们由插件根据基线、上轮时间与经过时间计算；之后每轮只需提交 current_location 与 elapsed_time，不要修改基线。',
      ].join('\n')
    : managedTime
      ? [
          '- current_location 当前地点：必填，只写主角当前所在的本级场景名，不拼上级前缀；没有变化时沿用已有值',
          elapsedRule,
          `- 已启用代码计时，基线时间固定为 ${globalState.baseline_time}。本轮 global_state 必填，且只需提交 current_location 与 elapsed_time；不要提交或修改 baseline_time、cur_time、prev_scene_time，也不要省略 elapsed_time。`,
        ].join('\n')
      : [
          '- current_location 当前地点：必填，只写主角当前所在的本级场景名，不拼上级前缀；没有变化时沿用已有值',
          elapsedRule,
          `- 当前仍是旧版时间状态。本轮 global_state 请按新方式提交 current_location 与 elapsed_time，不要提交 cur_time、prev_scene_time 或 baseline_time；插件将以现有当前时间 ${globalState.cur_time} 作为基线/上一轮时间并启用代码计时。`,
        ].join('\n')

  const nameOf = (key, field, fallback) => {
    const column = colsOf(key).find(item => item.key === field)
    return column?.name || fallback
  }
  const optionalExtraLine = (key, limit = 500) => extraColsOf(key).map(column => `- ${column.key} ${column.name}：可留空文本，不超过 ${limit} 字，有内容时按剧情更新。`)

  const chronicleFieldLines = !activeOf('chronicle') ? [] : customOf('chronicle')
    ? [
        '纪要表字段：',
        ...(chronicleCols.some(column => column.key === 'time_span') ? [`- time_span ${nameOf('chronicle', 'time_span', '时间跨度')}：格式为 YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM（年份按故事自己的纪年写四位，不换算成现实公历）`] : []),
        ...(chronicleCols.some(column => column.key === 'location') ? [`- location ${nameOf('chronicle', 'location', '地点')}：由大到小简明描述`] : []),
        ...(chronicleCols.some(column => column.key === 'chronicle_text') ? [`- chronicle_text ${nameOf('chronicle', 'chronicle_text', '纪要正文')}：240–480 字；以第三人称中立客观记录正文明确发生的事实；去掉修辞、对话与主观评论；开放收尾，禁止总结升华或过度解读`] : []),
        ...(chronicleCols.some(column => column.key === 'summary') ? [`- summary ${nameOf('chronicle', 'summary', '概览')}：不超过 30 字，用一句话概括本轮核心事件`] : []),
        ...(chronicleCols.some(column => column.key === 'code_index') ? [`- code_index ${nameOf('chronicle', 'code_index', '编码索引')}：由系统按已有编号递增分配（AM0001 起），你不需要填写`] : []),
        ...optionalExtraLine('chronicle'),
      ]
    : [
        '纪要表字段（全部必填）：',
        '- time_span 时间跨度：格式为 YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM（年份按故事自己的纪年写四位，不换算成现实公历）',
        '- location 地点：由大到小简明描述',
        '- chronicle_text 纪要正文：240–480 字；以第三人称中立客观记录正文明确发生的事实；去掉修辞、对话与主观评论；开放收尾，禁止总结升华或过度解读',
        '- summary 概览：不超过 30 字，用一句话概括本轮核心事件',
        '- code_index 编码索引：由系统按已有编号递增分配（AM0001 起），你不需要填写',
      ]
  const timeRulesLines = activeOf('chronicle') && chronicleCols.some(column => column.key === 'time_span')
    ? [
        '时间规则（必须遵守）：',
        '- 时间跨度必须取自主角、正文、人物卡或上下文中实际给出的时间线，不得用现实公历日期或随意占位。',
        '- 正文若使用虚构纪年（例如“甲龙历407年10月20日”“帝国历123年”等），保留原纪年的年、月、日数字并把四位年补零，例如甲龙历407年10月20日写成 0407-10-20；严禁改写成 2024、2026 等现实年份。',
        '- 正文只给日期、没有具体时刻时，可用该日的 00:00 ~ 23:59；正文给了时刻就按原文时刻，存在时间推进时让结束时间晚于开始时间。',
        '- 只有正文完全没有日期时，才根据紧邻上下文合理推定并保持与已有纪要的先后顺序；不要填 2024-01-01 之类的默认占位日期。',
      ]
    : []

  const globalSectionLines = !activeOf('globalState') ? [] : customOf('globalState')
    ? (() => {
        const cols = colsOf('globalState')
        const has = key => cols.some(column => column.key === key)
        const lines = [
          `全局数据表（模板表名「${sheetNameOf('globalState')}」，与纪要同时维护，始终只有一行，提交在同一个工具参数的 global_state 中）：`,
        ]
        if (has('current_location')) lines.push(`- current_location ${nameOf('globalState', 'current_location', '当前地点')}：必填，只写主角当前所在的本级场景名，不拼上级前缀；没有变化时沿用已有值`)
        if (has('elapsed_time')) lines.push(elapsedRule.replace('elapsed_time 经过的时间', `elapsed_time ${nameOf('globalState', 'elapsed_time', '经过的时间')}`))
        if (!globalState) {
          if (has('baseline_time')) lines.push(`- 本轮是首次建立时间状态：global_state 还必须提交 baseline_time ${nameOf('globalState', 'baseline_time', '基线时间')}（本批新增剧情开始前的基线时间，格式 YYYY-MM-DD HH:MM，沿用故事自身纪年数字）。`)
          if (has('cur_time') || has('prev_scene_time') || has('time_mode')) lines.push('- cur_time、prev_scene_time、time_mode 等时间状态由插件计算；如果模板保留了这些列，也不用提交它们。')
        } else if (managedTime) {
          if (has('baseline_time')) lines.push(`- 已启用代码计时，基线时间固定为 ${globalState.baseline_time}，不用提交或修改 baseline_time；不要提交 cur_time、prev_scene_time。`)
        } else {
          lines.push(`- 当前仍是旧版时间状态，插件将以现有当前时间 ${globalState.cur_time} 作为基线并启用代码计时；不要提交 cur_time、prev_scene_time。`)
        }
        lines.push(...optionalExtraLine('globalState'))
        lines.push('- 已有全局状态（供衔接）：', previousGlobal)
        return lines
      })()
    : [
        '全局数据表（与纪要同时维护，始终只有一行，提交在同一个工具参数的 global_state 中）：',
        globalGuidance,
        '- 已有全局状态（供衔接）：',
        previousGlobal,
      ]

  const protagonistSectionLines = !activeOf('protagonist') ? [] : customOf('protagonist')
    ? (() => {
        const cols = colsOf('protagonist')
        const has = key => cols.some(column => column.key === key)
        const lines = [`主角信息表（模板表名「${sheetNameOf('protagonist')}」，与纪要同时维护，始终只有一行，提交在同一个工具参数的 protagonist 中）：`]
        if (has('char_name')) lines.push(`- char_name ${nameOf('protagonist', 'char_name', '人物名称')}：必填，不超过 80 字`)
        if (has('gender_age')) lines.push(`- gender_age ${nameOf('protagonist', 'gender_age', '性别/年龄')}：性别与年龄；有年龄锚点时年龄由代码计算`)
        if (has('appearance')) lines.push(`- appearance ${nameOf('protagonist', 'appearance', '外貌特征')}：客观简明，不超过 500 字`)
        if (has('occupation')) lines.push(`- occupation ${nameOf('protagonist', 'occupation', '职业/身份')}：不超过 80 字`)
        if (has('past_experience')) lines.push(`- past_experience ${nameOf('protagonist', 'past_experience', '过往经历')}：不超过 300 字，随剧情增量更新，超出时压缩`)
        if (has('personality')) lines.push(`- personality ${nameOf('protagonist', 'personality', '性格特点')}：不超过 500 字`)
        if (has('gender')) lines.push(`- gender ${nameOf('protagonist', 'gender', '性别')}：可选纯性别词，如“男”“女”`)
        if (has('age_anchor')) lines.push(`- age_anchor ${nameOf('protagonist', 'age_anchor', '年龄锚点')}：可选对象，规则同默认模板；有锚点时请同时提供 gender，此后年龄由代码按当前时间计算；已有锚点可省略`)
        lines.push(...optionalExtraLine('protagonist'))
        lines.push('- 没有变化时沿用已有值；首次整理时按正文与设定填写，不确定的字段可留空字符串，不要编造。已有主角信息（供衔接）：', previousProtagonist)
        return lines
      })()
    : [
        '主角信息表（与纪要同时维护，始终只有一行，提交在同一个工具参数的 protagonist 中）：',
        '- char_name 人物名称：必填，不超过 80 字',
        '- gender_age 性别/年龄；appearance 外貌特征（客观简明）；occupation 职业/身份；personality 性格特点',
        '- gender 性别（可选纯性别词，如“男”“女”）；age_anchor 年龄锚点（可选对象）：kind="birth" 时填 time（明确出生时刻 YYYY-MM-DD HH:MM）；kind="age" 时填 time（该年龄对应的故事时刻）、value（非负整数）、unit（岁/个月/天）、approximate（是否约数，布尔）。有锚点时请同时提供 gender；此后年龄由代码按当前时间计算并覆盖 gender_age 的年龄部分。已有锚点可省略（插件沿用上一轮），新锚点须写清对应时刻，不要每轮把旧年龄原样当作新锚点。',
        '- past_experience 过往经历：不超过 300 字，随剧情增量更新，超出时压缩',
        '- 没有变化时沿用已有值；首次整理时按正文与设定填写，不确定的字段可留空字符串，不要编造。已有主角信息（供衔接）：',
        previousProtagonist,
      ]

  const optionRuleText = {
    option_1: '策略、调查或推进主线',
    option_2: '中立、谨慎或观察试探',
    option_3: '善意、协助、保护或安抚',
    option_4: '亲密/情感推进或高张力特别行动，严格贴合当前剧情氛围与尺度，不生硬强塞',
  }
  const optionsSectionLines = !activeOf('options') ? [] : customOf('options')
    ? (() => {
        const cols = colsOf('options')
        const lines = [`选项表（模板表名「${sheetNameOf('options')}」，始终只有一行，提交在同一个工具参数的 options 中，每次整理都按最新剧情重新生成）：`]
        for (const key of ['option_1', 'option_2', 'option_3', 'option_4']) {
          const column = cols.find(item => item.key === key)
          if (column) lines.push(`- ${key} ${column.name}：${optionRuleText[key]}；1–120 字、使用第三人称，不得代替主角发言，紧扣当前剧情且彼此不重复`)
        }
        lines.push(...optionalExtraLine('options'))
        lines.push('- 已有选项（上一轮生成，仅供参考）：', previousOptions)
        return lines
      })()
    : [
        '选项表（主角下一轮可采取的四个行动选项，始终只有一行，提交在同一个工具参数的 options 中，每次整理都按最新剧情重新生成）：',
        '- option_1 选项一：策略、调查或推进主线',
        '- option_2 选项二：中立、谨慎或观察试探',
        '- option_3 选项三：善意、协助、保护或安抚',
        '- option_4 选项四：亲密/情感推进或高张力特别行动，严格贴合当前剧情氛围与尺度，不生硬强塞',
        '- 四个选项均为 1–120 字、使用第三人称（如“主角尝试…”），不得代替主角发言，紧扣当前剧情且彼此不重复。已有选项（上一轮生成，仅供参考）：',
        previousOptions,
      ]

  const rowsSectionLines = (key, toolName, title, defaultText, previous, ruleTexts, extraLimit) => {
    if (!customOf(key)) return null
    const cols = colsOf(key)
    const lines = [`${sheetNameOf(key)}（多行，提交完整的最新列表到工具参数 ${toolName}；每项可包含 ${cols.map(column => `${column.name}(${column.key})`).join('、')}）：`]
    for (const column of cols) {
      if (ruleTexts[column.key]) lines.push(`- ${column.key} ${column.name}：${ruleTexts[column.key]}`)
    }
    lines.push(...optionalExtraLine(key, extraLimit))
    lines.push(`- 最多 ${defaultText}。没有明确内容时不要编造，可提交空数组；如果已有内容且本段没有变化，也要原样提交完整列表。已有记录（上一轮记录，供参考）：`, previous)
    return lines
  }

  const skillsSectionLines = !activeOf('protagonistSkills') ? [] : (rowsSectionLines('protagonistSkills', 'protagonist_skills', '主角技能表', 100, previousSkills, {
    skill_name: '必填、唯一不可重名，不超过 80 字',
    skill_type: '必填，只能是“主动”或“被动”',
    skill_level: '等级/阶段（如“入门”“熟练”“精通”或等级标识），可留空，不超过 80 字',
    effect_desc: '效果描述，简明写当前阶段效果，可留空，不超过 500 字',
  }) || [
    '主角技能表（多行，提交完整的最新列表到工具参数 protagonist_skills；数组每项包含 skill_name、skill_type、skill_level、effect_desc）：',
    '- skill_name 技能名称：必填，唯一不可重名；skill_type 技能类型：只能是“主动”或“被动”',
    '- skill_level 等级/阶段（如“入门”“熟练”“精通”或等级标识）与 effect_desc 效果描述（简明写当前阶段效果）可留空',
    '- 主角习得新技能或专长时新增；已有技能熟练度、阶段或效果变化时更新对应项；技能因剧情失去或被替换时移除；按本段新剧情维护完整列表，不要遗漏仍有效的已有技能。',
    '- 最多 100 项。没有技能时提交空数组；如果已有技能且本段没有变化，也要原样提交完整列表，不要编造未出现的技能。已有技能（上一轮记录，供参考）：',
    previousSkills,
  ])

  const inventorySectionLines = !activeOf('inventory') ? [] : (rowsSectionLines('inventory', 'inventory', '背包物品表', 200, previousInventory, {
    item_name: '必填、唯一不可重名，不超过 80 字',
    quantity: '必填正整数（不带单位）',
    description: '描述/效果（功能、状态或来源说明），可留空，不超过 500 字',
    category: '类别（如“装备”“工具”“消耗品”“关键物品”），可留空，不超过 40 字',
  }) || [
    '背包物品表（多行，提交完整的最新列表到工具参数 inventory；数组每项包含 item_name、quantity、description、category）：',
    '- 记录主角持有的重要道具、消耗品、装备及关键任务物品；日常随身小物不重复记录',
    '- item_name 物品名称：必填、唯一不可重名；quantity 数量：必填正整数（不带单位）；description 描述/效果（功能、状态或来源说明，≤500 字）与 category 类别（如“装备”“工具”“消耗品”“关键物品”，≤40 字）可留空',
    '- 主角获得新重要物品时新增；已有物品数量或状态变化时按 item_name 更新对应项；物品耗尽、丢弃或损毁时移除；按本段新剧情维护完整列表，不要遗漏仍持有的已有物品。',
    '- 最多 200 项。没有明确物品时不要编造，可提交空数组；如果已有物品且本段没有变化，也要原样提交完整列表。已有物品（上一轮记录，供参考）：',
    previousInventory,
  ])

  const questsSectionLines = !activeOf('quests') ? [] : (rowsSectionLines('quests', 'quests', '任务与事件表', 100, previousQuests, {
    quest_name: '必填、唯一不可重名，不超过 80 字',
    quest_type: '必填，只能是“主线任务”或“支线任务”',
    issuer: '发布者（委托人、势力或“自发”），可留空，不超过 80 字',
    detail_desc: '详细描述（目标与要求），可留空，不超过 1000 字',
    current_progress: '当前进度，可留空，不超过 500 字',
    time_limit: '任务时限，可留空，不超过 80 字',
    reward: '奖励，可留空，不超过 200 字',
    penalty: '惩罚，可留空，不超过 200 字',
  }) || [
    '任务与事件表（多行，提交完整的最新列表到工具参数 quests；数组每项包含 quest_name、quest_type、issuer、detail_desc、current_progress、time_limit、reward、penalty）：',
    '- 只记录当前进行中的主线、支线任务或明确待办事件；剧情交代的重要约定与待办也可录入',
    '- quest_name 任务名称：必填、唯一不可重名；quest_type 类型：只能是“主线任务”或“支线任务”',
    '- issuer 发布者（委托人、势力或“自发”）；detail_desc 详细描述（目标与要求，≤1000 字）；current_progress 当前进度（≤500 字）；time_limit 任务时限、reward 奖励、penalty 惩罚（无明确内容时留空字符串，时限与奖惩 ≤200 字）',
    '- 主角接取或触发新任务时新增；取得关键进展或时限变化时按 quest_name 更新 current_progress 等字段；任务完成、失败或取消时按 quest_name 移除；按本段新剧情维护完整列表，不要遗漏仍在进行的任务。',
    '- 最多 100 项。没有明确任务时不要编造，可提交空数组；如果已有任务且本段没有变化，也要原样提交完整列表。已有任务（上一轮记录，供参考）：',
    previousQuests,
  ])

  const charactersSectionLines = !activeOf('importantCharacters') ? [] : (rowsSectionLines('importantCharacters', 'important_characters', '重要角色表', 100, previousCharacters, {
    name: '必填、唯一不可重名；若角色死亡须在姓名旁标注“（已死亡）”，不超过 80 字',
    is_absent: '必填，只能是“是”或“否”（未离场填“否”，离场/死亡填“是”）',
    gender_age: '性别/年龄，有年龄锚点时由代码计算',
    brief_intro: '一句话介绍，不超过 15 字，仅写客观身份或事实，不含性格标签',
    appearance: '外貌特征，客观描写外貌与当前着装，不超过 500 字',
    key_items: '持有的重要物品（分号分隔），无则留空，不超过 300 字',
    past_experience: '过往经历，不超过 300 字，随剧情增量更新，超出时压缩',
    gender: '可选纯性别词，如“男”“女”，不超过 40 字',
    age_anchor: '可选对象，规则同主角信息表；有年龄锚点时请同时提供 gender，年龄由代码计算，不要每轮凭旧值手改 gender_age',
  }) || [
    '重要角色表（多行，提交完整的最新列表到工具参数 important_characters；数组每项包含 name、gender_age、brief_intro、appearance、key_items、is_absent、past_experience）：',
    '- 记录对剧情产生作用的关键角色及其动态状态；重要角色指与主角有实质互动、影响剧情走向或明确被托付/通缉/关注的人物，不要记录路人或只出现一次的背景人物',
    '- name 姓名：必填、唯一不可与已有角色重名；若角色死亡须在姓名旁标注“（已死亡）”；gender_age 性别/年龄；appearance 外貌特征（客观描写外貌与当前着装）',
    '- brief_intro 一句话介绍：≤15 字，仅写客观身份或事实，不含性格标签；key_items 持有的重要物品（分号分隔，无则留空）；past_experience 过往经历（≤300 字，随剧情增量更新，超出时压缩）',
    '- is_absent 是否离场：只能是“是”或“否”（未离场填“否”，离场/死亡填“是”）',
    '- 每项可选 gender 与 age_anchor，规则同主角信息表：有年龄锚点时请同时提供 gender，kind=birth 填出生时刻；kind=age 填该年龄对应时刻、数值、单位与是否约数；已有锚点可省略由插件沿用，年龄由代码计算，不要每轮凭旧值手改 gender_age。',
    '- 开局或新重要角色登场时新增；已有角色状态、持有物或经历变化时按 name 更新对应项；不得删除已有角色（角色死亡只更新标注与 is_absent）；按本段新剧情维护完整列表，不要遗漏仍在表内的角色。',
    '- 最多 100 项。没有重要角色时不要编造，可提交空数组；如果已有角色且本段没有变化，也要原样提交完整列表。已有角色（上一轮记录，供参考）：',
    previousCharacters,
  ])

  return [
    (() => {
      const activeKeys = ['chronicle', 'globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters'].filter(activeOf)
      const activeText = activeKeys.length
        ? `本次只维护模板里的这些表：${activeKeys.map(key => `「${sheetNameOf(key)}」`).join('')}，以及模板里的自定义表；不要续写剧情。`
        : '模板里当前没有启用任何内置表；如果模板里有自定义表，只维护这些自定义表，不要续写剧情。'
      return `你是《龙血玄黄·数据库》的表格整理助手。${activeText}`
    })(),
    '',
    activeOf('chronicle')
      ? '任务：根据下面的新剧情和已有纪要，补写本次新增的纪要记录。只整理新剧情，不重复已有纪要。'
      : '任务：根据下面的新剧情，整理模板里到期的表。只整理新剧情，不重复已有记录。',
    '',
    ...chronicleFieldLines,
    ...(timeRulesLines.length ? ['', ...timeRulesLines] : []),
    '',
    ...globalSectionLines,
    '',
    ...protagonistSectionLines,
    '',
    ...optionsSectionLines,
    '',
    ...skillsSectionLines,
    '',
    ...inventorySectionLines,
    '',
    ...questsSectionLines,
    '',
    ...charactersSectionLines,
    '',
    ...(activeOf('chronicle') ? [
      '写入规则：只新增纪要，不修改、不删除已有纪要。每轮交互结束后通常新增一条；一次整理多轮时，可以把同一连续事件整合为一条，也可以按事件拆成多条；按时间顺序排列。',
      '',
      '经典大总结规则（与纪要同时核对，但不能修改或删除已有大总结）：',
      `- 当前可见纪要共 ${existing.length} 条，近期窗口阈值是 ${windowRows} 条。只有在当前可见纪要条数已达到或超过 ${windowRows} 条时，本轮才允许在工具参数 big_summary 中额外提交一条新的阶段大总结；少于该条数时不要提交 big_summary。`,
      '- 新大总结必须完整归纳本次整理前已经可见的全部纪要（见下方“已有可见纪要”完整列表），并与已有大总结在时间、因果与状态上衔接；只依据已有纪要概括关键人物、地点、事件、关系、物品与伏笔，不得编造。',
      '- big_summary 只写大总结正文纯文本，不写标题、表格、字段名或解释；不设字数上限，但应连贯、紧凑、高信息密度。你没写或不允许写时本轮不新增大总结。',
      '- 大总结新增后插件会自动把本次整理前已可见的纪要标为已归纳；本轮在 rows 中新增的纪要仍保持可见。你无需提交隐藏列表。',
      '- 已有大总结（只读，供衔接）：',
      previousSummaries,
      '',
    ] : []),
    (() => {
      const labels = { chronicle: '本次新增的纪要（rows）', globalState: '本次更新后的全局状态（global_state）', protagonist: '主角信息（protagonist）', options: '下一步选项（options）', protagonistSkills: '主角技能列表（protagonist_skills）', inventory: '背包物品列表（inventory）', quests: '任务事件列表（quests）', importantCharacters: '重要角色列表（important_characters）' }
      const activeKeys = Object.keys(labels).filter(activeOf)
      const listText = activeKeys.map(key => labels[key]).join('、')
      return `提交方式：必须调用 chronicle_submit 工具一次提交${listText || '到期的表'}${activeOf('chronicle') ? '，并按上方规则可选提交 big_summary' : ''}。首次整理或重置数据库后没有旧表快照时，本次启用的内置表必须全部显式提交；没有内容的数组提交空数组 []，对象字段按必填项填写，不能省略或传 null，漏交会被校验拒绝并需重新提交。只有已有旧快照的表，本轮才可省略以沿用上一份。如果工具返回校验错误，按错误修正后重新调用；不要在回复文本里代替工具提交。`
    })(),
    dueNote,
    '',
    ...(activeOf('chronicle') ? [`已有可见纪要（完整列表，按时间顺序；仅用于衔接，不要重复；新大总结必须完整归纳全部可见纪要）：\n${visibleRowsText}`, ''] : []),
    `本次新增剧情（起始第 ${fromTurn} 轮，结束第 ${toTurn} 轮；当前可见轮次的编号可能不连续，以每段标号为准）：\n${story}`,
    customSection,
  ].join('\n')
}

export const SUMMARY_TOOL_NAME = 'chronicle_submit'

const BUILTIN_NAMES = {
  chronicle: '纪要表', globalState: '全局数据表', protagonist: '主角信息表', options: '选项表',
  protagonistSkills: '主角技能表', inventory: '背包物品表', quests: '任务与事件表', importantCharacters: '重要角色表',
}

const PROPERTY_KEYS = {
  chronicle: 'rows', globalState: 'global_state', protagonist: 'protagonist', options: 'options',
  protagonistSkills: 'protagonist_skills', inventory: 'inventory', quests: 'quests', importantCharacters: 'important_characters',
}

function buildTemplateSchemaProperties(template, ageAnchorSchema) {
  const cols = key => templateSheetColumns(template, key)
  const has = (colsList, key) => colsList.some(column => column.key === key)
  const extraProps = (key, colsList) => {
    const canonical = new Set((BUILTIN_BY_KEY[key]?.fields) || [])
    return Object.fromEntries(colsList.filter(column => !canonical.has(column.key)).map(column => [column.key, { type: 'string' }]))
  }

  const chronicleCols = cols('chronicle')
  const rowsProps = {
    ...Object.fromEntries(['time_span', 'location', 'chronicle_text', 'summary'].filter(key => has(chronicleCols, key)).map(key => [key, { type: 'string' }])),
    ...extraProps('chronicle', chronicleCols),
  }
  const rowsRequired = ['time_span', 'location', 'chronicle_text', 'summary'].filter(key => has(chronicleCols, key))

  const globalCols = cols('globalState')
  const globalState = {
    type: 'object',
    properties: {
      ...Object.fromEntries(['current_location', 'baseline_time', 'elapsed_time'].filter(key => has(globalCols, key)).map(key => [key, { type: 'string' }])),
      ...extraProps('globalState', globalCols),
    },
    required: ['current_location', 'elapsed_time'].filter(key => has(globalCols, key)),
  }

  const protagonistCols = cols('protagonist')
  const protagonistProps = {}
  for (const key of ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality', 'gender']) {
    if (has(protagonistCols, key)) protagonistProps[key] = { type: 'string' }
  }
  if (has(protagonistCols, 'age_anchor')) protagonistProps.age_anchor = ageAnchorSchema
  Object.assign(protagonistProps, extraProps('protagonist', protagonistCols))
  const protagonist = {
    type: 'object',
    properties: protagonistProps,
    required: ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality'].filter(key => has(protagonistCols, key)),
  }

  const optionCols = cols('options')
  const options = {
    type: 'object',
    properties: {
      ...Object.fromEntries(['option_1', 'option_2', 'option_3', 'option_4'].filter(key => has(optionCols, key)).map(key => [key, { type: 'string' }])),
      ...extraProps('options', optionCols),
    },
    required: ['option_1', 'option_2', 'option_3', 'option_4'].filter(key => has(optionCols, key)),
  }

  const rowSchema = (sheetKey, canonicalProps, requiredKeys) => {
    const sheetCols = cols(sheetKey)
    const properties = {}
    for (const [key, schema] of Object.entries(canonicalProps)) {
      if (has(sheetCols, key)) properties[key] = schema
    }
    Object.assign(properties, extraProps(sheetKey, sheetCols))
    return {
      type: 'array',
      items: {
        type: 'object',
        properties,
        required: requiredKeys.filter(key => has(sheetCols, key)),
      },
    }
  }

  return {
    rows: {
      type: 'array',
      items: {
        type: 'object',
        properties: rowsProps,
        required: rowsRequired,
      },
    },
    big_summary: {
      type: 'string',
      description: '仅当当前可见纪要条数达到近期窗口阈值时，可选追加一条阶段大总结纯文本；否则不要提交。',
    },
    global_state: globalState,
    protagonist,
    options,
    protagonist_skills: rowSchema('protagonistSkills', {
      skill_name: { type: 'string' },
      skill_type: { type: 'string', enum: ['主动', '被动'] },
      skill_level: { type: 'string' },
      effect_desc: { type: 'string' },
    }, ['skill_name', 'skill_type']),
    inventory: rowSchema('inventory', {
      item_name: { type: 'string' },
      quantity: { type: 'integer' },
      description: { type: 'string' },
      category: { type: 'string' },
    }, ['item_name', 'quantity']),
    quests: rowSchema('quests', {
      quest_name: { type: 'string' },
      quest_type: { type: 'string', enum: ['主线任务', '支线任务'] },
      issuer: { type: 'string' },
      detail_desc: { type: 'string' },
      current_progress: { type: 'string' },
      time_limit: { type: 'string' },
      reward: { type: 'string' },
      penalty: { type: 'string' },
    }, ['quest_name', 'quest_type']),
    important_characters: rowSchema('importantCharacters', {
      name: { type: 'string' },
      gender_age: { type: 'string' },
      brief_intro: { type: 'string' },
      appearance: { type: 'string' },
      key_items: { type: 'string' },
      is_absent: { type: 'string', enum: ['是', '否'] },
      past_experience: { type: 'string' },
      gender: { type: 'string' },
      age_anchor: ageAnchorSchema,
    }, ['name', 'is_absent']),
  }
}

export function buildSummaryToolSchema(customTables = [], dueKeys = null, template = null) {
  const ageAnchorSchema = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['birth', 'age'] },
      time: { type: 'string' },
      value: { type: 'integer' },
      unit: { type: 'string', enum: ['岁', '个月', '天'] },
      approximate: { type: 'boolean' },
    },
    required: ['kind', 'time'],
  }
  const properties = template ? buildTemplateSchemaProperties(template, ageAnchorSchema) : {
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            time_span: { type: 'string' },
            location: { type: 'string' },
            chronicle_text: { type: 'string' },
            summary: { type: 'string' },
          },
          required: ['time_span', 'location', 'chronicle_text', 'summary'],
        },
      },
      big_summary: {
        type: 'string',
        description: '仅当当前可见纪要条数达到近期窗口阈值时，可选追加一条阶段大总结纯文本；否则不要提交。',
      },
      global_state: {
        type: 'object',
        properties: {
          current_location: { type: 'string' },
          baseline_time: { type: 'string' },
          elapsed_time: { type: 'string' },
        },
        required: ['current_location', 'elapsed_time'],
      },
      protagonist: {
        type: 'object',
        properties: {
          char_name: { type: 'string' },
          gender_age: { type: 'string' },
          appearance: { type: 'string' },
          occupation: { type: 'string' },
          past_experience: { type: 'string' },
          personality: { type: 'string' },
          gender: { type: 'string' },
          age_anchor: ageAnchorSchema,
        },
        required: ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality'],
      },
      options: {
        type: 'object',
        properties: {
          option_1: { type: 'string' },
          option_2: { type: 'string' },
          option_3: { type: 'string' },
          option_4: { type: 'string' },
        },
        required: ['option_1', 'option_2', 'option_3', 'option_4'],
      },
      protagonist_skills: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            skill_name: { type: 'string' },
            skill_type: { type: 'string', enum: ['主动', '被动'] },
            skill_level: { type: 'string' },
            effect_desc: { type: 'string' },
          },
          required: ['skill_name', 'skill_type'],
        },
      },
      inventory: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            item_name: { type: 'string' },
            quantity: { type: 'integer' },
            description: { type: 'string' },
            category: { type: 'string' },
          },
          required: ['item_name', 'quantity'],
        },
      },
      quests: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            quest_name: { type: 'string' },
            quest_type: { type: 'string', enum: ['主线任务', '支线任务'] },
            issuer: { type: 'string' },
            detail_desc: { type: 'string' },
            current_progress: { type: 'string' },
            time_limit: { type: 'string' },
            reward: { type: 'string' },
            penalty: { type: 'string' },
          },
          required: ['quest_name', 'quest_type'],
        },
      },
      important_characters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            gender_age: { type: 'string' },
            brief_intro: { type: 'string' },
            appearance: { type: 'string' },
            key_items: { type: 'string' },
            is_absent: { type: 'string', enum: ['是', '否'] },
            past_experience: { type: 'string' },
            gender: { type: 'string' },
            age_anchor: ageAnchorSchema,
          },
          required: ['name', 'is_absent'],
        },
      },
  }
  if (template) {
    for (const [sheetKey, prop] of Object.entries(PROPERTY_KEYS)) {
      if (!isBuiltinSheetActive(template, sheetKey)) delete properties[prop]
    }
    if (!isBuiltinSheetActive(template, 'chronicle')) delete properties.big_summary
  }
  if (Array.isArray(customTables) && customTables.length) {
    properties.custom_tables = {
      type: 'object',
      description: '模板里的自定义表；每张表提交完整的最新行数组。',
      properties: Object.fromEntries(customTables.map(def => [def.key, {
        type: 'object',
        properties: {
          rows: {
            type: 'array',
            items: {
              type: 'object',
              properties: Object.fromEntries([[ '__rowId', { type: 'string' } ], ...def.columns.map(column => [column.key, { type: 'string' }])]),
            },
          },
        },
        required: ['rows'],
      }])),
    }
  }
  const baseRequired = ['rows', 'global_state', 'protagonist', 'options', 'protagonist_skills', 'inventory', 'quests', 'important_characters']
    .filter(prop => {
      if (!template) return true
      const sheetKey = Object.keys(PROPERTY_KEYS).find(key => PROPERTY_KEYS[key] === prop)
      return sheetKey ? isBuiltinSheetActive(template, sheetKey) : true
    })
  if (Array.isArray(dueKeys) && dueKeys.length > 0) {
    const allowed = new Set(['rows'])
    for (const [sheetKey, prop] of Object.entries(PROPERTY_KEYS)) {
      if (dueKeys.includes(sheetKey)) allowed.add(prop)
    }
    allowed.add('big_summary')
    if (properties.custom_tables) {
      allowed.add('custom_tables')
      const dueCustom = customTables.filter(def => dueKeys.includes(def.key))
      if (dueCustom.length > 0) {
        properties.custom_tables.properties = Object.fromEntries(Object.entries(properties.custom_tables.properties).filter(([key]) => dueCustom.some(def => def.key === key)))
      } else {
        delete properties.custom_tables
      }
    }
    for (const key of Object.keys(properties)) if (!allowed.has(key)) delete properties[key]
    return { type: 'object', properties, required: baseRequired.filter(key => key === 'rows' || dueKeys.some(sheetKey => PROPERTY_KEYS[sheetKey] === key)) }
  }
  return {
    type: 'object',
    properties,
    required: baseRequired,
  }
}
