// 表级注入开关的设置层：开关清单、归一化、按人物卡持久化与设置视图。
// 与记忆来源/渲染分开；策略层只接收 view 归一化后的禁用表列表。
import { DATA_TABLE_KEYS } from './memory/sources.mjs'

const TOGGLEABLE_TABLE_LABELS = {
  globalState: '全局数据表',
  protagonist: '主角信息表',
  options: '选项表',
  protagonistSkills: '主角技能表',
  inventory: '背包物品表',
  quests: '任务与事件表',
  importantCharacters: '重要角色表',
}

export const TOGGLEABLE_TABLE_DEFS = Object.freeze(DATA_TABLE_KEYS.map(key => Object.freeze({
  key,
  label: TOGGLEABLE_TABLE_LABELS[key],
})))

export const TOGGLEABLE_TABLE_KEYS = Object.freeze(TOGGLEABLE_TABLE_DEFS.map(def => def.key))

// 界面的完整清单：纪要表（含大总结）固定注入，其余七张可单独关闭。
export const INJECTION_TABLE_DEFS = Object.freeze([
  Object.freeze({ key: 'chronicle', label: '纪要表与大总结', locked: true }),
  ...TOGGLEABLE_TABLE_DEFS,
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
