// 记忆来源：从当前按轮快照收集原始记忆，并渲染为可装入提示词的原子块。
// 只负责「来源是什么样」；本轮取哪些由 memory/strategy.mjs 决定，拼段与冻结由 memory/view.mjs 决定。
import { defaultColumnsForBuiltin, templateSheetColumns } from '../templates.mjs'

export const TOGGLEABLE_TABLE_DEFS = Object.freeze([
  { key: 'globalState', label: '全局数据表' },
  { key: 'protagonist', label: '主角信息表' },
  { key: 'options', label: '选项表' },
  { key: 'protagonistSkills', label: '主角技能表' },
  { key: 'inventory', label: '背包物品表' },
  { key: 'quests', label: '任务与事件表' },
  { key: 'importantCharacters', label: '重要角色表' },
])

export const TOGGLEABLE_TABLE_KEYS = Object.freeze(TOGGLEABLE_TABLE_DEFS.map(def => def.key))

// 界面的完整清单：纪要表（含大总结）固定注入，其余七张可单独关闭。
export const INJECTION_TABLE_DEFS = Object.freeze([
  { key: 'chronicle', label: '纪要表与大总结', locked: true },
  ...TOGGLEABLE_TABLE_DEFS,
])

const DATA_TABLE_DEFS = {
  globalState: {
    name: '全局数据表',
    headers: ['主角当前所在地点', '当前时间', '上轮场景时间', '经过的时间'],
  },
  protagonist: {
    name: '主角信息表',
    headers: ['人物名称', '性别/年龄', '外貌特征', '职业/身份', '过往经历', '性格特点'],
  },
  options: {
    name: '选项表',
    headers: ['选项一', '选项二', '选项三', '选项四'],
  },
  protagonistSkills: {
    name: '主角技能表',
    headers: ['技能名称', '技能类型', '技能等级/阶段', '效果描述'],
  },
  inventory: {
    name: '背包物品表',
    headers: ['物品名称', '数量', '物品描述', '分类'],
  },
  quests: {
    name: '任务与事件表',
    headers: ['任务名称', '任务类型', '发布者', '详细描述', '当前进度', '任务时限', '奖励', '惩罚'],
  },
  importantCharacters: {
    name: '重要角色表',
    headers: ['姓名', '性别/年龄', '一句话介绍', '外貌特征', '持有的重要物品', '是否离场', '过往经历'],
  },
}
const DEFAULT_SHEET_BASE_NAMES = {
  globalState: '全局数据', protagonist: '主角', options: '选项', protagonistSkills: '主角技能',
  inventory: '背包物品', quests: '任务与事件', importantCharacters: '重要角色',
}

export function columnsAreDefault(key, columns) {
  const defaults = defaultColumnsForBuiltin(key)
  return columns.length === defaults.length && columns.every((column, index) => column.key === defaults[index].key && column.name === defaults[index].name)
}

const CHRONICLE_HEADERS = ['时间跨度', '地点', '纪要', '概览', '编码索引']
const BIG_SUMMARY_HEADERS = ['总结']
const TABLE_BLOCK_MAX_CHARS = 7600
// 大总结不在插件层限字数，但宿主 turnSection 单段上限 8000 字；单行正文按渲染后长度预切成安全小块。
const BIG_SUMMARY_CELL_BUDGET = 6500
const CHARACTER_INDEX_HEADERS = ['姓名', '一句话介绍']

export const DATA_BLOCK_OPEN = '<最新数据与记录>\n以下是在这个时间点，当前场景下剧情相关的最新数据与记录，你在进行剧情分析时必须以此最新的数据为准，以下数据与记录的优先级高于其他任何背景设定：'
export const DATA_BLOCK_CLOSE = '</最新数据与记录>'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cellText(value) {
  if (value === null || value === undefined) return ''
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function rowHasData(cells) {
  return cells.some(cell => cell !== null && cell !== undefined && String(cell).trim() !== '')
}

function rowToLine(cells) {
  return `| ${cells.map(cellText).join(' | ')} |`
}

export function buildRowTableBlocks(headers, rows, { title = '' } = {}) {
  const lines = rows
    .filter(rowHasData)
    .map(rowToLine)
  if (lines.length === 0) return []
  const renderHeader = continued => [
    title ? `# ${title}${continued ? '（续）' : ''}` : '',
    `| ${headers.map(cellText).join(' | ')} |`,
    `|${headers.map(() => '---').join('|')}|`,
  ].filter(Boolean).join('\n')
  const blocks = []
  let current = renderHeader(false)
  for (const line of lines) {
    if (current.length + 1 + line.length > TABLE_BLOCK_MAX_CHARS && current.length > renderHeader(false).length) {
      blocks.push(current)
      current = `${renderHeader(true)}\n${line}`
    } else {
      current += `\n${line}`
    }
  }
  blocks.push(current)
  return blocks
}

function injectionCell(key, row, column) {
  const value = row?.[column.key]
  if (column.key === 'time_mode' && value === 'managed') return '代码计时'
  if (column.key === 'age_anchor' && value && typeof value === 'object') {
    if (value.kind === 'birth') return `出生时刻 ${value.time || ''}`
    if (value.kind === 'age') return `${value.value ?? ''}${value.unit || ''}（对应 ${value.time || ''}）`
  }
  if (value === null || value === undefined) return ''
  return Array.isArray(value) ? value.join('、') : value
}

function dataTableRows(key, snapshot, columns = null) {
  if (!isPlainObject(snapshot)) return []
  if (Array.isArray(columns) && columns.length) {
    if (Array.isArray(snapshot.rows)) return snapshot.rows.map(row => columns.map(column => injectionCell(key, row, column)))
    return [columns.map(column => injectionCell(key, snapshot, column))]
  }
  if (key === 'globalState') {
    return [[
      snapshot.current_location,
      snapshot.cur_time,
      snapshot.prev_scene_time || '',
      snapshot.elapsed_time,
    ]]
  }
  if (key === 'protagonist') {
    return [[
      snapshot.char_name,
      snapshot.gender_age,
      snapshot.appearance,
      snapshot.occupation,
      snapshot.past_experience,
      snapshot.personality,
    ]]
  }
  if (key === 'options') {
    return [[snapshot.option_1, snapshot.option_2, snapshot.option_3, snapshot.option_4]]
  }
  const sourceRows = Array.isArray(snapshot.rows) ? snapshot.rows : []
  if (key === 'protagonistSkills') {
    return sourceRows.map(row => [row.skill_name, row.skill_type, row.skill_level, row.effect_desc])
  }
  if (key === 'inventory') {
    return sourceRows.map(row => [row.item_name, row.quantity, row.description, row.category])
  }
  if (key === 'quests') {
    return sourceRows.map(row => [
      row.quest_name, row.quest_type, row.issuer, row.detail_desc, row.current_progress,
      row.time_limit, row.reward, row.penalty,
    ])
  }
  if (key === 'importantCharacters') {
    return sourceRows.map(row => [
      row.name, row.gender_age, row.brief_intro, row.appearance, row.key_items,
      row.is_absent, row.past_experience,
    ])
  }
  return []
}

export function renderDataTableBlocks(key, snapshot, template = null) {
  const def = DATA_TABLE_DEFS[key]
  if (!def) return []
  if (template) {
    const columns = templateSheetColumns(template, key)
    const sheet = (template.sheets || []).find(item => item && item.key === key)
    const renamed = sheet?.name && sheet.name !== DEFAULT_SHEET_BASE_NAMES[key]
    const title = renamed ? (sheet.name.endsWith('表') ? sheet.name : `${sheet.name}表`) : def.name
    if (columns.length && !columnsAreDefault(key, columns)) {
      return buildRowTableBlocks(columns.map(column => column.name), dataTableRows(key, snapshot, columns), { title })
    }
    if (renamed) return buildRowTableBlocks(def.headers, dataTableRows(key, snapshot), { title })
  }
  return buildRowTableBlocks(def.headers, dataTableRows(key, snapshot), { title: def.name })
}

export function normalizeDisabledTables(input) {
  if (!Array.isArray(input)) return []
  const wanted = new Set(input.filter(key => typeof key === 'string'))
  return TOGGLEABLE_TABLE_KEYS.filter(key => wanted.has(key))
}

export function readDisabledTablesFromPluginData(pluginData, cardId) {
  if (typeof cardId !== 'string' || !cardId || !isPlainObject(pluginData)) return []
  const injection = isPlainObject(pluginData.injection) ? pluginData.injection : null
  const cards = injection && Array.isArray(injection.cards) ? injection.cards : []
  const entry = cards.find(item => isPlainObject(item) && item.cardId === cardId)
  return entry ? normalizeDisabledTables(entry.disabled) : []
}

// 返回新的插件根对象；保留其它根字段与其它人物卡的条目，不改原对象。
export function writeDisabledTablesToPluginData(pluginData, cardId, disabled) {
  if (typeof cardId !== 'string' || !cardId) throw new Error('缺少人物卡标识。')
  const root = isPlainObject(pluginData) ? { ...pluginData } : {}
  const oldInjection = isPlainObject(root.injection) ? root.injection : {}
  const cards = Array.isArray(oldInjection.cards)
    ? oldInjection.cards.filter(isPlainObject).map(item => ({ ...item, disabled: normalizeDisabledTables(item.disabled) }))
    : []
  const normalized = normalizeDisabledTables(disabled)
  const index = cards.findIndex(item => item.cardId === cardId)
  if (normalized.length === 0) {
    if (index >= 0) cards.splice(index, 1)
  } else if (index >= 0) {
    cards[index] = { ...cards[index], cardId, disabled: normalized }
  } else {
    cards.push({ cardId, disabled: normalized })
  }
  root.injection = { ...oldInjection, version: 1, cards }
  return root
}

export function injectionSettingsView(disabled, { available = true, reason = '' } = {}) {
  const off = new Set(normalizeDisabledTables(disabled))
  return {
    available,
    ...(reason ? { reason } : {}),
    tables: INJECTION_TABLE_DEFS.map(def => ({
      key: def.key,
      label: def.label,
      locked: def.locked === true,
      inject: def.locked === true ? true : !off.has(def.key),
    })),
  }
}

function includesKeyword(lowerText, keyword) {
  const raw = String(keyword ?? '').trim().toLowerCase()
  if (!raw || !lowerText) return false
  return lowerText.includes(raw)
}

export function findChronicleMatches(rows, scanText) {
  if (!Array.isArray(rows) || typeof scanText !== 'string' || !scanText) return []
  const lowerText = scanText.toLowerCase()
  return rows.filter(row => includesKeyword(lowerText, row?.code_index))
}

export function characterKeywords(name) {
  const raw = String(name ?? '').trim()
  if (!raw) return []
  const parts = raw.split(/[,，]/).map(part => part.trim()).filter(Boolean)
  const base = parts.length > 0 ? parts : [raw]
  const keys = []
  for (const part of base) {
    keys.push(part)
    const bracketMatch = part.match(/^([^（(]+)[（(]/)
    if (bracketMatch && bracketMatch[1].trim() && !keys.includes(bracketMatch[1].trim())) {
      keys.push(bracketMatch[1].trim())
    }
  }
  return keys
}

export function findCharacterMatches(rows, scanText) {
  if (!Array.isArray(rows) || typeof scanText !== 'string' || !scanText) return []
  const lowerText = scanText.toLowerCase()
  return rows.filter(row => characterKeywords(row?.name).some(key => includesKeyword(lowerText, key)))
}

function chronicleMemoryBlocks(rows, columns = null) {
  const customColumns = Array.isArray(columns) && columns.length ? columns : null
  const rowArrays = customColumns
    ? rows.map(row => customColumns.map(column => injectionCell('chronicle', row, column)))
    : rows.map(row => [
        row.time_span, row.location, row.chronicle_text, row.summary, row.code_index,
      ])
  const blocks = buildRowTableBlocks(customColumns ? customColumns.map(column => column.name) : CHRONICLE_HEADERS, rowArrays)
  if (blocks.length === 0) return []
  const wrapped = blocks.slice()
  wrapped[0] = `<记忆回溯>\n${wrapped[0]}`
  wrapped[wrapped.length - 1] = `${wrapped[wrapped.length - 1]}\n</记忆回溯>`
  return wrapped
}

export function chronicleBlocks(rows, template = null) {
  const chronicleColumns = template ? templateSheetColumns(template, 'chronicle') : null
  const customChronicleColumns = chronicleColumns && chronicleColumns.length && !columnsAreDefault('chronicle', chronicleColumns)
  return chronicleMemoryBlocks(rows, customChronicleColumns ? chronicleColumns : null)
}

function splitSummaryCell(text, budget = BIG_SUMMARY_CELL_BUDGET) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
  const chunks = []
  let current = ''
  let renderedLength = 0
  for (const char of normalized) {
    const size = char === '|' ? 2 : (char === '\n' ? 4 : char.length)
    if (current && renderedLength + size > budget) {
      chunks.push(current)
      current = ''
      renderedLength = 0
    }
    current += char
    renderedLength += size
  }
  if (current) chunks.push(current)
  return chunks
}

export function bigSummaryBlocks(rows) {
  const rowArrays = []
  for (const row of rows) {
    for (const chunk of splitSummaryCell(row?.summary_text)) rowArrays.push([chunk])
  }
  const blocks = buildRowTableBlocks(BIG_SUMMARY_HEADERS, rowArrays)
  if (blocks.length === 0) return []
  const wrapped = blocks.slice()
  wrapped[0] = `<大总结>\n${wrapped[0]}`
  wrapped[wrapped.length - 1] = `${wrapped[wrapped.length - 1]}\n</大总结>`
  return wrapped
}

export function characterHitBlocks(rows) {
  return buildRowTableBlocks(DATA_TABLE_DEFS.importantCharacters.headers, dataTableRows('importantCharacters', { rows }), { title: '重要角色表' })
}

export function characterIndexBlocks(rows, template = null) {
  const characterColumns = template ? templateSheetColumns(template, 'importantCharacters') : null
  const customCharacterColumns = characterColumns && characterColumns.length && !columnsAreDefault('importantCharacters', characterColumns)
  const nameColumn = characterColumns?.find(column => column.key === 'name')
  const introColumn = characterColumns?.find(column => column.key === 'brief_intro')
  const showIndex = !customCharacterColumns || Boolean(nameColumn)
  const indexRows = rows.map(row => [row.name, row.brief_intro])
  const indexHeaders = customCharacterColumns
    ? [nameColumn?.name || '姓名', ...(introColumn ? [introColumn.name] : [])]
    : CHARACTER_INDEX_HEADERS
  const indexBlocks = showIndex
    ? buildRowTableBlocks(indexHeaders, customCharacterColumns && !introColumn ? rows.map(row => [row.name]) : indexRows)
    : []
  if (indexBlocks.length === 0) return []
  const wrapped = indexBlocks.slice()
  wrapped[0] = `以下为已经登场过的角色：\n<已登场角色>\n${wrapped[0]}`
  wrapped[wrapped.length - 1] = `${wrapped[wrapped.length - 1]}\n</已登场角色>`
  return wrapped
}

// 从当前按轮快照收集原始来源：纪要保留全部行与隐藏标记，取哪些由策略决定。
export function collectMemorySources(snapshot = {}) {
  const tables = isPlainObject(snapshot) ? snapshot : {}
  const template = isPlainObject(tables?.template) ? tables.template : null
  return Object.freeze({
    template,
    tables,
    chronicle: {
      rows: Array.isArray(tables?.chronicle?.rows) ? tables.chronicle.rows : [],
      hiddenRowIds: Array.isArray(tables?.hiddenRowIds) ? tables.hiddenRowIds : [],
    },
    bigSummaries: Array.isArray(tables?.bigSummaries) ? tables.bigSummaries : [],
    characters: Object.freeze({
      rows: Array.isArray(tables?.importantCharacters?.rows) ? tables.importantCharacters.rows : [],
    }),
  })
}
