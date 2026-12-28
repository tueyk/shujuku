import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_INJECTION_CHARS,
  MAX_INJECTION_SECTIONS,
  TOGGLEABLE_TABLE_KEYS,
  buildInjectionBlocks,
  buildInjectionChunks,
  characterKeywords,
  findCharacterMatches,
  findChronicleMatches,
  injectionSettingsView,
  normalizeDisabledTables,
  packInjectionBlocks,
  readDisabledTablesFromPluginData,
  writeDisabledTablesToPluginData,
} from '../lib/injection.mjs'

function snapshot(overrides = {}) {
  return {
    chronicle: {
      rows: [
        {
          code_index: 'AM0001', time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
          location: '旧城区·茶馆', chronicle_text: '主角在茶馆与掌柜会面。', summary: '茶馆会面',
        },
        {
          code_index: 'AM0002', time_span: '2026-03-15 09:30 ~ 2026-03-15 10:00',
          location: '旧城区·茶馆', chronicle_text: '掌柜拿出缺页账册。', summary: '账册缺页',
        },
      ],
    },
    globalState: {
      current_location: '旧城区·茶馆', cur_time: '2026-03-15 10:00',
      prev_scene_time: '2026-03-15 09:30', elapsed_time: '30分',
    },
    protagonist: {
      char_name: '沈砚', gender_age: '男，27岁', appearance: '瘦高，左手旧伤',
      occupation: '调查员', past_experience: '曾在档案室任职', personality: '谨慎',
    },
    options: {
      option_1: '打听货物去向', option_2: '查看账册', option_3: '观察来客', option_4: '暂留茶馆',
    },
    protagonistSkills: {
      rows: [{ skill_name: '野外急救', skill_type: '主动', skill_level: '熟练', effect_desc: '处理外伤' }],
    },
    inventory: {
      rows: [{ item_name: '铜钥匙', quantity: 1, description: '档案室侧门钥匙', category: '关键物品' }],
    },
    quests: {
      rows: [{
        quest_name: '核查失窃案', quest_type: '主线任务', issuer: '老周', detail_desc: '查明物资去向',
        current_progress: '刚接手', time_limit: '3天', reward: '线索', penalty: '失去信任',
      }],
    },
    importantCharacters: {
      rows: [{
        name: '林默（已死亡）', gender_age: '男/32', brief_intro: '城东诊所医师',
        appearance: '短发戴眼镜', key_items: '旧药箱;诊所钥匙', is_absent: '是', past_experience: '长期行医',
      }],
    },
    ...overrides,
  }
}

test('注入表清单：纪要表锁定，七张表可关闭；非法键、重复与纪要表键会被归一化丢弃', () => {
  assert.deepEqual(TOGGLEABLE_TABLE_KEYS, [
    'globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters',
  ])
  assert.deepEqual(normalizeDisabledTables([
    'chronicle', 'unknown', 'protagonist', 'protagonist', 42, null, 'inventory',
  ]), ['protagonist', 'inventory'])
  const view = injectionSettingsView(['protagonist', 'unknown'])
  assert.equal(view.available, true)
  assert.deepEqual(view.tables.map(table => [table.key, table.locked, table.inject]), [
    ['chronicle', true, true],
    ['globalState', false, true],
    ['protagonist', false, false],
    ['options', false, true],
    ['protagonistSkills', false, true],
    ['inventory', false, true],
    ['quests', false, true],
    ['importantCharacters', false, true],
  ])
  assert.deepEqual(injectionSettingsView([], { available: false, reason: '未绑定人物卡' }), {
    available: false, reason: '未绑定人物卡',
    tables: view.tables.map(table => ({ ...table, inject: true })),
  })
})

test('注入表清单跟随当前模板：删除的系统表不列出，改名、自定义表与固定大总结按模板显示', () => {
  const template = {
    sheets: [
      { key: 'globalState', builtin: true, name: '世界状态' },
      { key: 'protagonist', builtin: true, name: '主角' },
      { key: 'relations', builtin: false, name: '人物志' },
      { key: 'notes', builtin: false, name: '线索表' },
    ],
    removedBuiltins: ['chronicle', 'options', 'inventory', 'protagonistSkills', 'quests', 'importantCharacters'],
  }
  const view = injectionSettingsView(['protagonist', 'relations', 'custom_absent'], { template })
  assert.deepEqual(view.tables.map(table => [table.key, table.label, table.locked, table.inject]), [
    ['globalState', '世界状态表', false, true],
    ['protagonist', '主角表', false, false],
    ['relations', '人物志表', false, false],
    ['notes', '线索表', false, true],
    ['bigSummaries', '大总结', true, true],
  ])
  const withChronicle = injectionSettingsView([], {
    template: { sheets: [{ key: 'chronicle', builtin: true, name: '编年史' }, { key: 'options', builtin: true, name: '抉择' }] },
  })
  assert.deepEqual(withChronicle.tables.map(table => [table.key, table.label, table.locked]), [
    ['chronicle', '编年史表与大总结', true],
    ['options', '抉择表', false],
  ])
  assert.deepEqual(normalizeDisabledTables(['protagonist', 'relations', 'chronicle', 'Bad-Key', 'relations'], { allowCustom: true }), ['protagonist', 'relations'])
  const stored = writeDisabledTablesToPluginData({}, 'card-custom', ['protagonist', 'relations', 'chronicle'])
  assert.deepEqual(readDisabledTablesFromPluginData(stored, 'card-custom'), ['protagonist', 'relations'])
})

test('按卡存储：保留其它根字段与其它人物卡，关闭清空时移除该卡条目', () => {
  const original = { theme: 'dark', injection: { cards: [{ cardId: 'card-a', disabled: ['quests'] }] } }
  const next = writeDisabledTablesToPluginData(original, 'card-b', ['protagonist', 'chronicle', 'options'])
  assert.deepEqual(next.theme, 'dark')
  assert.deepEqual(readDisabledTablesFromPluginData(next, 'card-a'), ['quests'])
  assert.deepEqual(readDisabledTablesFromPluginData(next, 'card-b'), ['protagonist', 'options'])
  assert.equal(original.injection.cards.length, 1)
  const restored = writeDisabledTablesToPluginData(next, 'card-a', [])
  assert.deepEqual(readDisabledTablesFromPluginData(restored, 'card-a'), [])
  assert.deepEqual(readDisabledTablesFromPluginData(restored, 'card-b'), ['protagonist', 'options'])
  assert.equal(restored.injection.cards.some(card => card.cardId === 'card-a'), false)
})

test('注入渲染：六张最新表、经典常驻纪要正文、角色索引与关键词命中行按顺序生成', () => {
  const blocks = buildInjectionBlocks({ snapshot: snapshot(), scanText: '林默刚才提到 AM0002' })
  const text = blocks.join('\n\n')
  assert.ok(text.startsWith('<最新数据与记录>\n'))
  for (const title of ['# 全局数据表', '# 主角信息表', '# 选项表', '# 主角技能表', '# 背包物品表', '# 任务与事件表']) {
    assert.ok(text.includes(title), `应注入 ${title}`)
  }
  assert.ok(text.includes('| 野外急救 | 主动 | 熟练 | 处理外伤 |'))
  assert.ok(text.includes('| 铜钥匙 | 1 | 档案室侧门钥匙 | 关键物品 |'))
  assert.ok(text.includes('| 核查失窃案 | 主线任务 | 老周 | 查明物资去向 | 刚接手 | 3天 | 线索 | 失去信任 |'))
  assert.ok(!text.includes('<已发生的事件概览>'))
  assert.ok(text.includes('<记忆回溯>'))
  assert.ok(text.includes('| 2026-03-15 09:00 ~ 2026-03-15 09:30 | 旧城区·茶馆 | 主角在茶馆与掌柜会面。 | 茶馆会面 | AM0001 |'))
  assert.ok(text.includes('以下为已经登场过的角色：\n<已登场角色>\n| 姓名 | 一句话介绍 |'))
  assert.ok(text.includes('| 林默（已死亡） | 城东诊所医师 |'))
  assert.ok(text.includes('| 2026-03-15 09:30 ~ 2026-03-15 10:00 | 旧城区·茶馆 | 掌柜拿出缺页账册。 | 账册缺页 | AM0002 |'))
  assert.ok(text.includes('# 重要角色表'))
  assert.ok(text.includes('| 林默（已死亡） | 男/32 | 城东诊所医师 | 短发戴眼镜 | 旧药箱;诊所钥匙 | 是 | 长期行医 |'))
  assert.ok(text.indexOf('<最新数据与记录>') < text.indexOf('<记忆回溯>'))
  assert.ok(text.indexOf('<记忆回溯>') < text.indexOf('<已登场角色>'))
  assert.ok(text.indexOf('<已登场角色>') < text.indexOf('# 重要角色表'))
  assert.ok(text.indexOf('</记忆回溯>') < text.indexOf('# 重要角色表'))
})

test('注入渲染：关闭的表连同对应索引/关键词行一起不注入，经典纪要与大总结始终保留；空表不注入', () => {
  const disabled = ['protagonist', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters']
  const text = buildInjectionBlocks({
    snapshot: snapshot({
      options: { option_1: '仅一项', option_2: '', option_3: '', option_4: '' },
      protagonistSkills: { rows: [] },
      inventory: { rows: [] },
    }),
    disabled,
    scanText: '沈砚 林默 AM0001 AM0002',
  }).join('\n\n')
  assert.ok(text.includes('# 全局数据表'))
  assert.ok(text.includes('# 选项表'))
  assert.ok(!text.includes('# 主角信息表'))
  assert.ok(!text.includes('# 主角技能表'))
  assert.ok(!text.includes('# 背包物品表'))
  assert.ok(!text.includes('# 任务与事件表'))
  assert.ok(!text.includes('<已登场角色>'))
  assert.ok(!text.includes('# 重要角色表'))
  assert.ok(!text.includes('林默'))
  assert.ok(text.includes('<记忆回溯>'))
  assert.ok(text.includes('AM0002'))
  assert.ok(text.includes('主角在茶馆与掌柜会面。'))

  const noChronicle = buildInjectionBlocks({
    snapshot: snapshot({ chronicle: { rows: [] }, options: null }),
    disabled: ['chronicle', 'globalState'],
  }).join('\n\n')
  assert.ok(noChronicle.includes('# 主角信息表'))
  assert.ok(!noChronicle.includes('# 全局数据表'))
  assert.ok(!noChronicle.includes('<记忆回溯>'))

  const empty = buildInjectionBlocks({ snapshot: { chronicle: { rows: [] } } })
  assert.deepEqual(empty, [])

  const withSummary = buildInjectionBlocks({
    snapshot: snapshot({ bigSummaries: [{ row_id: 1, summary_text: '旧阶段已经完整归纳。' }] }),
  }).join('\n\n')
  assert.ok(withSummary.includes('<大总结>\n| 总结 |\n|---|\n| 旧阶段已经完整归纳。 |\n</大总结>'))
  assert.ok(withSummary.indexOf('<记忆回溯>') < withSummary.indexOf('<大总结>'))
})

test('关键词匹配：纪要用编码索引，角色用姓名（含括号标注的简称，按逗号拆分）', () => {
  const rows = snapshot().chronicle.rows
  assert.deepEqual(findChronicleMatches(rows, '回想 am0002 的事').map(row => row.code_index), ['AM0002'])
  assert.deepEqual(findChronicleMatches(rows, '没有编码'), [])
  assert.deepEqual(characterKeywords('林默（已死亡）'), ['林默（已死亡）', '林默'])
  assert.deepEqual(characterKeywords('阿青, 阿青（幼年）'), ['阿青', '阿青（幼年）'])
  const characters = snapshot().importantCharacters.rows
  assert.deepEqual(findCharacterMatches(characters, '林默的旧药箱').map(row => row.name), ['林默（已死亡）'])
  assert.deepEqual(findCharacterMatches(characters, '周伯'), [])
})

test('Markdown 渲染转义竖线与换行，空行与空表不出现', () => {
  const text = buildInjectionBlocks({
    snapshot: snapshot({
      inventory: { rows: [
        { item_name: '甲|乙', quantity: 2, description: '第一行\n第二行', category: '' },
        { item_name: '', quantity: '', description: '', category: '' },
      ] },
    }),
  }).join('\n\n')
  assert.ok(text.includes('| 甲\\|乙 | 2 | 第一行<br>第二行 |  |'))
  assert.ok(!text.includes('|  |  |  |  |'))
})

test('分段：每段不超过 8000 字，拆表时重复表头且全部行保留；超上限时截在段边界并注明', () => {
  const manyRows = Array.from({ length: 120 }, (_, index) => ({
    item_name: `物品${String(index + 1).padStart(3, '0')}`,
    quantity: index + 1,
    description: `说明${index + 1}`.padEnd(220, '详'),
    category: '杂物',
  }))
  const snapshotLarge = snapshot({ inventory: { rows: manyRows } })
  const blocks = buildInjectionBlocks({ snapshot: snapshotLarge })
  const chunks = packInjectionBlocks(blocks)
  assert.ok(chunks.length > 1)
  assert.ok(chunks.length <= MAX_INJECTION_SECTIONS)
  assert.ok(chunks.every(chunk => chunk.length <= MAX_INJECTION_CHARS))
  const joined = chunks.join('\n\n')
  for (let index = 1; index <= manyRows.length; index += 1) {
    assert.ok(joined.includes(`物品${String(index).padStart(3, '0')}`), `应保留物品 ${index}`)
  }
  assert.ok(joined.includes('| 物品名称 | 数量 | 物品描述 | 分类 |\n|---'))
  assert.ok(joined.includes('# 背包物品表（续）'))
  assert.deepEqual(buildInjectionChunks({ snapshot: snapshotLarge }), chunks)

  const oversized = [
    'A'.repeat(5000),
    'B'.repeat(5000),
    'C'.repeat(5000),
  ]
  const packed = packInjectionBlocks(oversized, { maxChars: 8000, maxSections: 2 })
  assert.equal(packed.length, 2)
  assert.ok(packed.every(chunk => chunk.length <= 8000))
  assert.ok(packed[1].includes('（其余内容超过单轮注入上限，未列出的文本共 5000 字。）'))
})

test('超长大总结按安全边界拆成多段，每段不超过宿主 8000 字上限且内容不丢、表头重复', () => {
  for (const size of [8001, 20000, 63000]) {
    const chunks = buildInjectionChunks({
      snapshot: {
        chronicle: { rows: [] },
        bigSummaries: [{ row_id: 1, summary_text: '长'.repeat(size) }],
      },
    })
    assert.ok(chunks.length > 1, `${size} 字应拆成多段`)
    assert.ok(chunks.length <= MAX_INJECTION_SECTIONS)
    assert.ok(chunks.every(chunk => chunk.length <= MAX_INJECTION_CHARS), `${size} 字每段不得超过 8000`)
    assert.ok(chunks[0].startsWith('<大总结>'))
    assert.ok(chunks[chunks.length - 1].endsWith('</大总结>'))
    assert.ok(chunks.every(chunk => chunk.includes('| 总结 |\n|---|')))
    const joined = chunks.join('')
    assert.equal((joined.match(/长/g) || []).length, size)
  }

  // 竖线与换行会转义膨胀，拆分按转义后的渲染长度计算，仍须满足单段上限且不丢原字符。
  const tricky = ('甲|乙\n').repeat(3000)
  const trickyChunks = buildInjectionChunks({
    snapshot: { chronicle: { rows: [] }, bigSummaries: [{ row_id: 1, summary_text: tricky }] },
  })
  assert.ok(trickyChunks.length > 1)
  assert.ok(trickyChunks.every(chunk => chunk.length <= MAX_INJECTION_CHARS))
  const trickyText = trickyChunks.join('')
  assert.equal((trickyText.match(/甲/g) || []).length, 3000)
  assert.equal((trickyText.match(/乙/g) || []).length, 3000)
  assert.equal((trickyText.match(/\\\|/g) || []).length, 3000)
  assert.equal((trickyText.match(/<br>/g) || []).length, 3000)
})

test('注入渲染：自定义表可单独关闭，关闭后不附带该表数据，其它表不受影响', () => {
  const template = {
    sheets: [
      { key: 'protagonist', builtin: true, name: '主角', columns: [] },
      { key: 'relations', builtin: false, name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }] },
    ],
  }
  const snapshotCustom = snapshot({
    template,
    customTables: { relations: { rows: [{ name: '周伯', note: '茶馆掌柜' }] } },
  })
  const on = buildInjectionBlocks({ snapshot: snapshotCustom }).join('\n\n')
  assert.ok(on.includes('# 人物志表'))
  assert.ok(on.includes('周伯'))
  assert.ok(on.includes('# 主角信息表'))
  const off = buildInjectionBlocks({ snapshot: snapshotCustom, disabled: ['relations'] }).join('\n\n')
  assert.ok(!off.includes('人物志表'))
  assert.ok(!off.includes('周伯'))
  assert.ok(off.includes('# 主角信息表'))
})
