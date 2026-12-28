// 记忆视图：来源经策略选出原子块，拼成发给宿主的分段，并冻结成本轮唯一视图。
// 视图只是本轮投影，不回写任何来源数据；以后换策略只改取用方式，不迁移记忆。
import { normalizeDisabledTables } from '../injection-settings.mjs'
import { collectMemorySources } from './sources.mjs'
import { DEFAULT_MEMORY_STRATEGY, getMemoryStrategy } from './strategy.mjs'

export const MAX_INJECTION_CHARS = 8000
export const MAX_INJECTION_SECTIONS = 32

// 预算解析的唯一入口：非法或缺失值回退默认，返回冻结的预算对象，供策略与打包共用。
export function resolveInjectionBudget({
  maxChars = MAX_INJECTION_CHARS,
  maxSections = MAX_INJECTION_SECTIONS,
} = {}) {
  const safeMaxChars = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : MAX_INJECTION_CHARS
  const safeMaxSections = Number.isSafeInteger(maxSections) && maxSections > 0 ? maxSections : MAX_INJECTION_SECTIONS
  return Object.freeze({ maxChars: safeMaxChars, maxSections: safeMaxSections })
}

export function packInjectionBlocks(blocks, budget = {}) {
  const { maxChars: safeMaxChars, maxSections: safeMaxSections } = resolveInjectionBudget(budget)
  const chunks = []
  let current = ''
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (typeof block !== 'string' || !block) continue
    if (!current) current = block
    else if (current.length + 2 + block.length <= safeMaxChars) current += `\n\n${block}`
    else {
      chunks.push(current)
      current = block
    }
  }
  if (current) chunks.push(current)
  if (chunks.length <= safeMaxSections) return chunks

  const kept = chunks.slice(0, safeMaxSections)
  const droppedChars = chunks.slice(safeMaxSections).reduce((sum, chunk) => sum + chunk.length, 0)
  const note = `（其余内容超过单轮注入上限，未列出的文本共 ${droppedChars} 字。）`
  const last = kept[safeMaxSections - 1]
  if (last.length + 2 + note.length <= safeMaxChars) {
    kept[safeMaxSections - 1] = `${last}\n\n${note}`
  } else {
    kept[safeMaxSections - 1] = note.slice(0, safeMaxChars)
  }
  return kept
}

// 返回冻结的本轮视图：strategy 为生效策略标识，blocks 为策略选出的原子块，chunks 为交给宿主的 turnSection 分段。
export function buildMemoryView({
  snapshot = {},
  disabled = [],
  scanText = '',
  strategy = DEFAULT_MEMORY_STRATEGY,
  maxChars,
  maxSections,
} = {}) {
  const sources = collectMemorySources(snapshot)
  const resolved = getMemoryStrategy(strategy)
  const disabledTables = normalizeDisabledTables(disabled)
  const budget = resolveInjectionBudget({ maxChars, maxSections })
  const blocks = resolved.plan({ sources, disabled: disabledTables, scanText, budget })
  const chunks = packInjectionBlocks(blocks, budget)
  return Object.freeze({
    strategy: resolved.id,
    strategyLabel: resolved.label,
    blocks: Object.freeze(blocks.slice()),
    chunks: Object.freeze(chunks.slice()),
  })
}
