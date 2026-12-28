import test from 'node:test'
import assert from 'node:assert/strict'
import { buildInjectionBlocks, buildInjectionChunks } from '../lib/injection.mjs'
import { collectMemorySources } from '../lib/memory/sources.mjs'
import { DEFAULT_MEMORY_STRATEGY, MEMORY_STRATEGIES, getMemoryStrategy } from '../lib/memory/strategy.mjs'
import { buildMemoryView } from '../lib/memory/view.mjs'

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
  assert.deepEqual(sources.chronicle.hiddenRowIds, ['AM0001'])
  assert.equal(sources.bigSummaries.length, 1)

  const text = buildMemoryView({ snapshot }).chunks.join('\n\n')
  assert.ok(!text.includes('第一段正文'))
  assert.ok(text.includes('第二段正文'))
  assert.ok(text.includes('<大总结>'))
  assert.ok(text.includes('第一阶段已经完整归纳。'))
})

test('记忆策略：注册表冻结，未知策略明确报错', () => {
  assert.ok(Object.isFrozen(MEMORY_STRATEGIES))
  assert.equal(getMemoryStrategy().id, 'classic')
  assert.equal(getMemoryStrategy('classic').id, 'classic')
  assert.throws(() => buildMemoryView({ strategy: 'no-such-strategy' }), /未知的记忆策略：no-such-strategy/)
  assert.throws(() => getMemoryStrategy('constructor'), /未知的记忆策略/)
})
