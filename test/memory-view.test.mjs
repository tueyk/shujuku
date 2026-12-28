import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildInjectionBlocks, buildInjectionChunks } from '../lib/injection.mjs'
import { defaultTemplate } from '../lib/templates.mjs'
import { collectMemorySources } from '../lib/memory/sources.mjs'
import { DEFAULT_MEMORY_STRATEGY, MEMORY_STRATEGIES, getMemoryStrategy } from '../lib/memory/strategy.mjs'
import {
  MAX_INJECTION_CHARS,
  MAX_INJECTION_SECTIONS,
  buildMemoryView,
  packInjectionBlocksDetailed,
  resolveInjectionBudget,
} from '../lib/memory/view.mjs'

const golden = JSON.parse(readFileSync(new URL('./fixtures/memory-view-classic.golden.json', import.meta.url), 'utf8'))

function sampleSnapshot(overrides = {}) {
  return {
    chronicle: {
      rows: [
        {
          code_index: 'AM0001', time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
          location: '旧城区·茶馆', chronicle_text: '第一段正文。', summary: '茶馆会面',
        },
        {
          code_index: 'AM0002', time_span: '2026-03-15 09:30 ~ 2026-03-15 10:00',
          location: '旧城区·茶馆', chronicle_text: '第二段正文。', summary: '账册缺页',
        },
      ],
    },
    importantCharacters: {
      rows: [{
        name: '林默', gender_age: '男/32', brief_intro: '城东诊所医师',
        appearance: '短发戴眼镜', key_items: '旧药箱', is_absent: '否', past_experience: '长期行医',
      }],
    },
    bigSummaries: [{ row_id: 1, summary_text: '第一阶段已经完整归纳。' }],
    ...overrides,
  }
}

test('记忆视图：经典模式产出与父提交生成的固定黄金样例一致', () => {
  const view = buildMemoryView(golden.input)
  assert.equal(view.strategy, 'classic')
  assert.deepEqual(view.blocks, golden.expected.blocks)
  assert.deepEqual(view.chunks, golden.expected.chunks)
  // 兼容门面也走同一份黄金基准；黄金样例由 7c35402 的旧实现生成，不是本次运行产物。
  assert.deepEqual(buildInjectionBlocks(golden.input), golden.expected.blocks)
  assert.deepEqual(buildInjectionChunks(golden.input), golden.expected.chunks)
  assert.ok(!golden.expected.blocks.join('\n\n').includes('第一段正文'))
})

test('记忆视图：默认走经典策略，产出与既有注入接口等价且冻结', () => {
  const snapshot = sampleSnapshot()
  const options = { snapshot, disabled: ['quests'], scanText: '林默刚才提到 AM0002' }
  const view = buildMemoryView(options)
  assert.equal(DEFAULT_MEMORY_STRATEGY, 'classic')
  assert.equal(view.strategy, 'classic')
  assert.equal(view.strategyLabel, '经典表格记忆')
  assert.deepEqual(view.blocks, buildInjectionBlocks(options))
  assert.deepEqual(view.chunks, buildInjectionChunks(options))
  assert.ok(Object.isFrozen(view))
  assert.ok(Object.isFrozen(view.blocks))
  assert.ok(Object.isFrozen(view.chunks))
  assert.ok(view.chunks.length > 0)
  assert.ok(view.chunks.every(chunk => chunk.length <= 8000))
  // 兼容门面返回的仍是可修改的普通数组，形态与拆分前一致。
  const legacy = buildInjectionChunks(options)
  legacy.push('额外内容')
  assert.equal(view.chunks.length + 1, legacy.length)
  assert.equal(buildInjectionChunks(options).length, view.chunks.length)
})

test('记忆来源：保留全部纪要与隐藏标记，经典策略只取当前可见纪要与全部大总结', () => {
  const snapshot = sampleSnapshot({ hiddenRowIds: ['AM0001'] })
  const sources = collectMemorySources(snapshot)
  assert.equal(sources.chronicle.rows.length, 2)
  assert.deepEqual(sources.chronicle.consolidatedRowIds, ['AM0001'])
  assert.equal(sources.bigSummaries.length, 1)

  const text = buildMemoryView({ snapshot }).chunks.join('\n\n')
  assert.ok(!text.includes('第一段正文'))
  assert.ok(text.includes('第二段正文'))
  assert.ok(text.includes('<大总结>'))
  assert.ok(text.includes('第一阶段已经完整归纳。'))

  // 语义名 consolidatedRowIds 与旧别名 hiddenRowIds 都按已归纳处理；原始行仍全部保留在来源里。
  const semanticSources = collectMemorySources(sampleSnapshot({ consolidatedRowIds: ['AM0001'] }))
  assert.equal(semanticSources.chronicle.rows.length, 2)
  assert.deepEqual(semanticSources.chronicle.consolidatedRowIds, ['AM0001'])
  const semanticText = buildMemoryView({ snapshot: sampleSnapshot({ consolidatedRowIds: ['AM0001'] }) }).chunks.join('\n\n')
  assert.ok(!semanticText.includes('第一段正文'))
  assert.ok(semanticText.includes('第二段正文'))
})

test('记忆来源：收集的是深冻结副本，后续策略改不到调用方快照', () => {
  const snapshot = sampleSnapshot()
  const sources = collectMemorySources(snapshot)
  assert.ok(Object.isFrozen(sources))
  assert.ok(Object.isFrozen(sources.chronicle.rows))
  assert.ok(Object.isFrozen(sources.chronicle.rows[0]))
  assert.ok(Object.isFrozen(sources.bigSummaries[0]))
  assert.ok(Object.isFrozen(sources.tables.importantCharacters.rows[0]))
  assert.throws(() => { sources.chronicle.rows.push({ code_index: 'AM0003' }) }, TypeError)
  assert.throws(() => { sources.chronicle.rows[0].chronicle_text = '被策略改写' }, TypeError)
  assert.throws(() => { sources.bigSummaries[0].summary_text = '被策略改写' }, TypeError)

  // 调用方传入的快照不被冻结；收集后再改它，也不影响已收集的来源副本。
  assert.equal(Object.isFrozen(snapshot), false)
  assert.equal(Object.isFrozen(snapshot.chronicle.rows), false)
  snapshot.chronicle.rows[0].chronicle_text = '调用方后来改的'
  assert.equal(snapshot.chronicle.rows[0].chronicle_text, '调用方后来改的')
  assert.equal(sources.chronicle.rows[0].chronicle_text, '第一段正文。')
})

test('记忆策略：注册表冻结，未知策略明确报错', () => {
  assert.ok(Object.isFrozen(MEMORY_STRATEGIES))
  assert.equal(getMemoryStrategy().id, 'classic')
  assert.equal(getMemoryStrategy('classic').id, 'classic')
  assert.throws(() => buildMemoryView({ strategy: 'no-such-strategy' }), /未知的记忆策略：no-such-strategy/)
  assert.throws(() => getMemoryStrategy('constructor'), /未知的记忆策略/)
})

test('预算解析：缺失与非法值回退默认，合法值冻结后供策略与打包共用', () => {
  assert.deepEqual(resolveInjectionBudget(), { maxChars: MAX_INJECTION_CHARS, maxSections: MAX_INJECTION_SECTIONS })
  assert.deepEqual(resolveInjectionBudget({ maxChars: 1234, maxSections: 7 }), { maxChars: 1234, maxSections: 7 })
  for (const invalid of [{ maxChars: 0, maxSections: -1 }, { maxChars: 1.5, maxSections: '9' }, { maxChars: null, maxSections: undefined }]) {
    assert.deepEqual(resolveInjectionBudget(invalid), { maxChars: MAX_INJECTION_CHARS, maxSections: MAX_INJECTION_SECTIONS })
  }
  assert.ok(Object.isFrozen(resolveInjectionBudget()))
})

test('预算：buildMemoryView 把 maxChars 与 maxSections 透传到打包分段', () => {
  const base = sampleSnapshot()
  const small = { chronicle: { rows: [] }, importantCharacters: base.importantCharacters, bigSummaries: base.bigSummaries }

  const loose = buildMemoryView({ snapshot: small, scanText: '林默' })
  assert.equal(loose.chunks.length, 1)
  const tight = buildMemoryView({ snapshot: small, scanText: '林默', maxChars: 200 })
  assert.ok(tight.chunks.length > 1)
  assert.ok(tight.chunks.every(chunk => chunk.length <= 200))

  const longSnapshot = { chronicle: { rows: [] }, bigSummaries: [{ row_id: 1, summary_text: '长'.repeat(30000) }] }
  const full = buildMemoryView({ snapshot: longSnapshot })
  assert.ok(full.chunks.length > 2)
  const limited = buildMemoryView({ snapshot: longSnapshot, maxSections: 2 })
  assert.equal(limited.chunks.length, 2)
  assert.ok(limited.chunks.every(chunk => chunk.length <= MAX_INJECTION_CHARS))
  assert.ok(limited.chunks[1].includes('其余内容超过单轮注入上限'))

  const fallback = buildMemoryView({ snapshot: longSnapshot, maxSections: 0, maxChars: -1 })
  assert.deepEqual(fallback.chunks, full.chunks)
})

test('记忆账单：视图附策略、来源用量、预算用量、策略排除与预算省略', () => {
  const view = buildMemoryView(golden.input)
  const receipt = view.receipt
  assert.ok(Object.isFrozen(receipt))
  assert.equal(receipt.version, 1)
  assert.equal(receipt.strategy, 'classic')
  assert.equal(receipt.strategyLabel, '经典表格记忆')
  assert.deepEqual(receipt.sources.tables.injected, ['globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests'])
  assert.deepEqual(receipt.sources.tables.rows, { globalState: 1, protagonist: 1, options: 1, protagonistSkills: 1, inventory: 1, quests: 1 })
  assert.deepEqual(receipt.sources.customTables.injected, [])
  assert.deepEqual(receipt.sources.customTables.rows, {})
  assert.deepEqual(receipt.sources.chronicle, { total: 2, injected: 1, excludedConsolidated: 1 })
  assert.deepEqual(receipt.sources.bigSummaries, { total: 1, injected: 1 })
  assert.deepEqual(receipt.sources.characters, { total: 1, indexInjected: true, injectedRows: 1, matched: ['林默（已死亡）'] })
  assert.deepEqual(receipt.omissions.policy, { consolidatedChronicleRows: 1, disabledTables: [], templateInactiveTables: [] })
  assert.ok(Object.isFrozen(receipt.sources.tables))
  assert.ok(Object.isFrozen(receipt.sources.tables.injected))
  assert.equal(receipt.budget.maxCharsPerSection, MAX_INJECTION_CHARS)
  assert.equal(receipt.budget.maxSections, MAX_INJECTION_SECTIONS)
  assert.equal(receipt.budget.maxTotalChars, MAX_INJECTION_CHARS * MAX_INJECTION_SECTIONS)
  assert.equal(receipt.budget.usedSections, golden.expected.chunks.length)
  assert.equal(receipt.budget.usedChars, golden.expected.chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  assert.deepEqual(receipt.omissions.budget, { sections: 0, chars: 0 })

  const longSnapshot = { chronicle: { rows: [] }, bigSummaries: [{ row_id: 1, summary_text: '长'.repeat(30000) }] }
  const full = buildMemoryView({ snapshot: longSnapshot })
  assert.ok(full.chunks.length > 1)
  assert.ok(full.chunks.every(chunk => chunk.length <= MAX_INJECTION_CHARS))
  assert.ok(full.receipt.budget.usedChars > full.receipt.budget.maxCharsPerSection)
  assert.ok(full.receipt.budget.usedChars <= full.receipt.budget.maxTotalChars)
  assert.equal(full.receipt.budget.maxTotalChars, full.receipt.budget.maxCharsPerSection * full.receipt.budget.maxSections)
  const limited = buildMemoryView({ snapshot: longSnapshot, maxSections: 2 })
  assert.equal(limited.receipt.budget.usedSections, 2)
  assert.equal(limited.receipt.budget.usedChars, limited.chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  assert.equal(limited.receipt.omissions.budget.sections, full.chunks.length - 2)
  assert.ok(limited.receipt.omissions.budget.chars > 0)

  // 最后一处保留段放不下省略提示、被备注整体替换时，该段原内容也要算进省略统计。
  const fallback = packInjectionBlocksDetailed(['A'.repeat(80), 'B'.repeat(80), 'C'.repeat(80)], { maxChars: 100, maxSections: 2 })
  assert.equal(fallback.omittedSections, 2)
  assert.equal(fallback.omittedChars, 160)
  assert.equal(fallback.chunks[0], 'A'.repeat(80))

  // 模板移除纪要表时，不把未注入误记为“已归纳排除”，而是归到模板未启用。
  const template = defaultTemplate()
  template.sheets = template.sheets.filter(sheet => sheet.key !== 'chronicle')
  template.removedBuiltins = ['chronicle']
  const inactiveView = buildMemoryView({
    snapshot: sampleSnapshot({ template, hiddenRowIds: ['AM0001'] }),
  })
  assert.equal(inactiveView.receipt.sources.chronicle.injected, 0)
  assert.equal(inactiveView.receipt.sources.chronicle.excludedConsolidated, 0)
  assert.equal(inactiveView.receipt.omissions.policy.consolidatedChronicleRows, 0)
  assert.deepEqual(inactiveView.receipt.omissions.policy.templateInactiveTables, ['chronicle'])
  assert.ok(!inactiveView.chunks.join('\n').includes('<记忆回溯>'))
})

test('LLM 逻辑召回策略：候选包含已归纳纪要，只渲染选中的纪要且不注入大总结', () => {
  const snapshot = sampleSnapshot({ hiddenRowIds: ['AM0001'] })
  assert.equal(getMemoryStrategy('llm').id, 'llm')
  const view = buildMemoryView({
    snapshot,
    scanText: '林默',
    strategy: 'llm',
    recall: { selected: [{ code: 'AM0001', reason: '茶馆旧事' }] },
  })
  assert.equal(view.strategy, 'llm')
  assert.equal(view.strategyLabel, 'LLM 逻辑召回')
  const text = view.chunks.join('\n\n')
  // AM0001 已被经典归纳，但 LLM 策略的候选包含全部纪要，仍可被召回。
  assert.ok(text.includes('第一段正文。'))
  assert.ok(!text.includes('第二段正文。'))
  assert.ok(text.includes('<记忆回溯>'))
  assert.ok(!text.includes('<大总结>'))
  assert.ok(!text.includes('第一阶段已经完整归纳。'))
  assert.ok(text.includes('<已登场角色>'))
  assert.ok(text.includes('# 重要角色表'))
  assert.deepEqual(view.receipt.sources.chronicle, { total: 2, injected: 1, excludedConsolidated: 0 })
  assert.deepEqual(view.receipt.sources.bigSummaries, { total: 1, injected: 0 })
  assert.equal(view.receipt.omissions.policy.excludedBigSummaries, 1)

  // 合法空清单也是成功：没有纪要正文，但其它经典来源照常。
  const empty = buildMemoryView({
    snapshot,
    scanText: '林默',
    strategy: 'llm',
    recall: { selected: [] },
  })
  const emptyText = empty.chunks.join('\n\n')
  assert.ok(!emptyText.includes('第一段正文。') && !emptyText.includes('第二段正文。'))
  assert.ok(!emptyText.includes('<记忆回溯>'))
  assert.ok(!emptyText.includes('<大总结>'))
  assert.ok(emptyText.includes('# 重要角色表'))
  assert.equal(empty.receipt.sources.chronicle.injected, 0)
  assert.equal(empty.receipt.sources.bigSummaries.injected, 0)
})
