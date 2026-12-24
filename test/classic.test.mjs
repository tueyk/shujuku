import test from 'node:test'
import assert from 'node:assert/strict'
import { packTurnData } from '../lib/storage.mjs'
import {
  RECENT_CHRONICLE_ROWS_DEFAULT,
  HISTORY_ROUNDS_DEFAULT,
  appendBigSummaryAdditions,
  bigSummaryRowsFromHost,
  buildClassicBackfillPrompt,
  classicMemoryFromHost,
  classicModeInitializedFromHost,
  createBigSummaryDelta,
  createClassicModeState,
  createClassicState,
  createClearedBigSummaryDelta,
  hiddenRowIdsFromHost,
  hiddenRowsAfterBigSummary,
  nextBigSummaryRowId,
  normalizeBigSummaryDelta,
  normalizeClassicMode,
  normalizeClassicSettings,
  normalizeHiddenRowIds,
  parseClassicBigSummaryResponse,
  planClassicBackfill,
  readClassicSettingsFromPluginData,
  validateClassicSettingsPatch,
  writeClassicSettingsToPluginData,
} from '../lib/classic.mjs'

function row(index) {
  return {
    code_index: `AM${String(index).padStart(4, '0')}`,
    time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
    location: '旧城区·茶馆',
    chronicle_text: `第${index}条纪要`.padEnd(240, '记'),
    summary: `第${index}条概览`,
  }
}

function hostRecord(turn, tables) {
  return { turn, textVersion: 'v1', data: packTurnData(tables) }
}

test('经典设置：默认 15 条与 5 轮，读取无效字段回退默认，保存保留其它字段并校验范围', () => {
  assert.equal(normalizeClassicSettings(null).recentChronicleRows, RECENT_CHRONICLE_ROWS_DEFAULT)
  assert.equal(normalizeClassicSettings(null).historyRounds, HISTORY_ROUNDS_DEFAULT)
  assert.deepEqual(readClassicSettingsFromPluginData(null), { recentChronicleRows: 15, historyRounds: 5 })
  assert.deepEqual(readClassicSettingsFromPluginData({ classicSettings: { recentChronicleRows: 999, historyRounds: 0, extra: true } }), { recentChronicleRows: 15, historyRounds: 0 })
  const original = {
    theme: 'dark',
    injection: { cards: [{ cardId: 'card-1', disabled: ['quests'] }] },
    classicSettings: { version: 1, recentChronicleRows: 15, historyRounds: 5, note: 'keep' },
  }
  const next = writeClassicSettingsToPluginData(original, { recentChronicleRows: 20, historyRounds: 0 })
  assert.equal(original.classicSettings.recentChronicleRows, 15)
  assert.equal(next.theme, 'dark')
  assert.deepEqual(next.injection, original.injection)
  assert.deepEqual(next.classicSettings, { version: 1, recentChronicleRows: 20, historyRounds: 0, note: 'keep' })
  assert.throws(() => validateClassicSettingsPatch({ recentChronicleRows: 0 }), /可见纪要窗口必须是 1–200/)
  assert.throws(() => validateClassicSettingsPatch({ historyRounds: 101 }), /保留正文轮数必须是 0–100/)
  assert.throws(() => validateClassicSettingsPatch({ historyRounds: 1.5 }), /保留正文轮数必须是 0–100/)
  assert.throws(() => validateClassicSettingsPatch({}), /没有要修改/)
})

test('大总结增量：按轮聚合、清空标记重置旧总结、追加保留清空标记且行号递增', () => {
  const first = createBigSummaryDelta([{ row_id: 1, summary_text: '第一阶段总结' }])
  const second = appendBigSummaryAdditions(first, [{ row_id: 2, summary_text: '第二阶段总结' }])
  assert.deepEqual(second.additions.map(row => row.row_id), [1, 2])
  const cleared = appendBigSummaryAdditions(createClearedBigSummaryDelta(), [{ row_id: 3, summary_text: '重置后的总结' }])
  assert.equal(cleared.cleared, true)
  const records = [
    hostRecord(2, { classicSummary: first }),
    hostRecord(4, { classicSummary: second }),
    hostRecord(5, { classicSummary: createClearedBigSummaryDelta() }),
  ]
  assert.deepEqual(bigSummaryRowsFromHost(records).map(row => row.summary_text), [])
  const afterReset = [
    hostRecord(2, { classicSummary: first }),
    hostRecord(5, { classicSummary: cleared }),
  ]
  assert.deepEqual(bigSummaryRowsFromHost(afterReset).map(row => row.summary_text), ['重置后的总结'])
  assert.equal(nextBigSummaryRowId(bigSummaryRowsFromHost(afterReset)), 4)
  assert.deepEqual(appendBigSummaryAdditions(null, [{ row_id: 1, summary_text: '新总结' }]).additions.length, 1)
  assert.throws(() => normalizeBigSummaryDelta({ version: 1, kind: 'classic-big-summary-delta', additions: [] }), /没有内容/)
  assert.throws(() => normalizeBigSummaryDelta({ ...createBigSummaryDelta([{ row_id: 1, summary_text: '总结' }]), additions: [{ row_id: 1, summary_text: '重复' }, { row_id: 1, summary_text: '再重复' }] }), /行号重复/)
  assert.throws(() => normalizeBigSummaryDelta({ ...createBigSummaryDelta([{ row_id: 1, summary_text: '总结' }]), additions: [{ row_id: 2, summary_text: '   ' }] }), /不能为空/)
})

test('隐藏状态：只隐藏写入前已可见的旧纪要，新写入同行不隐藏；按轮读取最后一份完整状态', () => {
  const rows = [row(1), row(2), row(3)]
  const first = hiddenRowsAfterBigSummary(rows.slice(0, 2), [])
  assert.deepEqual(first, ['AM0001', 'AM0002'])
  const second = hiddenRowsAfterBigSummary([rows[2]], first)
  assert.deepEqual(second, ['AM0001', 'AM0002', 'AM0003'])
  assert.deepEqual(hiddenRowsAfterBigSummary([], []), [])
  const records = [
    hostRecord(2, { classicState: createClassicState(['AM0001']) }),
    hostRecord(4, { classicState: createClassicState(['AM0001', 'AM0002']) }),
    hostRecord(5, { classicState: createClassicState([]) }),
  ]
  assert.deepEqual(hiddenRowIdsFromHost(records), [])
  assert.deepEqual(hiddenRowIdsFromHost(records.slice(0, 2)), ['AM0001', 'AM0002'])
  assert.deepEqual(normalizeHiddenRowIds(['AM0002', 'AM0001', 'AM0002']), ['AM0001', 'AM0002'])
  assert.throws(() => normalizeHiddenRowIds(['bad']), /编码无效/)
  const memory = classicMemoryFromHost(records.slice(0, 2), rows)
  assert.deepEqual(memory.visibleRows.map(item => item.code_index), ['AM0003'])
  assert.deepEqual(memory.bigSummaries, [])
  assert.equal(memory.initialized, false)
  const modeRecords = [
    hostRecord(2, { classicMode: createClassicModeState() }),
    hostRecord(4, { classicMode: createClassicModeState() }),
  ]
  assert.equal(classicModeInitializedFromHost(modeRecords), true)
  assert.equal(classicModeInitializedFromHost(modeRecords.slice(1)), true)
  assert.equal(classicModeInitializedFromHost([]), false)
  assert.equal(classicMemoryFromHost(modeRecords, rows).initialized, true)
  assert.equal(classicMemoryFromHost(records.slice(0, 2), rows).initialized, false)
  assert.deepEqual(normalizeClassicMode({ version: 1, kind: 'classic-mode', initialized: true }), createClassicModeState())
  assert.throws(() => normalizeClassicMode({ version: 1, kind: 'classic-mode', initialized: false }), /标记无效/)

  const resetHostRecord = hostRecord(2, { classicSummary: createClearedBigSummaryDelta(), classicState: createClassicState([]) })
  const afterReset = classicMemoryFromHost([resetHostRecord], rows)
  assert.deepEqual(afterReset.hiddenRowIds, [])
  assert.deepEqual(afterReset.visibleRows.map(item => item.code_index), ['AM0001', 'AM0002', 'AM0003'])
  assert.deepEqual(afterReset.bigSummaries, [])
})

test('补总结计划：按上游 batchSize=clamp(N,5,25) 分块，只溢出最早部分；提示词纯文本总结解析', () => {
  const rows = Array.from({ length: 60 }, (_, index) => row(index + 1))
  const plan = planClassicBackfill({ rows, recentChronicleRows: 15 })
  assert.equal(plan.needed, true)
  assert.equal(plan.overflowRows.length, 45)
  assert.equal(plan.recentRows.length, 15)
  assert.deepEqual(plan.batches.map(batch => batch.length), [15, 15, 15])
  const small = planClassicBackfill({ rows: Array.from({ length: 10 }, (_, index) => row(index + 1)), recentChronicleRows: 3 })
  assert.deepEqual(small.batches.map(batch => batch.length), [5, 2])
  const large = planClassicBackfill({ rows: Array.from({ length: 80 }, (_, index) => row(index + 1)), recentChronicleRows: 50 })
  assert.deepEqual(large.batches.map(batch => batch.length), [25, 5])
  const none = planClassicBackfill({ rows, recentChronicleRows: 60 })
  assert.equal(none.needed, false)
  const prompt = buildClassicBackfillPrompt({ batchRows: rows.slice(0, 2), batchIndex: 0, totalBatches: 2 })
  assert.ok(prompt.includes('1/2'))
  assert.ok(prompt.includes('AM0001') && prompt.includes('AM0002'))
  assert.equal(parseClassicBigSummaryResponse('  第一段总结。  '), '第一段总结。')
  assert.equal(parseClassicBigSummaryResponse('```\n第二段总结\n```'), '第二段总结')
  assert.equal(parseClassicBigSummaryResponse('{"summary":"第三段总结"}'), '第三段总结')
  assert.throws(() => parseClassicBigSummaryResponse('   '), /空大总结/)
})
