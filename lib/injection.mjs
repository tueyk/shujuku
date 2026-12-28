// 兼容门面：注入的纯逻辑已按「来源 / 策略 / 视图」拆到 ./memory/ 三个模块。
// 本文件保留既有导出名与返回值形态，供现有调用方与测试继续使用；新代码可直接使用 memory/ 下的模块。
import { buildMemoryView } from './memory/view.mjs'

export {
  INJECTION_TABLE_DEFS,
  TOGGLEABLE_TABLE_DEFS,
  TOGGLEABLE_TABLE_KEYS,
  characterKeywords,
  findCharacterMatches,
  findChronicleMatches,
  injectionSettingsView,
  normalizeDisabledTables,
  readDisabledTablesFromPluginData,
  writeDisabledTablesToPluginData,
} from './memory/sources.mjs'

export {
  MAX_INJECTION_CHARS,
  MAX_INJECTION_SECTIONS,
  buildMemoryView,
  packInjectionBlocks,
} from './memory/view.mjs'

export {
  DEFAULT_MEMORY_STRATEGY,
  MEMORY_STRATEGIES,
  getMemoryStrategy,
} from './memory/strategy.mjs'

export function buildInjectionBlocks(options = {}) {
  return [...buildMemoryView(options).blocks]
}

export function buildInjectionChunks(options = {}) {
  return [...buildMemoryView(options).chunks]
}
