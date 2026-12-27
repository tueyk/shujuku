// 表模板、表格锁定与更新配置的纯逻辑。
// 模板作用域：全局预设库（插件数据）+ 对局继承 / 固定链接 / 单独覆盖（对局数据）。
// 系统八表与自定义表都由模板的列定义驱动：可改表名、列名、增删列、调整顺序与更新配置。
// 不自建 DDL / SQLite；自定义表数据存在按轮数据的 customTables 键下。

export const TEMPLATE_VERSION = 1
export const CUSTOM_TABLES_KEY = 'customTables'
export const UPDATE_META_KEY = 'updateMeta'
export const MAX_CUSTOM_SHEETS = 16
export const MAX_CUSTOM_COLUMNS = 30
export const MAX_CUSTOM_ROWS = 200
export const MAX_CUSTOM_CELL_CHARS = 1000
export const MAX_SHEET_NAME = 40
export const ROW_ID_FIELD = '__rowId'

export const BUILTIN_SHEETS = Object.freeze([
  { key: 'chronicle', name: '纪要', shape: 'chronicle', identity: 'code_index', fields: ['time_span', 'location', 'chronicle_text', 'summary', 'code_index'] },
  { key: 'globalState', name: '全局数据', shape: 'object', fields: ['time_mode', 'baseline_time', 'current_location', 'cur_time', 'prev_scene_time', 'elapsed_time'] },
  { key: 'protagonist', name: '主角', shape: 'object', fields: ['char_name', 'gender_age', 'gender', 'age_anchor', 'appearance', 'occupation', 'past_experience', 'personality'] },
  { key: 'options', name: '选项', shape: 'object', fields: ['option_1', 'option_2', 'option_3', 'option_4'] },
  { key: 'protagonistSkills', name: '主角技能', shape: 'rows', identity: 'skill_name', fields: ['skill_name', 'skill_type', 'skill_level', 'effect_desc'] },
  { key: 'inventory', name: '背包物品', shape: 'rows', identity: 'item_name', fields: ['item_name', 'quantity', 'description', 'category'] },
  { key: 'quests', name: '任务与事件', shape: 'rows', identity: 'quest_name', fields: ['quest_name', 'quest_type', 'issuer', 'detail_desc', 'current_progress', 'time_limit', 'reward', 'penalty'] },
  { key: 'importantCharacters', name: '重要角色', shape: 'rows', identity: 'name', fields: ['name', 'is_absent', 'gender_age', 'gender', 'age_anchor', 'brief_intro', 'appearance', 'key_items', 'past_experience'] },
])

export const BUILTIN_BY_KEY = Object.freeze(Object.fromEntries(BUILTIN_SHEETS.map(sheet => [sheet.key, sheet])))
const BUILTIN_FIELD_LABELS = Object.freeze({
  chronicle: { time_span: '时间跨度', location: '地点', chronicle_text: '纪要正文', summary: '概览', code_index: '编码索引' },
  globalState: { time_mode: '时间模式', baseline_time: '计时基线', current_location: '当前地点', cur_time: '当前时间', prev_scene_time: '上轮场景时间', elapsed_time: '经过的时间' },
  protagonist: { char_name: '人物名称', gender_age: '性别/年龄', gender: '性别', age_anchor: '年龄锚点', appearance: '外貌特征', occupation: '职业/身份', past_experience: '过往经历', personality: '性格特点' },
  options: { option_1: '选项一', option_2: '选项二', option_3: '选项三', option_4: '选项四' },
  protagonistSkills: { skill_name: '技能名称', skill_type: '技能类型', skill_level: '技能等级/阶段', effect_desc: '效果描述' },
  inventory: { item_name: '物品名称', quantity: '数量', description: '描述/效果', category: '分类' },
  quests: { quest_name: '任务名称', quest_type: '任务类型', issuer: '发布者', detail_desc: '详细描述', current_progress: '当前进度', time_limit: '任务时限', reward: '奖励', penalty: '惩罚' },
  importantCharacters: { name: '姓名', is_absent: '是否离场', gender_age: '性别/年龄', gender: '性别', age_anchor: '年龄锚点', brief_intro: '一句话介绍', appearance: '外貌特征', key_items: '持有重要物品', past_experience: '过往经历' },
})

export function defaultColumnsForBuiltin(sheetKey) {
  const def = BUILTIN_BY_KEY[sheetKey]
  if (!def) return []
  const labels = BUILTIN_FIELD_LABELS[sheetKey] || {}
  return (def.fields || []).map(key => ({ key, name: labels[key] || key }))
}

export function builtinFieldLabel(sheetKey, fieldKey) {
  return (BUILTIN_FIELD_LABELS[sheetKey] || {})[fieldKey] || fieldKey
}

// 模板中某张表的列定义；模板缺列时为该表补默认列（供旧模板与只读调用兼容）。
export function templateSheetColumns(template, sheetKey) {
  const sheet = (template?.sheets || []).find(item => item && item.key === sheetKey)
  if (sheet && Array.isArray(sheet.columns) && sheet.columns.length > 0) return sheet.columns.map(column => ({ key: column.key, name: column.name || column.key }))
  if (BUILTIN_BY_KEY[sheetKey]) return defaultColumnsForBuiltin(sheetKey)
  return []
}
export const DEFAULT_TEMPLATE_NAME = '默认模板'
export const DEFAULT_UPDATE_SETTINGS = Object.freeze({ autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 })

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value) {
  return typeof value === 'string' ? value.trim() : (value === undefined || value === null ? '' : String(value).trim())
}

function positiveInt(value, fallback, min = 1, max = 1000) {
  const number = Number(value)
  if (!Number.isSafeInteger(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

export function normalizeSheetUpdate(raw) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    auto: value.auto !== false,
    frequency: positiveInt(value.frequency, 1, 1, 1000),
    skipFloors: positiveInt(value.skipFloors, 0, 0, 1000),
  }
}

export function normalizeUpdateSettings(raw) {
  const value = isPlainObject(raw) ? raw : {}
  return {
    autoUpdateThreshold: positiveInt(value.autoUpdateThreshold, DEFAULT_UPDATE_SETTINGS.autoUpdateThreshold, 1, 1000),
    autoUpdateFrequency: positiveInt(value.autoUpdateFrequency, DEFAULT_UPDATE_SETTINGS.autoUpdateFrequency, 1, 1000),
    updateBatchSize: positiveInt(value.updateBatchSize, DEFAULT_UPDATE_SETTINGS.updateBatchSize, 1, 50),
  }
}

export function validateUpdateSettingsPatch(raw) {
  if (!isPlainObject(raw)) throw new Error('更新配置无效。')
  const out = {}
  for (const [key, max] of [['autoUpdateThreshold', 1000], ['autoUpdateFrequency', 1000], ['updateBatchSize', 50]]) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue
    const value = Number(raw[key])
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error(`更新配置 ${key} 须为 1–${max} 的整数。`)
    out[key] = value
  }
  return out
}

function normalizeSheetName(value, fallback) {
  const name = text(value) || fallback
  if (name.length > MAX_SHEET_NAME) throw new Error(`表名不能超过 ${MAX_SHEET_NAME} 字。`)
  return name
}

function normalizeColumn(raw, index) {
  if (!isPlainObject(raw)) throw new Error(`第 ${index + 1} 列定义无效。`)
  const key = text(raw.key)
  if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) || key === ROW_ID_FIELD) throw new Error(`列标识无效：${key || '（空）'}。列标识须以字母开头，只含字母数字下划线，且不能使用保留名。`)
  const name = text(raw.name) || key
  if (name.length > MAX_SHEET_NAME) throw new Error(`列名不能超过 ${MAX_SHEET_NAME} 字。`)
  return { key, name }
}

export function normalizeCustomRow(def, raw) {
  if (!isPlainObject(raw)) throw new Error(`自定义表「${def.name}」的数据行无效。`)
  const row = {}
  for (const column of def.columns) {
    const value = raw[column.key]
    const cell = value === undefined || value === null ? '' : String(value).trim()
    if (cell.length > MAX_CUSTOM_CELL_CHARS) throw new Error(`自定义表「${def.name}」的字段「${column.name}」超过 ${MAX_CUSTOM_CELL_CHARS} 字。`)
    row[column.key] = cell
  }
  const rowId = text(raw[ROW_ID_FIELD])
  if (rowId) row[ROW_ID_FIELD] = rowId.slice(0, 80)
  return row
}

export function makeCustomRowId(existing = []) {
  const used = new Set(existing.map(row => row?.[ROW_ID_FIELD]).filter(Boolean))
  let id
  do {
    id = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  } while (used.has(id))
  return id
}

export function normalizeCustomRows(def, rows) {
  if (!Array.isArray(rows)) throw new Error(`自定义表「${def.name}」必须提交数组。`)
  if (rows.length > MAX_CUSTOM_ROWS) throw new Error(`自定义表「${def.name}」最多 ${MAX_CUSTOM_ROWS} 行。`)
  return rows.map(row => normalizeCustomRow(def, row))
}

export function defaultTemplate() {
  return {
    version: TEMPLATE_VERSION,
    sheets: BUILTIN_SHEETS.map(sheet => ({
      key: sheet.key,
      builtin: true,
      name: sheet.name,
      columns: defaultColumnsForBuiltin(sheet.key),
      update: { auto: true, frequency: 1, skipFloors: 0 },
    })),
  }
}

function normalizeSheetColumns(rawColumns, sheetName, fallbackKey) {
  if (rawColumns === undefined) return fallbackKey ? defaultColumnsForBuiltin(fallbackKey) : null
  if (!Array.isArray(rawColumns) || rawColumns.length === 0) throw new Error(`表「${sheetName}」至少需要一列。`)
  if (rawColumns.length > MAX_CUSTOM_COLUMNS) throw new Error(`表「${sheetName}」最多 ${MAX_CUSTOM_COLUMNS} 列。`)
  const columns = []
  const seen = new Set()
  rawColumns.forEach((item, index) => {
    const column = normalizeColumn(item, index)
    if (seen.has(column.key)) throw new Error(`表「${sheetName}」的列标识 ${column.key} 重复。`)
    seen.add(column.key)
    columns.push(column)
  })
  return columns
}

export function normalizeTemplate(raw, { fallbackName = '' } = {}) {
  const source = isPlainObject(raw) ? raw : {}
  if (source.version !== undefined && source.version !== TEMPLATE_VERSION) throw new Error('模板版本不受支持。')
  const rawSheets = Array.isArray(source.sheets) ? source.sheets : []
  const removedBuiltins = [...new Set((Array.isArray(source.removedBuiltins) ? source.removedBuiltins : [])
    .map(text)
    .filter(key => Boolean(BUILTIN_BY_KEY[key])))]
  if (rawSheets.length > BUILTIN_SHEETS.length + MAX_CUSTOM_SHEETS) throw new Error(`模板最多 ${BUILTIN_SHEETS.length + MAX_CUSTOM_SHEETS} 张表。`)
  const seenKeys = new Set()
  const seenNames = new Set()
  const sheets = []
  let customCount = 0
  const addBuiltin = (rawSheet, sheetKey) => {
    const def = BUILTIN_BY_KEY[sheetKey]
    if (!def) return
    const name = normalizeSheetName(rawSheet?.name, def.name)
    if (seenNames.has(name)) throw new Error(`模板中存在重名表：${name}。`)
    seenNames.add(name)
    seenKeys.add(sheetKey)
    const columns = normalizeSheetColumns(rawSheet?.columns, name, sheetKey)
    sheets.push({ key: sheetKey, builtin: true, name, columns, update: normalizeSheetUpdate(rawSheet?.update ?? rawSheet?.updateConfig) })
  }
  for (const rawSheet of rawSheets) {
    if (!isPlainObject(rawSheet)) throw new Error('模板表定义无效。')
    const key = text(rawSheet.key)
    if (BUILTIN_BY_KEY[key]) {
      if (seenKeys.has(key)) throw new Error(`模板中表 ${key} 重复。`)
      addBuiltin(rawSheet, key)
      continue
    }
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(key)) throw new Error(`自定义表标识无效：${key || '（空）'}。自定义表标识须以小写字母开头，只含小写字母、数字和下划线。`)
    if (seenKeys.has(key)) throw new Error(`模板中表 ${key} 重复。`)
    customCount += 1
    if (customCount > MAX_CUSTOM_SHEETS) throw new Error(`自定义表最多 ${MAX_CUSTOM_SHEETS} 张。`)
    const name = normalizeSheetName(rawSheet.name, key)
    if (seenNames.has(name)) throw new Error(`模板中存在重名表：${name}。`)
    const columns = normalizeSheetColumns(rawSheet.columns, name)
    const def = { key, name, columns }
    const initialRows = rawSheet.initialRows === undefined ? [] : rawSheet.initialRows
    if (!Array.isArray(initialRows) || initialRows.length > MAX_CUSTOM_ROWS) throw new Error(`自定义表「${name}」的初始行无效或超过 ${MAX_CUSTOM_ROWS} 行。`)
    const rows = []
    for (const rawRow of initialRows) {
      const row = normalizeCustomRow(def, rawRow)
      row[ROW_ID_FIELD] = makeCustomRowId(rows)
      rows.push(row)
    }
    seenKeys.add(key)
    seenNames.add(name)
    sheets.push({ key, builtin: false, name, columns, initialRows: rows.map(row => ({ ...row })), update: normalizeSheetUpdate(rawSheet.update ?? rawSheet.updateConfig) })
  }
  for (const def of BUILTIN_SHEETS) {
    if (!seenKeys.has(def.key) && !removedBuiltins.includes(def.key)) addBuiltin({}, def.key)
  }
  const removed = removedBuiltins.filter(key => !seenKeys.has(key))
  return {
    version: TEMPLATE_VERSION,
    ...(fallbackName ? { name: fallbackName } : {}),
    ...(removed.length ? { removedBuiltins: removed } : {}),
    sheets,
  }
}

export function isBuiltinSheetActive(template, sheetKey) {
  if (!template || !BUILTIN_BY_KEY[sheetKey]) return true
  if (Array.isArray(template.removedBuiltins) && template.removedBuiltins.includes(sheetKey)) return false
  return Array.isArray(template.sheets) ? template.sheets.some(sheet => sheet && sheet.key === sheetKey && sheet.builtin !== false) : true
}

export function templateSheetMap(template) {
  return new Map((template?.sheets || []).map(sheet => [sheet.key, sheet]))
}

export function customSheets(template) {
  return (template?.sheets || []).filter(sheet => sheet.builtin === false)
}

export function initialCustomTables(template) {
  const out = {}
  for (const sheet of customSheets(template)) out[sheet.key] = { rows: (sheet.initialRows || []).map(row => ({ ...row })) }
  return out
}

export function readTemplateLibraryFromPluginData(root) {
  const raw = isPlainObject(root?.shujukuTemplateLibrary) ? root.shujukuTemplateLibrary : {}
  const rawPresets = isPlainObject(raw.presets) ? raw.presets : {}
  const presets = {}
  for (const [name, value] of Object.entries(rawPresets)) {
    try { presets[name] = normalizeTemplate(value, { fallbackName: name }) } catch { /* skip broken preset */ }
  }
  const activePreset = text(raw.activePreset) || DEFAULT_TEMPLATE_NAME
  return { version: 1, activePreset, presets }
}

export function writeTemplateLibraryToPluginData(root, library) {
  const base = isPlainObject(root) ? root : {}
  return { ...base, shujukuTemplateLibrary: { version: 1, activePreset: library.activePreset, presets: library.presets } }
}

export function globalTemplateFromLibrary(library, presetName) {
  const name = text(presetName)
  if (name && isPlainObject(library.presets?.[name])) {
    try { return normalizeTemplate(library.presets[name], { fallbackName: name }) } catch { /* fall through */ }
  }
  return defaultTemplate()
}

export function readTemplateSelection(gameData) {
  const raw = isPlainObject(gameData?.template) ? gameData.template : {}
  const mode = ['inherit', 'preset', 'override'].includes(raw.mode) ? raw.mode : 'inherit'
  return {
    mode,
    presetName: text(raw.presetName),
    ...(mode === 'override' && raw.snapshot ? { snapshot: raw.snapshot } : {}),
  }
}

export function resolveTemplateForGame(pluginRoot, gameData, library = readTemplateLibraryFromPluginData(pluginRoot)) {
  const selection = readTemplateSelection(gameData)
  if (selection.mode === 'override' && selection.snapshot) {
    try {
      const template = normalizeTemplate(selection.snapshot)
      return { template, source: 'override', mode: 'override', presetName: '', selection }
    } catch { /* fall through to inherit */ }
  }
  if (selection.mode === 'preset' && selection.presetName) {
    const preset = library.presets?.[selection.presetName]
    if (preset) {
      return { template: normalizeTemplate(preset, { fallbackName: selection.presetName }), source: 'preset', mode: 'preset', presetName: selection.presetName, selection }
    }
  }
  const active = library.activePreset
  const template = globalTemplateFromLibrary(library, active)
  return { template, source: 'inherit', mode: 'inherit', presetName: active, selection }
}

// 按同名表、同名列把旧数据映射到新模板；系统表数据原样保留。
export function migrateTablesForTemplate({ oldTables = {}, oldTemplate, newTemplate }) {
  const oldCustom = isPlainObject(oldTables[CUSTOM_TABLES_KEY]) ? oldTables[CUSTOM_TABLES_KEY] : {}
  const oldCustomSheets = customSheets(oldTemplate)
  const byKey = new Map(oldCustomSheets.map(sheet => [sheet.key, sheet]))
  const byName = new Map(oldCustomSheets.map(sheet => [sheet.name, sheet]))
  const nextCustom = {}
  const dropped = []
  const carried = []
  const added = []
  for (const sheet of customSheets(newTemplate)) {
    const oldDef = byKey.get(sheet.key) || byName.get(sheet.name)
    const oldRows = oldDef ? oldCustom[oldDef.key]?.rows : undefined
    if (Array.isArray(oldRows)) {
      const oldColByKey = new Map((oldDef.columns || []).map(col => [col.key, col]))
      const oldColByName = new Map((oldDef.columns || []).map(col => [col.name, col]))
      const rows = oldRows.map(row => {
        const mapped = {}
        const existingRows = []
        for (const column of sheet.columns) {
          const oldColumn = oldColByKey.get(column.key) || oldColByName.get(column.name)
          const value = oldColumn ? row?.[oldColumn.key] : undefined
          if (value !== undefined) mapped[oldColumn ? oldColumn.key : column.key] = value
          mapped[column.key] = value === undefined || value === null ? '' : String(value)
        }
        mapped[ROW_ID_FIELD] = text(row?.[ROW_ID_FIELD]) || makeCustomRowId(existingRows)
        existingRows.push(mapped)
        return mapped
      })
      nextCustom[sheet.key] = { rows }
      carried.push(sheet.name)
    } else {
      nextCustom[sheet.key] = { rows: (sheet.initialRows || []).map(row => ({ ...row })) }
      added.push(sheet.name)
    }
  }
  for (const sheet of oldCustomSheets) {
    const still = customSheets(newTemplate).some(item => item.key === sheet.key || item.name === sheet.name)
    if (!still) dropped.push(sheet.name)
  }
  const nextTables = { ...oldTables, [CUSTOM_TABLES_KEY]: nextCustom }
  return { tables: nextTables, dropped, carried, added }
}

// ── 锁定 ──
export function normalizeLocks(raw) {
  const source = isPlainObject(raw) ? raw : {}
  const out = {}
  for (const [sheetKey, bucket] of Object.entries(source)) {
    if (!isPlainObject(bucket)) continue
    const rows = [...new Set((Array.isArray(bucket.rows) ? bucket.rows : []).map(text).filter(Boolean))]
    const cols = [...new Set((Array.isArray(bucket.cols) ? bucket.cols : []).map(text).filter(Boolean))]
    const cells = []
    const seen = new Set()
    for (const pair of Array.isArray(bucket.cells) ? bucket.cells : []) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const rowId = text(pair[0])
      const col = text(pair[1])
      if (!rowId || !col) continue
      const key = `${rowId}\u0000${col}`
      if (seen.has(key)) continue
      seen.add(key)
      cells.push([rowId, col])
    }
    if (rows.length || cols.length || cells.length) out[sheetKey] = { rows, cols, cells }
  }
  return out
}

export function hasAnyLock(locks) {
  return Object.values(locks || {}).some(bucket => bucket && (bucket.rows?.length || bucket.cols?.length || bucket.cells?.length))
}

function rowIdentityOf(sheet, row) {
  if (!isPlainObject(row)) return ''
  if (sheet.builtin) {
    const def = BUILTIN_BY_KEY[sheet.key]
    if (def.shape === 'object') return '*'
    return text(row[def.identity])
  }
  return text(row[ROW_ID_FIELD])
}

function applyLocksToRows({ sheet, oldRows, newRows, bucket }) {
  const reverted = []
  const oldList = Array.isArray(oldRows) ? oldRows : []
  const result = Array.isArray(newRows) ? newRows.map(row => ({ ...row })) : []
  if (!oldList.length) return { rows: result, reverted }
  const lockedRows = new Set(bucket.rows || [])
  const lockedCols = new Set(bucket.cols || [])
  const cellMap = new Map()
  for (const [rowId, col] of bucket.cells || []) {
    if (!cellMap.has(rowId)) cellMap.set(rowId, new Set())
    cellMap.get(rowId).add(col)
  }
  const fields = new Set()
  for (const row of oldList) for (const key of Object.keys(row || {})) if (key !== ROW_ID_FIELD) fields.add(key)
  for (const key of lockedCols) fields.add(key)
  const findIndex = id => result.findIndex(row => rowIdentityOf(sheet, row) === id)
  for (const oldRow of oldList) {
    const id = rowIdentityOf(sheet, oldRow)
    if (!id) continue
    const idx = findIndex(id)
    if (lockedRows.has(id)) {
      if (idx < 0) { result.push({ ...oldRow }); reverted.push(`${sheet.name}：恢复锁定行 ${id}`) }
      else if (JSON.stringify(result[idx]) !== JSON.stringify(oldRow)) { result[idx] = { ...oldRow }; reverted.push(`${sheet.name}：恢复锁定行 ${id}`) }
      continue
    }
    if (idx < 0) {
      if (cellMap.has(id)) { result.push({ ...oldRow }); reverted.push(`${sheet.name}：恢复含锁定单元格的行 ${id}`) }
      continue
    }
    let changed = false
    for (const col of lockedCols) {
      if (!fields.has(col)) continue
      if ((result[idx][col] ?? '') !== (oldRow[col] ?? '')) {
        result[idx][col] = oldRow[col]
        changed = true
        reverted.push(`${sheet.name}：恢复锁定列 ${col}（行 ${id}）`)
      }
    }
    for (const col of cellMap.get(id) || []) {
      if ((result[idx][col] ?? '') !== (oldRow[col] ?? '')) {
        result[idx][col] = oldRow[col]
        changed = true
        reverted.push(`${sheet.name}：恢复锁定单元格 ${id}／${col}`)
      }
    }
    void changed
  }
  return { rows: result, reverted }
}

// 把模型或人工提交后的表集合按锁定列表修正。只处理模板里存在的表与传入的候选表。
export function applyLocksToTables({ oldTables = {}, candidateTables = {}, locks = {}, template }) {
  const next = isPlainObject(candidateTables) ? structuredClone(candidateTables) : {}
  const reverted = []
  const normalizedLocks = normalizeLocks(locks)
  if (!hasAnyLock(normalizedLocks)) return { tables: next, reverted }
  for (const sheet of template?.sheets || []) {
    const bucket = normalizedLocks[sheet.key]
    if (!bucket) continue
    if (sheet.builtin) {
      const def = BUILTIN_BY_KEY[sheet.key]
      if (!def) continue
      if (def.shape === 'object') {
        const oldVal = oldTables[sheet.key]
        const candidateVal = next[sheet.key]
        if (!isPlainObject(oldVal) || candidateVal === undefined || candidateVal === null) continue
        const lockedRow = (bucket.rows || []).includes('*')
        if (lockedRow) {
          if (JSON.stringify(candidateVal) !== JSON.stringify(oldVal)) {
            next[sheet.key] = structuredClone(oldVal)
            reverted.push(`${sheet.name}：整表已锁定，恢复原内容`)
          }
          continue
        }
        for (const col of bucket.cols || []) {
          if (!(col in oldVal)) continue
          if (JSON.stringify(candidateVal[col] ?? null) !== JSON.stringify(oldVal[col] ?? null)) {
            candidateVal[col] = structuredClone(oldVal[col])
            reverted.push(`${sheet.name}：恢复锁定列 ${col}`)
          }
        }
        continue
      }
      if (def.shape === 'chronicle') {
        const oldRows = Array.isArray(oldTables.chronicle?.rows) ? oldTables.chronicle.rows : []
        if (!next.chronicle || !Array.isArray(next.chronicle.rows)) continue
        const applied = applyLocksToRows({ sheet, oldRows, newRows: next.chronicle.rows, bucket })
        next.chronicle = { ...next.chronicle, rows: applied.rows }
        reverted.push(...applied.reverted)
        continue
      }
      // rows 形状
      const oldRows = Array.isArray(oldTables[sheet.key]?.rows) ? oldTables[sheet.key].rows : []
      if (!oldRows.length) continue
      if (next[sheet.key] === undefined || next[sheet.key] === null) continue // 未提交即沿用旧值，不算冲突
      const newRows = Array.isArray(next[sheet.key]?.rows) ? next[sheet.key].rows : []
      const applied = applyLocksToRows({ sheet, oldRows, newRows, bucket })
      next[sheet.key] = { ...next[sheet.key], rows: applied.rows }
      reverted.push(...applied.reverted)
    } else {
      const oldRows = Array.isArray(oldTables[CUSTOM_TABLES_KEY]?.[sheet.key]?.rows) ? oldTables[CUSTOM_TABLES_KEY][sheet.key].rows : []
      if (!oldRows.length) continue
      const custom = isPlainObject(next[CUSTOM_TABLES_KEY]) ? next[CUSTOM_TABLES_KEY] : {}
      if (!custom[sheet.key]) continue
      const newRows = Array.isArray(custom[sheet.key]?.rows) ? custom[sheet.key].rows : []
      const applied = applyLocksToRows({ sheet, oldRows, newRows, bucket })
      next[CUSTOM_TABLES_KEY] = { ...custom, [sheet.key]: { rows: applied.rows } }
      reverted.push(...applied.reverted)
    }
  }
  return { tables: next, reverted }
}

// ── 更新配置 ──
export function normalizeManualSelection(raw) {
  if (!Array.isArray(raw)) return []
  return [...new Set(raw.map(text).filter(Boolean))]
}

export function computeDueSheets({ template, updateSettings, lastUpdatedFloors = {}, currentFloor = 0, manualSelected = [] }) {
  const settings = normalizeUpdateSettings(updateSettings)
  const selected = normalizeManualSelection(manualSelected)
  const manual = selected.length > 0
  const due = []
  for (const sheet of template?.sheets || []) {
    if (manual) {
      if (selected.includes(sheet.key) || selected.includes(sheet.name)) due.push(sheet.key)
      continue
    }
    const cfg = normalizeSheetUpdate(sheet.update)
    if (!cfg.auto) continue
    const last = Number.isFinite(Number(lastUpdatedFloors[sheet.key])) ? Number(lastUpdatedFloors[sheet.key]) : 0
    const pending = Math.max(0, currentFloor - last)
    const eligible = pending - cfg.skipFloors
    const threshold = Math.max(settings.autoUpdateThreshold, settings.autoUpdateFrequency, cfg.frequency, 1)
    if (eligible >= threshold) due.push(sheet.key)
  }
  return { due, manual, settings }
}
