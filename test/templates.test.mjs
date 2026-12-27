import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILTIN_SHEETS,
  CUSTOM_TABLES_KEY,
  ROW_ID_FIELD,
  applyLocksToTables,
  computeDueSheets,
  customSheets,
  defaultTemplate,
  normalizeTemplate,
  normalizeUpdateSettings,
  readTemplateSelection,
  resolveTemplateForGame,
  validateUpdateSettingsPatch,
  migrateTablesForTemplate,
} from '../lib/templates.mjs'

test('normalizeTemplate：默认八表固定契约，自定义表校验列与初始行', () => {
  const base = normalizeTemplate(defaultTemplate())
  assert.equal(base.sheets.length, 8)
  assert.ok(base.sheets.every(sheet => sheet.builtin === true && sheet.update.auto === true))
  const tpl = normalizeTemplate({
    version: 1,
    sheets: [
      { key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }], initialRows: [{ name: '周伯' }], update: { auto: false, frequency: 2, skipFloors: 1 } },
      { key: 'chronicle', name: '剧情纪要', update: { skipFloors: 2 } },
    ],
  })
  assert.equal(tpl.sheets.length, 9)
  const custom = customSheets(tpl)[0]
  assert.equal(custom.name, '人物志')
  assert.equal(custom.update.auto, false)
  assert.equal(custom.update.frequency, 2)
  assert.equal(custom.initialRows[0].name, '周伯')
  assert.ok(custom.initialRows[0][ROW_ID_FIELD])
  assert.equal(tpl.sheets.find(sheet => sheet.key === 'chronicle').name, '剧情纪要')
  assert.equal(tpl.sheets.find(sheet => sheet.key === 'globalState').update.skipFloors, 0)
  assert.throws(() => normalizeTemplate({ version: 1, sheets: [{ key: 'Bad Key', name: 'x', columns: [{ key: 'a', name: 'A' }] }] }), /自定义表标识无效/)
  assert.throws(() => normalizeTemplate({ version: 1, sheets: [{ key: 't1', name: '人物志', columns: [{ key: 'a', name: 'A' }] }, { key: 't2', name: '人物志', columns: [{ key: 'a', name: 'A' }] }] }), /重名表/)
  assert.throws(() => normalizeTemplate({ version: 1, sheets: [{ key: 't1', name: '表一', columns: [{ key: 'a', name: 'A' }, { key: 'a', name: 'B' }] }] }), /列标识.*重复/)
  assert.throws(() => normalizeTemplate({ version: 1, sheets: [{ key: 't1', name: '表一', columns: [] }] }), /至少需要一列/)
  assert.throws(() => normalizeTemplate({ version: 2, sheets: [] }), /版本/)
})

test('resolveTemplateForGame：继承全局、指定预设与对局覆盖三层作用域', () => {
  const custom = normalizeTemplate({ version: 1, sheets: [{ key: 't1', name: '表一', columns: [{ key: 'a', name: 'A' }] }] })
  const library = { activePreset: '带表一', presets: { '带表一': custom, '另一套': defaultTemplate() } }
  const inherit = resolveTemplateForGame({}, {}, library)
  assert.equal(inherit.mode, 'inherit')
  assert.equal(inherit.presetName, '带表一')
  assert.equal(inherit.template.sheets.length, 9)
  const pinned = resolveTemplateForGame({}, { template: { mode: 'preset', presetName: '另一套' } }, library)
  assert.equal(pinned.mode, 'preset')
  assert.equal(pinned.template.sheets.length, 8)
  const override = resolveTemplateForGame({}, { template: { mode: 'override', snapshot: { version: 1, sheets: [{ key: 't9', name: '表九', columns: [{ key: 'a', name: 'A' }] }] } } }, library)
  assert.equal(override.mode, 'override')
  assert.equal(override.template.sheets.length, 9)
  assert.deepEqual(readTemplateSelection(null), { mode: 'inherit', presetName: '' })
})

test('migrateTablesForTemplate：同名表同名列继承，新列留空，新表用初始行，移除的表进入 dropped', () => {
  const oldTemplate = normalizeTemplate({ version: 1, sheets: [{ key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }], initialRows: [] }] })
  const newTemplate = normalizeTemplate({ version: 1, sheets: [{ key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }, { key: 'rank', name: '身份' }], initialRows: [] }] })
  const oldRow = { __rowId: 'r_old_1', name: '周伯', note: '掌柜' }
  const migrated = migrateTablesForTemplate({
    oldTables: { [CUSTOM_TABLES_KEY]: { relations: { rows: [oldRow] } } },
    oldTemplate,
    newTemplate,
  })
  const rows = migrated.tables[CUSTOM_TABLES_KEY].relations.rows
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, '周伯')
  assert.equal(rows[0].note, '掌柜')
  assert.equal(rows[0].rank, '')
  assert.equal(rows[0].__rowId, 'r_old_1')
  assert.deepEqual(migrated.dropped, [])

  // 去掉自定义表 → 列入 dropped，切回则用模板初始行
  const bare = normalizeTemplate({ version: 1, sheets: [] })
  const dropped = migrateTablesForTemplate({ oldTables: { [CUSTOM_TABLES_KEY]: { relations: { rows: [oldRow] } } }, oldTemplate, newTemplate: bare })
  assert.deepEqual(dropped.dropped, ['人物志'])
  assert.deepEqual(dropped.tables[CUSTOM_TABLES_KEY], {})

  const addedTemplate = normalizeTemplate({ version: 1, sheets: [{ key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }], initialRows: [{ name: '默认人' }] }] })
  const added = migrateTablesForTemplate({ oldTables: {}, oldTemplate: bare, newTemplate: addedTemplate })
  assert.deepEqual(added.added, ['人物志'])
  assert.equal(added.tables[CUSTOM_TABLES_KEY].relations.rows[0].name, '默认人')
})

test('applyLocksToTables：锁定行、列、单元格恢复旧值，不清掉未锁定改动', () => {
  const template = defaultTemplate()
  const oldTables = {
    globalState: { current_location: '茶馆', cur_time: '0407-10-20 09:00', elapsed_time: '0分' },
    protagonistSkills: { rows: [{ skill_name: '火球术', skill_type: '主动', skill_level: '入门', effect_desc: '伤害' }, { skill_name: '轻身', skill_type: '被动', skill_level: '入门', effect_desc: '' }] },
    [CUSTOM_TABLES_KEY]: { relations: { rows: [{ __rowId: 'r1', name: '周伯', note: '掌柜' }] } },
  }
  const candidateTables = {
    globalState: { current_location: '城外', cur_time: '0407-10-20 09:00', elapsed_time: '0分' },
    protagonistSkills: { rows: [{ skill_name: '火球术', skill_type: '主动', skill_level: '精通', effect_desc: '改写' }, { skill_name: '轻身', skill_type: '被动', skill_level: '熟练', effect_desc: '' }] },
    [CUSTOM_TABLES_KEY]: { relations: { rows: [{ __rowId: 'r1', name: '周伯', note: '改过的备注' }] } },
  }
  const locks = {
    globalState: { rows: [], cols: ['current_location'], cells: [] },
    protagonistSkills: { rows: ['火球术'], cols: [], cells: [] },
    relations: { rows: [], cols: [], cells: [['r1', 'note']] },
  }
  const customTemplate = normalizeTemplate(template)
  customTemplate.sheets.push({ key: 'relations', builtin: false, name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }], initialRows: [], update: { auto: true, frequency: 1, skipFloors: 0 } })
  const result = applyLocksToTables({ oldTables, candidateTables, locks, template: customTemplate })
  assert.equal(result.tables.globalState.current_location, '茶馆')
  // 火球术整行恢复旧值；轻身未被锁，改动的等级保留
  assert.equal(result.tables.protagonistSkills.rows[0].skill_level, '入门')
  assert.equal(result.tables.protagonistSkills.rows[1].skill_level, '熟练')
  // 自定义表锁定单元格恢复旧值
  assert.equal(result.tables[CUSTOM_TABLES_KEY].relations.rows[0].note, '掌柜')
  assert.ok(result.reverted.some(line => line.includes('火球术')))
  assert.ok(result.reverted.some(line => line.includes('current_location')))
  assert.ok(result.reverted.some(line => line.includes('r1')))

  // 被锁行被删除时恢复该行
  const deleted = applyLocksToTables({
    oldTables: { protagonistSkills: { rows: [{ skill_name: '火球术', skill_type: '主动', skill_level: '入门', effect_desc: '' }] } },
    candidateTables: { protagonistSkills: { rows: [] } },
    locks: { protagonistSkills: { rows: ['火球术'], cols: [], cells: [] } },
    template: customTemplate,
  })
  assert.equal(deleted.tables.protagonistSkills.rows.length, 1)
  assert.equal(deleted.tables.protagonistSkills.rows[0].skill_name, '火球术')
})

test('computeDueSheets：按阈值/频率/跳过楼层判定到期表，手动选择只取所选表', () => {
  const template = normalizeTemplate({
    version: 1,
    sheets: [
      { key: 'chronicle', update: { auto: true, frequency: 1, skipFloors: 0 } },
      { key: 'protagonist', update: { auto: false, frequency: 1, skipFloors: 0 } },
      { key: 'globalState', update: { auto: true, frequency: 2, skipFloors: 1 } },
      { key: 'options', update: { auto: false } },
      { key: 'protagonistSkills', update: { auto: false } },
      { key: 'inventory', update: { auto: false } },
      { key: 'quests', update: { auto: false } },
      { key: 'importantCharacters', update: { auto: false } },
      { key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }], update: { auto: true, frequency: 3, skipFloors: 0 } },
    ],
  })
  const base = computeDueSheets({ template, updateSettings: { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 }, lastUpdatedFloors: {}, currentFloor: 3 })
  // chronicle: pending 3 ≥ max(1,1,1)；globalState: pending 3, skip 1 → eligible 2 ≥ max(1,1,2)=2；relations: eligible 3 ≥ 3
  assert.deepEqual(base.due, ['chronicle', 'globalState', 'relations'])
  const later = computeDueSheets({ template, updateSettings: { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 }, lastUpdatedFloors: { chronicle: 3, globalState: 3, relations: 3 }, currentFloor: 4 })
  assert.deepEqual(later.due, ['chronicle'])
  const higherThreshold = computeDueSheets({ template, updateSettings: { autoUpdateThreshold: 5, autoUpdateFrequency: 5, updateBatchSize: 2 }, lastUpdatedFloors: { chronicle: 3, globalState: 3 }, currentFloor: 6 })
  assert.ok(!higherThreshold.due.includes('chronicle'))
  const manual = computeDueSheets({ template, updateSettings: {}, lastUpdatedFloors: {}, currentFloor: 3, manualSelected: ['protagonist'] })
  assert.deepEqual(manual.due, ['protagonist'])
})

test('更新配置校验：只接受整数与边界内数值', () => {
  assert.deepEqual(normalizeUpdateSettings(null), { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 })
  assert.deepEqual(validateUpdateSettingsPatch({ autoUpdateFrequency: 3, updateBatchSize: 50 }), { autoUpdateFrequency: 3, updateBatchSize: 50 })
  assert.throws(() => validateUpdateSettingsPatch({ autoUpdateThreshold: 0 }), /整数/)
  assert.throws(() => validateUpdateSettingsPatch({ updateBatchSize: 1.5 }), /整数/)
  assert.throws(() => validateUpdateSettingsPatch({ updateBatchSize: 51 }), /整数/)
  assert.throws(() => validateUpdateSettingsPatch(null), /无效/)
})

test('模板列：系统表可删除，removedBuiltins 记住被删表且不再自动补回', () => {
  const template = normalizeTemplate({
    version: 1,
    sheets: [{ key: 'protagonistSkills', builtin: true, name: '功法', columns: [{ key: 'skill_name', name: '名称' }] }],
    removedBuiltins: ['options', 'inventory', 'not-a-table'],
  })
  assert.deepEqual(template.removedBuiltins, ['options', 'inventory'])
  assert.equal(template.sheets.some(sheet => sheet.key === 'options'), false)
  assert.equal(template.sheets.some(sheet => sheet.key === 'inventory'), false)
  assert.equal(template.sheets.some(sheet => sheet.key === 'protagonistSkills'), true)
  assert.equal(template.sheets.some(sheet => sheet.key === 'protagonist'), true)
  assert.equal(template.sheets.find(sheet => sheet.key === 'protagonistSkills').name, '功法')
  // 旧模板不带 removedBuiltins 时仍补全缺失的系统表
  const legacy = normalizeTemplate({ version: 1, sheets: [] })
  assert.equal(legacy.sheets.length, 8)
  assert.equal(legacy.removedBuiltins, undefined)
})
