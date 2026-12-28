// 记忆视图：来源经策略选出原子块，拼成发给宿主的分段，冻结本轮唯一视图，并附一份本轮记忆账单。
// 视图只是本轮投影，不回写任何来源数据；以后换策略只改取用方式，不迁移记忆。
import { normalizeDisabledTables } from '../injection-settings.mjs'
import { collectMemorySources } from './sources.mjs'
import { DEFAULT_MEMORY_STRATEGY, getMemoryStrategy } from './strategy.mjs'

export const MAX_INJECTION_CHARS = 8000
export const MAX_INJECTION_SECTIONS = 32

// 预算解析的唯一入口：非法或缺失值回退默认，返回冻结的预算对象，供策略与打包共用。
// maxChars 是单段字数上限，maxSections 是段数上限；单轮总容量 = maxChars * maxSections。
export function resolveInjectionBudget({
  maxChars = MAX_INJECTION_CHARS,
  maxSections = MAX_INJECTION_SECTIONS,
} = {}) {
  const safeMaxChars = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : MAX_INJECTION_CHARS
  const safeMaxSections = Number.isSafeInteger(maxSections) && maxSections > 0 ? maxSections : MAX_INJECTION_SECTIONS
  return Object.freeze({ maxChars: safeMaxChars, maxSections: safeMaxSections })
}

// 打包并返回省略统计：omittedSections / omittedChars 统计因段数上限未发出的内容。
// 若最后一处保留段的末尾放不下省略提示、只能把该段替换为截断后的提示，则该段原内容也计入省略。
export function packInjectionBlocksDetailed(blocks, budget = {}) {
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
  if (chunks.length <= safeMaxSections) {
    return { chunks, omittedSections: 0, omittedChars: 0 }
  }

  const kept = chunks.slice(0, safeMaxSections)
  const dropped = chunks.slice(safeMaxSections)
  const droppedChars = dropped.reduce((sum, chunk) => sum + chunk.length, 0)
  const note = `（其余内容超过单轮注入上限，未列出的文本共 ${droppedChars} 字。）`
  const last = kept[safeMaxSections - 1]
  if (last.length + 2 + note.length <= safeMaxChars) {
    kept[safeMaxSections - 1] = `${last}\n\n${note}`
    return { chunks: kept, omittedSections: dropped.length, omittedChars: droppedChars }
  }
  kept[safeMaxSections - 1] = note.slice(0, safeMaxChars)
  return { chunks: kept, omittedSections: dropped.length + 1, omittedChars: droppedChars + last.length }
}

export function packInjectionBlocks(blocks, budget = {}) {
  return packInjectionBlocksDetailed(blocks, budget).chunks
}

function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) deepFreeze(value[key], seen)
  return Object.freeze(value)
}

// 返回冻结的本轮视图：strategy 为生效策略标识，blocks 为策略选出的原子块，chunks 为交给宿主的 turnSection 分段，
// receipt 为本轮记忆账单（策略、来源用量、预算用量、策略排除与预算省略）。
export function buildMemoryView({
  snapshot = {},
  disabled = [],
  scanText = '',
  strategy = DEFAULT_MEMORY_STRATEGY,
  maxChars,
  maxSections,
  recall = null,
} = {}) {
  const sources = collectMemorySources(snapshot)
  const resolved = getMemoryStrategy(strategy)
  const disabledTables = normalizeDisabledTables(disabled)
  const budget = resolveInjectionBudget({ maxChars, maxSections })
  const planned = resolved.plan({ sources, disabled: disabledTables, scanText, budget, recall })
  // 兼容仍返回裸 blocks 数组的策略；新策略返回 { blocks, usage }。
  const blocks = Array.isArray(planned) ? planned : (Array.isArray(planned?.blocks) ? planned.blocks : [])
  const usage = Array.isArray(planned) ? {} : (planned?.usage ?? {})
  const packed = packInjectionBlocksDetailed(blocks, budget)
  const chunks = packed.chunks
  const usedChars = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const receipt = deepFreeze({
    version: 1,
    strategy: resolved.id,
    strategyLabel: resolved.label,
    sources: { ...(usage.sources ?? {}) },
    budget: {
      maxCharsPerSection: budget.maxChars,
      maxSections: budget.maxSections,
      maxTotalChars: budget.maxChars * budget.maxSections,
      usedChars,
      usedSections: chunks.length,
    },
    omissions: {
      policy: { ...(usage.policy ?? {}) },
      budget: { sections: packed.omittedSections, chars: packed.omittedChars },
    },
  })
  return Object.freeze({
    strategy: resolved.id,
    strategyLabel: resolved.label,
    blocks: Object.freeze(blocks.slice()),
    chunks: Object.freeze(chunks.slice()),
    receipt,
  })
}
