import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LLM_RECALL_DEFAULT_LIMIT,
  LLM_RECALL_TIMEOUT_MS,
  buildRecallPrompt,
  parseRecallResponse,
} from '../lib/memory/llm-recall.mjs'

const rows = [
  {
    code_index: 'AM0001',
    time_span: '0407-10-20 09:00 ~ 10:30',
    location: '旧城区·茶馆',
    summary: '茶馆会面',
    chronicle_text: '完整正文不应进入目录。',
  },
  {
    code_index: 'AM0002',
    time_span: '0407-10-20 10:30 ~ 11:00',
    location: '城东·诊所',
    summary: '诊所线索',
    chronicle_text: '第二条完整正文。',
  },
]

test('LLM 召回目录：含全部候选的编码/时间/地点/概要，不含纪要正文和玩家输入以外的杂项', () => {
  const built = buildRecallPrompt({ rows, input: '我想查茶馆那天的线索', limit: 7 })
  assert.equal(built.candidateCount, 2)
  assert.ok(built.catalogChars > 0)
  assert.equal(LLM_RECALL_DEFAULT_LIMIT, 20)
  assert.equal(LLM_RECALL_TIMEOUT_MS, 25000)
  assert.ok(built.prompt.includes('AM0001'))
  assert.ok(built.prompt.includes('AM0002'))
  assert.ok(built.prompt.includes('茶馆会面'))
  assert.ok(built.prompt.includes('诊所线索'))
  assert.ok(built.prompt.includes('我想查茶馆那天的线索'))
  assert.ok(built.prompt.includes('最多选择 7 条'))
  assert.ok(!built.prompt.includes('完整正文不应进入目录。'))
  assert.ok(!built.prompt.includes('第二条完整正文。'))

  const invalidRows = buildRecallPrompt({
    rows: [{ code_index: 'BAD', summary: '无编码' }, ...rows],
    input: '',
  })
  assert.equal(invalidRows.candidateCount, 2)
  assert.ok(!invalidRows.prompt.includes('BAD'))
})

test('LLM 召回解析：接受带理由的 AM 编码、去重并保持模型顺序，限制条数', () => {
  const parsed = parseRecallResponse({
    text: '说明文字\n<recall>AM0002(诊所线索；旧事), AM0001（茶馆会面）, AM0002(重复), AM9999(不存在), AM0001(再次重复)</recall>',
    rows,
  })
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.selected, [
    { code: 'AM0002', reason: '诊所线索；旧事' },
    { code: 'AM0001', reason: '茶馆会面' },
  ])

  const limited = parseRecallResponse({
    text: '<recall>AM0001(一), AM0002(二)</recall>',
    rows,
    limit: 1,
  })
  assert.deepEqual(limited.selected, [{ code: 'AM0001', reason: '一' }])
})

test('LLM 召回解析：空清单成功；缺标签、未闭合、无有效编码均失败', () => {
  assert.deepEqual(parseRecallResponse({ text: '<recall></recall>', rows }), { ok: true, selected: [] })
  assert.deepEqual(parseRecallResponse({ text: '<recall>   \n  </recall>', rows }), { ok: true, selected: [] })
  assert.deepEqual(parseRecallResponse({ text: '没有标签 AM0001(理由)', rows }), { ok: false, reason: 'missing_recall_tag' })
  assert.deepEqual(parseRecallResponse({ text: '<recall>AM0001(未闭合', rows }), { ok: false, reason: 'missing_recall_tag' })
  assert.deepEqual(parseRecallResponse({ text: '<recall>无</recall>', rows }), { ok: false, reason: 'no_valid_codes' })
  assert.deepEqual(parseRecallResponse({ text: '<recall>AM9999(不存在)</recall>', rows }), { ok: false, reason: 'no_valid_codes' })
  assert.deepEqual(parseRecallResponse({ text: '', rows }), { ok: false, reason: 'missing_recall_tag' })
})
