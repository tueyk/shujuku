// 记忆策略：决定本轮从来源里取哪些原子块、以什么顺序装入视图，并给出本策略的来源用量摘要。
// 目前只注册经典表格记忆策略；它的输出与拆分前完全一致，是后续多策略的基线。
import { isBuiltinSheetActive } from '../templates.mjs'
import {
  DATA_BLOCK_CLOSE,
  DATA_BLOCK_OPEN,
  DATA_TABLE_KEYS,
  bigSummaryBlocks,
  buildRowTableBlocks,
  characterHitBlocks,
  characterIndexBlocks,
  chronicleBlocks,
  countDataTableRows,
  findCharacterMatches,
  renderDataTableBlocks,
} from './sources.mjs'

// 经典表格记忆：六张最新表 + 自定义表常驻，当前未归纳纪要正文与大总结常驻，
// 重要角色常驻索引、明细按姓名关键词命中。这是既有行为，原样搬到这里。
function planClassic({ sources, disabled = [], scanText = '', budget } = {}) {
  // disabled 已由记忆视图归一化；budget（{ maxChars, maxSections }）预留给以后按预算取舍的策略，
  // 经典策略保持全量取用，预算只在视图打包阶段生效。
  const off = new Set(disabled)
  const { template, tables, chronicle, bigSummaries, characters } = sources
  const templateInactiveTables = template
    ? [...DATA_TABLE_KEYS, 'chronicle'].filter(key => !isBuiltinSheetActive(template, key))
    : []
  const blocks = []
  const dataBlocks = []
  const injectedTables = []
  const injectedTableRows = {}
  for (const key of DATA_TABLE_KEYS) {
    if (key === 'importantCharacters' || off.has(key)) continue
    if (template && !isBuiltinSheetActive(template, key)) continue
    const tableBlocks = renderDataTableBlocks(key, tables?.[key], template)
    if (tableBlocks.length > 0) {
      injectedTables.push(key)
      injectedTableRows[key] = countDataTableRows(key, tables?.[key], template)
    }
    dataBlocks.push(...tableBlocks)
  }
  const customSheets = (Array.isArray(tables?.template?.sheets) ? tables.template.sheets : [])
    .filter(sheet => sheet && sheet.builtin === false && !off.has(sheet.key))
  const injectedCustomTables = []
  const injectedCustomTableRows = {}
  for (const sheet of customSheets) {
    const rows = Array.isArray(tables?.customTables?.[sheet.key]?.rows) ? tables.customTables[sheet.key].rows : []
    const columns = Array.isArray(sheet.columns) ? sheet.columns : []
    const headers = columns.map(column => column.name)
    const tableRows = rows.map(row => columns.map(column => row?.[column.key] ?? ''))
    const sheetBlocks = buildRowTableBlocks(headers, tableRows, { title: `${sheet.name}表` })
    if (sheetBlocks.length > 0) {
      injectedCustomTables.push(sheet.name)
      injectedCustomTableRows[sheet.name] = rows.filter(row => columns.some(column => {
        const value = row?.[column.key] ?? ''
        return value !== null && value !== undefined && String(value).trim() !== ''
      })).length
    }
    dataBlocks.push(...sheetBlocks)
  }
  if (dataBlocks.length > 0) {
    const wrapped = dataBlocks.slice()
    wrapped[0] = `${DATA_BLOCK_OPEN}\n\n${wrapped[0]}`
    wrapped[wrapped.length - 1] = `${wrapped[wrapped.length - 1]}\n\n${DATA_BLOCK_CLOSE}`
    blocks.push(...wrapped)
  }

  // 经典策略：跳过已归纳纪要，其余未归纳纪要正文每轮整段常驻。
  const consolidated = new Set(Array.isArray(chronicle?.consolidatedRowIds) ? chronicle.consolidatedRowIds : [])
  const allChronicleRows = Array.isArray(chronicle?.rows) ? chronicle.rows : []
  const chronicleRows = allChronicleRows.filter(row => !consolidated.has(row?.code_index))
  const chronicleEnabled = !template || isBuiltinSheetActive(template, 'chronicle')
  // 只有纪要表本身启用时，「已归纳」才是经典的排除原因；表被模板移除时应归到模板停用。
  const excludedConsolidated = chronicleEnabled ? allChronicleRows.length - chronicleRows.length : 0
  if (chronicleRows.length > 0 && chronicleEnabled) {
    blocks.push(...chronicleBlocks(chronicleRows, template))
  }

  // 经典模式：大总结全部行固定常驻；它由插件独立保存与导出，不属于可关闭的七张数据表。
  const summaryRows = Array.isArray(bigSummaries) ? bigSummaries : []
  if (summaryRows.length > 0) blocks.push(...bigSummaryBlocks(summaryRows))

  const charactersOn = !off.has('importantCharacters') && (!template || isBuiltinSheetActive(template, 'importantCharacters'))
  const allCharacterRows = Array.isArray(characters?.rows) ? characters.rows : []
  const characterRows = charactersOn ? allCharacterRows : []
  let characterIndexInjected = false
  let characterIndexRows = 0
  if (charactersOn && characterRows.length > 0) {
    const indexBlocks = characterIndexBlocks(characterRows, template)
    characterIndexInjected = indexBlocks.length > 0
    if (characterIndexInjected) characterIndexRows = characterRows.length
    blocks.push(...indexBlocks)
  }

  let matchedCharacterNames = []
  if (characterRows.length > 0) {
    const characterMatches = findCharacterMatches(characterRows, scanText)
    matchedCharacterNames = characterMatches.map(row => row?.name).filter(name => typeof name === 'string' && name.trim() !== '')
    if (characterMatches.length > 0) {
      if (template) blocks.push(...renderDataTableBlocks('importantCharacters', { rows: characterMatches }, template))
      else blocks.push(...characterHitBlocks(characterMatches))
    }
  }

  const usage = {
    sources: {
      tables: { injected: injectedTables, rows: injectedTableRows },
      customTables: { injected: injectedCustomTables, rows: injectedCustomTableRows },
      chronicle: {
        total: allChronicleRows.length,
        injected: chronicleEnabled ? chronicleRows.length : 0,
        excludedConsolidated,
      },
      bigSummaries: { total: summaryRows.length, injected: summaryRows.length },
      characters: {
        total: allCharacterRows.length,
        indexInjected: characterIndexInjected,
        injectedRows: characterIndexRows,
        matched: matchedCharacterNames,
      },
    },
    policy: {
      consolidatedChronicleRows: excludedConsolidated,
      disabledTables: [...off],
      templateInactiveTables,
    },
  }

  return { blocks, usage }
}

export const DEFAULT_MEMORY_STRATEGY = 'classic'

export const MEMORY_STRATEGIES = Object.freeze({
  classic: Object.freeze({
    id: 'classic',
    label: '经典表格记忆',
    plan: planClassic,
  }),
})

export function getMemoryStrategy(id = DEFAULT_MEMORY_STRATEGY) {
  const key = id === undefined || id === null || id === '' ? DEFAULT_MEMORY_STRATEGY : id
  const strategy = Object.prototype.hasOwnProperty.call(MEMORY_STRATEGIES, key) ? MEMORY_STRATEGIES[key] : null
  if (!strategy) throw new Error(`未知的记忆策略：${String(key)}`)
  return strategy
}
