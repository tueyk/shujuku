import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RECENT_WINDOW_ROWS,
  MAX_SECTION_CHARS,
  MAX_TURN_RECORD_BYTES,
  applyRowDeleteToRecords,
  applyRowEditToRecords,
  buildDeltaRecord,
  buildSummaryPrompt,
  buildSummaryToolSchema,
  charCount,
  createClearedRecord,
  nextCodeIndex,
  normalizeNewRows,
  reconstructChronicle,
  recordByteLength,
  renderChronicleSection,
  validateDeltaData,
  validateRowFields,
  validateStoredRow,
  TIME_SPAN_PATTERN,
} from '../lib/chronicle.mjs'

function textOf(length, ch = '记') { return ch.repeat(length) }

function fields(overrides = {}) {
  return {
    time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
    location: '旧城区·茶馆',
    chronicle_text: textOf(240),
    summary: '茶馆会面获取线索',
    ...overrides,
  }
}

function row(code, overrides = {}) {
  return { ...fields(overrides), code_index: code }
}

function record(turn, textVersion, rows) {
  return {
    turn,
    textVersion,
    data: { version: 1, kind: 'chronicle-delta', throughTurn: turn, rows },
  }
}

test('纪要行校验：字段、时间跨度格式、正文字数与概览字数', () => {
  const ok = validateRowFields(fields())
  assert.equal(ok.time_span, '2026-03-15 09:00 ~ 2026-03-15 09:30')
  assert.equal(TIME_SPAN_PATTERN.test(ok.time_span), true)
  assert.equal(charCount(ok.chronicle_text), 240)
  assert.throws(() => validateRowFields({ ...fields(), time_span: '2026-03-15 09:00' }), /时间跨度格式/)
  assert.throws(() => validateRowFields({ ...fields(), location: '   ' }), /地点不能为空/)
  assert.throws(() => validateRowFields({ ...fields(), chronicle_text: textOf(239) }), /240–480/)
  assert.throws(() => validateRowFields({ ...fields(), chronicle_text: textOf(481) }), /240–480/)
  assert.throws(() => validateRowFields({ ...fields(), summary: textOf(31) }), /概览不能超过 30 字/)
  assert.throws(() => normalizeNewRows([]), /非空/)
  assert.throws(() => validateStoredRow({ ...fields(), code_index: 'AM1' }), /编码索引无效/)
})

test('编码索引按现有最大编号递增，并拒绝重复或越界', () => {
  assert.equal(nextCodeIndex([]), 'AM0001')
  assert.equal(nextCodeIndex([row('AM0001'), row('AM0003')]), 'AM0004')
  assert.throws(() => nextCodeIndex([row('AM0001'), row('AM0001')]), /编码索引重复/)
  assert.throws(() => nextCodeIndex([row('AM9999')]), /AM9999 上限/)
})

test('一次整理的增量记录：分配编码索引、组装并校验 64 KB 上限', () => {
  const existing = [row('AM0001'), row('AM0003')]
  const data = buildDeltaRecord({ existingRows: existing, newRows: [fields(), fields({ summary: '第二条概要' })], throughTurn: 5 })
  assert.equal(data.version, 1)
  assert.equal(data.kind, 'chronicle-delta')
  assert.equal(data.throughTurn, 5)
  assert.equal(data.nextCode, 6)
  assert.deepEqual(data.rows.map(r => r.code_index), ['AM0004', 'AM0005'])
  assert.ok(recordByteLength(data) < MAX_TURN_RECORD_BYTES)
  assert.throws(() => validateDeltaData({ ...data, rows: [data.rows[0], data.rows[0]] }), /编码索引重复/)
  assert.throws(() => validateDeltaData({ ...data, version: 2 }), /版本无效/)
  assert.throws(() => validateDeltaData({ ...data, nextCode: 5 }), /不能小于或等于已有最大编号/)
  const legacy = validateDeltaData({ version: 1, kind: 'chronicle-delta', throughTurn: 5, rows: data.rows })
  assert.equal(legacy.nextCode, undefined)
})

test('按轮增量记录还原为当前剧情线的纪要表', () => {
  const r1 = record(2, 'v1', [row('AM0001')])
  const r2 = record(4, 'v1', [row('AM0002'), row('AM0003')])
  const out = reconstructChronicle([r2, r1])
  assert.deepEqual(out.records.map(r => r.turn), [2, 4])
  assert.deepEqual(out.rows.map(r => r.code_index), ['AM0001', 'AM0002', 'AM0003'])
  assert.equal(out.coveredThrough, 4)
  assert.equal(out.nextCodeNumber, 4)
  assert.throws(() => reconstructChronicle([r1, record(3, 'v1', [row('AM0001')])]), /编码索引重复/)
  assert.throws(() => reconstructChronicle([r1, r1]), /多条纪要记录/)
  assert.throws(() => reconstructChronicle([{ ...r1, data: { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] } }]), /没有内容/)
})

test('清空记录：只允许 throughTurn 为 0 且没有行，还原时忽略其内容与进度', () => {
  const cleared = createClearedRecord()
  assert.deepEqual(cleared, { version: 1, kind: 'chronicle-delta', throughTurn: 0, rows: [] })
  assert.deepEqual(validateDeltaData(cleared), cleared)
  assert.deepEqual(reconstructChronicle([{ turn: 2, textVersion: 'v1', data: cleared }]), {
    records: [{ turn: 2, textVersion: 'v1', data: cleared }],
    rows: [],
    coveredThrough: 0,
    nextCodeNumber: 1,
  })
  const next = row('AM0001')
  const restored = reconstructChronicle([
    { turn: 2, textVersion: 'v1', data: cleared },
    record(4, 'v1', [next]),
  ])
  assert.deepEqual(restored.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(restored.coveredThrough, 4)
  assert.throws(() => validateDeltaData({ ...cleared, rows: [next] }), /已清空的纪要记录不能包含内容/)
  assert.throws(() => validateDeltaData({ ...cleared, throughTurn: 1 }), /没有内容/)
})

test('删除单条纪要：只移除该行，保留进度，被删编号不复用', () => {
  const r1 = record(2, 'v1', [row('AM0001')])
  const r2 = record(4, 'v1', [row('AM0002'), row('AM0003')])
  const deleted = applyRowDeleteToRecords([r1, r2], 'AM0003')
  assert.equal(deleted.record.turn, 4)
  assert.equal(deleted.record.textVersion, 'v1')
  assert.equal(deleted.row.code_index, 'AM0003')
  assert.deepEqual(deleted.data.rows.map(item => item.code_index), ['AM0002'])
  assert.equal(deleted.data.throughTurn, 4)
  assert.equal(deleted.data.nextCode, 4)
  assert.equal(r2.data.rows.length, 2) // 入参不被原地修改

  const after = reconstructChronicle([r1, { ...r2, data: deleted.data }])
  assert.deepEqual(after.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.equal(after.coveredThrough, 4)
  assert.equal(after.nextCodeNumber, 4)
  const next = buildDeltaRecord({
    existingRows: after.rows,
    newRows: [fields({ summary: '删除后新增' })],
    throughTurn: 5,
    nextCode: after.nextCodeNumber,
  })
  assert.equal(next.rows[0].code_index, 'AM0004')

  // 删除记录中唯一的一行：保留该轮进度水位，仍允许以后继续编号
  const only = record(6, 'v1', [row('AM0005')])
  const empty = applyRowDeleteToRecords([only], 'AM0005')
  assert.deepEqual(empty.data, {
    version: 1, kind: 'chronicle-delta', throughTurn: 6, nextCode: 6, rows: [],
  })
  const emptyChronicle = reconstructChronicle([{ ...only, data: empty.data }])
  assert.deepEqual(emptyChronicle.rows, [])
  assert.equal(emptyChronicle.coveredThrough, 6)
  assert.equal(emptyChronicle.nextCodeNumber, 6)
  const nextAfterEmpty = buildDeltaRecord({
    existingRows: emptyChronicle.rows,
    newRows: [fields()],
    throughTurn: 7,
    nextCode: emptyChronicle.nextCodeNumber,
  })
  assert.equal(nextAfterEmpty.rows[0].code_index, 'AM0006')

  assert.throws(() => applyRowDeleteToRecords([r1, r2], 'AM1'), /编码索引无效/)
  assert.throws(() => applyRowDeleteToRecords([r1, r2], 'AM9999'), /未找到/)
})

test('编辑某条纪要只改所在按轮记录', () => {
  const r1 = record(2, 'v1', [row('AM0001')])
  const r2 = record(4, 'v1', [row('AM0002', { summary: '第二条概要' }), row('AM0003', { summary: '第三条概要' })])
  const next = applyRowEditToRecords([r1, r2], 'AM0002', { summary: '改过的概览', location: '城东·诊所' })
  assert.equal(next.record.turn, 4)
  assert.equal(next.record.textVersion, 'v1')
  assert.equal(next.row.summary, '改过的概览')
  assert.equal(next.data.rows[0].summary, '改过的概览')
  assert.equal(next.data.rows[1].summary, '第三条概要')
  assert.equal(r2.data.rows[0].summary, '第二条概要') // 入参不被原地修改
  assert.throws(() => applyRowEditToRecords([r1, r2], 'AM0002', { code_index: 'AM0009' }), /编码索引不能修改/)
  assert.throws(() => applyRowEditToRecords([r1, r2], 'AM9999', { summary: 'x' }), /未找到/)
  assert.throws(() => applyRowEditToRecords([r1, r2], 'AM0002', { chronicle_text: '太短' }), /240–480/)
  assert.throws(() => applyRowEditToRecords([r1, r2], 'AM0002', {}), /没有要修改的内容/)
})

test('注入文本：最近窗口 15 条、按时间顺序、不超 8000 字', () => {
  assert.equal(renderChronicleSection([]), '')
  const rows = Array.from({ length: 20 }, (_, i) => row(`AM${String(i + 1).padStart(4, '0')}`, { summary: `第${i + 1}条概览` }))
  const text = renderChronicleSection(rows)
  assert.ok(RECENT_WINDOW_ROWS === 15)
  assert.ok(text.length <= MAX_SECTION_CHARS)
  assert.ok(text.includes('[AM0006]'))
  assert.ok(text.includes('[AM0020]'))
  assert.ok(!text.includes('[AM0005]'))
  assert.ok(text.includes('另有 5 条更早的纪要未列出'))
  assert.ok(text.indexOf('[AM0006]') < text.indexOf('[AM0007]'))
  assert.ok(text.indexOf('[AM0020]') < text.indexOf('另有 5 条'))

  const longRows = Array.from({ length: 15 }, (_, i) => row(`AM${String(i + 1).padStart(4, '0')}`, { chronicle_text: textOf(480) }))
  const longText = renderChronicleSection(longRows)
  assert.ok(longText.length <= MAX_SECTION_CHARS)
  assert.ok(longText.includes('[AM0015]'))
  assert.ok(!longText.includes('[AM0001]'))
  const selectedCount = (longText.match(/^- \[AM\d{4}\]/gm) || []).length
  assert.ok(selectedCount >= 1 && selectedCount < 15)
  assert.ok(longText.includes(`另有 ${15 - selectedCount} 条更早的纪要未列出`))
})

test('整理工单提示词包含字段规则、完整已有可见纪要与新增剧情', () => {
  const rows = [row('AM0001'), row('AM0002'), row('AM0003'), row('AM0004')]
  const prompt = buildSummaryPrompt({
    rows,
    storyTurns: [
      { turn: 5, input: '推开茶馆的门', text: '门轴发出轻响，掌柜抬头。' },
      { turn: 6, input: '询问失踪货物', text: '掌柜递出一本旧账册。' },
    ],
    fromTurn: 5,
    toTurn: 6,
  })
  assert.ok(prompt.includes('纪要表'))
  assert.ok(prompt.includes('chronicle_submit'))
  assert.ok(prompt.includes('240–480'))
  assert.ok(prompt.includes('YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM'))
  assert.ok(prompt.includes('甲龙历407年10月20日'))
  assert.ok(prompt.includes('0407-10-20'))
  assert.ok(prompt.includes('不得用现实公历日期'))
  assert.ok(prompt.includes('不要填 2024-01-01'))
  assert.ok(prompt.includes('起始第 5 轮，结束第 6 轮'))
  assert.ok(prompt.includes('编号可能不连续'))
  assert.ok(prompt.includes('推开茶馆的门'))
  assert.ok(prompt.includes('旧账册'))
  assert.ok(prompt.includes('已有可见纪要（完整列表'))
  assert.ok(prompt.includes('[AM0001]'))
  assert.ok(prompt.includes('[AM0002]'))
  assert.ok(prompt.includes('[AM0004]'))
  assert.ok(prompt.indexOf('[AM0001]') < prompt.indexOf('[AM0002]'))
  assert.ok(prompt.indexOf('[AM0002]') < prompt.indexOf('[AM0004]'))
  assert.ok(prompt.includes('纪要正文：'))
  // 大总结阈值不裁剪可见纪要提示：四条都对模型可见，才能完整归纳。
  const fullPrompt = buildSummaryPrompt({
    rows,
    recentChronicleRows: 2,
    storyTurns: [{ turn: 7, input: '继续', text: '正文' }],
    fromTurn: 7,
    toTurn: 7,
  })
  for (const marker of ['[AM0001]', '[AM0002]', '[AM0003]', '[AM0004]']) {
    assert.ok(fullPrompt.includes(marker), `完整可见纪要应包含 ${marker}`)
  }
  assert.ok(prompt.includes('全局数据表'))
  assert.ok(prompt.includes('尚未建立全局状态'))
  assert.ok(prompt.includes('global_state'))
  assert.ok(prompt.includes('主角信息表'))
  assert.ok(prompt.includes('尚未建立主角信息'))
  assert.ok(prompt.includes('protagonist'))
  assert.ok(prompt.includes('选项表'))
  assert.ok(prompt.includes('尚未生成选项'))
  assert.ok(prompt.includes('options'))
  assert.ok(prompt.includes('主角技能表'))
  assert.ok(prompt.includes('尚未记录主角技能'))
  assert.ok(prompt.includes('protagonist_skills'))
  assert.ok(prompt.includes('背包物品表'))
  assert.ok(prompt.includes('尚未记录背包物品'))
  assert.ok(prompt.includes('inventory'))
  assert.ok(prompt.includes('任务与事件表'))
  assert.ok(prompt.includes('尚未记录任务与事件'))
  assert.ok(prompt.includes('quests'))
  assert.ok(prompt.includes('重要角色表'))
  assert.ok(prompt.includes('尚未记录重要角色'))
  assert.ok(prompt.includes('important_characters'))
  const withGlobal = buildSummaryPrompt({
    rows,
    storyTurns: [{ turn: 7, input: '继续前行', text: '主角走向城东。' }],
    fromTurn: 7,
    toTurn: 7,
    globalState: {
      current_location: '旧城区·茶馆', cur_time: '0407-10-20 09:00', prev_scene_time: null, elapsed_time: '0分',
    },
  })
  assert.ok(withGlobal.includes('当前地点：旧城区·茶馆'))
  assert.ok(withGlobal.includes('当前时间：0407-10-20 09:00'))
  assert.ok(withGlobal.includes('上轮场景时间：（无）'))
  assert.ok(withGlobal.includes('已经过的时间：0分'))
  const schema = buildSummaryToolSchema()
  assert.equal(schema.properties.global_state.type, 'object')
  for (const key of ['current_location', 'baseline_time', 'elapsed_time']) {
    assert.ok(schema.properties.global_state.properties[key])
  }
  assert.equal(schema.properties.global_state.properties.cur_time, undefined)
  assert.equal(schema.properties.global_state.properties.prev_scene_time, undefined)
  assert.deepEqual(schema.properties.global_state.required, ['current_location', 'elapsed_time'])
  assert.deepEqual(schema.required, ['rows', 'global_state', 'protagonist', 'options', 'protagonist_skills', 'inventory', 'quests', 'important_characters'])
  assert.equal(schema.properties.protagonist_skills.type, 'array')
  for (const key of ['skill_name', 'skill_type', 'skill_level', 'effect_desc']) {
    assert.ok(schema.properties.protagonist_skills.items.properties[key])
  }
  assert.deepEqual(schema.properties.protagonist_skills.items.properties.skill_type.enum, ['主动', '被动'])
  assert.equal(schema.properties.inventory.type, 'array')
  for (const key of ['item_name', 'quantity', 'description', 'category']) {
    assert.ok(schema.properties.inventory.items.properties[key])
  }
  assert.equal(schema.properties.inventory.items.properties.quantity.type, 'integer')
  assert.equal(schema.properties.quests.type, 'array')
  for (const key of ['quest_name', 'quest_type', 'issuer', 'detail_desc', 'current_progress', 'time_limit', 'reward', 'penalty']) {
    assert.ok(schema.properties.quests.items.properties[key])
  }
  assert.deepEqual(schema.properties.quests.items.properties.quest_type.enum, ['主线任务', '支线任务'])
  assert.equal(schema.properties.important_characters.type, 'array')
  for (const key of ['name', 'gender_age', 'brief_intro', 'appearance', 'key_items', 'is_absent', 'past_experience']) {
    assert.ok(schema.properties.important_characters.items.properties[key])
  }
  assert.deepEqual(schema.properties.important_characters.items.properties.is_absent.enum, ['是', '否'])
  assert.equal(schema.properties.options.type, 'object')
  for (const key of ['option_1', 'option_2', 'option_3', 'option_4']) {
    assert.ok(schema.properties.options.properties[key])
  }
  assert.equal(schema.properties.protagonist.type, 'object')
  for (const key of ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality']) {
    assert.ok(schema.properties.protagonist.properties[key])
  }
})

test('64 KB 测算：单条 480 字增量远低于上限，整表快照累计后会超限', () => {
  const data = buildDeltaRecord({ existingRows: [], newRows: [fields({ chronicle_text: textOf(480) })], throughTurn: 1 })
  const bytes = recordByteLength(data)
  assert.ok(bytes < 3 * 1024, `single 480-char delta is ${bytes} bytes`)
  const fortyFiveRows = Array.from({ length: 45 }, (_, i) => row(`AM${String(i + 1).padStart(4, '0')}`, { chronicle_text: textOf(480) }))
  const fullSnapshot = { version: 1, kind: 'chronicle-delta', throughTurn: 45, rows: fortyFiveRows }
  // 45 条 × 480 字的整表快照会超过 64 KB；所以首版按轮只存本次新增，而不是每轮存整表。
  assert.ok(recordByteLength(fullSnapshot) > MAX_TURN_RECORD_BYTES, `45-row snapshot is ${recordByteLength(fullSnapshot)} bytes`)
  assert.throws(() => buildDeltaRecord({ existingRows: [], newRows: fortyFiveRows.map(({ code_index, ...rest }) => rest), throughTurn: 45 }), /64 KB/)
})

test('大总结提示词提供全部整理前可见纪要，不受阈值或最后三条限制，且不丢更早正文', () => {
  const rows = [1, 2, 3, 4].map(index => row(`AM000${index}`, {
    summary: `独有概览${index}`,
    chronicle_text: `独有正文${index}`.padEnd(240, '甲'),
  }))
  const prompt = buildSummaryPrompt({
    rows,
    recentChronicleRows: 2,
    bigSummaries: [{ row_id: 1, summary_text: '旧总结原文' }],
    storyTurns: [{ turn: 5, input: '继续', text: '本轮正文' }],
    fromTurn: 5,
    toTurn: 5,
  })
  assert.ok(prompt.includes('已有可见纪要（完整列表'))
  let cursor = -1
  for (let index = 1; index <= 4; index += 1) {
    const marker = `[AM000${index}]`
    const position = prompt.indexOf(marker, cursor + 1)
    assert.ok(position > cursor, `应按时间顺序包含 ${marker}`)
    cursor = position
    assert.ok(prompt.includes(`独有概览${index}`))
    assert.ok(prompt.includes(`独有正文${index}`))
  }
  assert.ok(prompt.includes('旧总结原文'))
})
