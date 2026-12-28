// 兼容门面：注入纯逻辑已按「来源 / 策略 / 视图」拆到 ./memory/。
// 本文件保留既有导出名与返回值形态，供现有调用方与测试继续使用；新代码可直接使用拆分后的模块。
import { buildMemoryView } from './memory/view.mjs'

export {
  characterKeywords,
  findCharacterMatches,
  findChronicleMatches,
} from './memory/sources.mjs'

export {
  MAX_INJECTION_CHARS,
  MAX_INJECTION_SECTIONS,
  buildMemoryView,
  packInjectionBlocksDetailed,
  packInjectionBlocks,
  resolveInjectionBudget,
} from './memory/view.mjs'

export {
  DEFAULT_MEMORY_STRATEGY,
  MEMORY_STRATEGIES,
  getMemoryStrategy,
  normalizeMemoryStrategyId,
} from './memory/strategy.mjs'

export function buildInjectionBlocks(options = {}) {
  return [...buildMemoryView(options).blocks]
}

export function buildInjectionChunks(options = {}) {
  return [...buildMemoryView(options).chunks]
}
