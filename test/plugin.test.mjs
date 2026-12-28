import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.mjs'
import { createChronicleService } from '../lib/service.mjs'
import { RECORD_VERSION } from '../lib/chronicle.mjs'
import { unpackTurnData } from '../lib/storage.mjs'
import { normalizeGlobalState } from '../lib/global-state.mjs'
import { normalizeProtagonistInfo } from '../lib/protagonist.mjs'
import { normalizeOptionsInfo } from '../lib/options.mjs'
import { normalizeProtagonistSkills } from '../lib/skills.mjs'
import { normalizeInventory } from '../lib/inventory.mjs'
import { normalizeQuests } from '../lib/quests.mjs'
import { normalizeImportantCharacters } from '../lib/characters.mjs'

const GAME = 'g1'
const encoder = new TextEncoder()

function pluginError(code, message) {
  return Object.assign(new Error(message), { code })
}

function fields(i = 1, overrides = {}) {
  return {
    time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
    location: '旧城区·茶馆',
    chronicle_text: `第${i}条`.padEnd(240, '记'),
    summary: `第${i}条概览`,
    ...overrides,
  }
}

function globalState(overrides = {}) {
  return {
    current_location: '旧城区·茶馆',
    cur_time: '0407-10-20 09:00',
    prev_scene_time: null,
    elapsed_time: '0分',
    ...overrides,
  }
}

function protagonist(overrides = {}) {
  return {
    char_name: '沈砚',
    gender_age: '男，27岁',
    appearance: '瘦高，左手有旧伤',
    occupation: '调查员',
    past_experience: '曾在旧档案室任职',
    personality: '谨慎，寡言',
    ...overrides,
  }
}

function options(overrides = {}) {
  return {
    option_1: '主角向掌柜打听失踪货物线索',
    option_2: '主角留在原地暗中观察来客',
    option_3: '主角递出清水安抚受惊的同行者',
    option_4: '主角借机凑近低声试探对方真实意图',
    ...overrides,
  }
}

function skills() {
  return [
    { skill_name: '野外急救', skill_type: '主动', skill_level: '熟练', effect_desc: '使用基础医疗用品处理外伤' },
    { skill_name: '过目不忘', skill_type: '被动', skill_level: '', effect_desc: '' },
  ]
}

function inventory() {
  return [
    { item_name: '急救绷带', quantity: 3, description: '处理外伤的基础用品', category: '消耗品' },
    { item_name: '铜钥匙', quantity: 1, description: '旧档案室侧门钥匙', category: '关键物品' },
  ]
}

function quests() {
  return [
    {
      quest_name: '核查仓库失窃案', quest_type: '主线任务', issuer: '老周',
      detail_desc: '查明城东仓库物资去向', current_progress: '刚接手', time_limit: '3天', reward: '', penalty: '',
    },
    { quest_name: '打听旧账册缺页', quest_type: '支线任务' },
  ]
}

function characters() {
  return [
    {
      name: '林默', gender_age: '男/32', brief_intro: '城东诊所医师', appearance: '短发戴眼镜，穿浅灰外套',
      key_items: '旧药箱;诊所钥匙', is_absent: '否', past_experience: '长期在城东行医。',
    },
    { name: '周伯', brief_intro: '茶馆掌柜' },
  ]
}

function createFakeHost({
  turnDataPage = true,
  runTaskImpl,
  cardId = 'card-1',
  pluginData = true,
  compactionPolicy = true,
  historyWindow = true,
  defaultCompactionEnabled = true,
} = {}) {
  const handlers = new Map()
  const effectCleanups = []
  const settledHandlers = []
  const gameDataMap = new Map()
  const gameCatalog = new Map([[GAME, { gameId: GAME, createdAt: 1000 }]])
  const compactionPolicyDefs = []
  const defaultControlSeed = defaultCompactionEnabled
    ? { version: 1, masterEnabled: true, intervals: [{ from: 0, to: null }] }
    : null
  const pluginDataState = { value: undefined }
  const records = []
  const turns = new Map([[1, { input: '', text: '开场白：故事开始。' }]])
  const versions = new Map([[1, 'v1']])
  const state = { gameId: GAME, turn: 1, generating: false, settling: false, busy: false }
  const calls = { listTurnData: [], getHistory: [], saveTurnData: [], runTask: [], listGames: 0 }
  const turnSectionDefs = []
  const historyWindowDefs = []
  let currentCardId = cardId
  let runTask = runTaskImpl || (async () => ({ text: '' }))
  let listGamesOverride = null

  const tavern = {
    apiVersion: 8,
    capabilities: {
      ...(turnDataPage ? { turnDataPage: 1 } : {}),
      ...(pluginData ? { scriptLibrary: 1 } : {}),
      ...(compactionPolicy ? { compactionPolicy: 1 } : {}),
      ...(historyWindow ? { historyWindow: 1 } : {}),
    },
    handle(route, fn) {
      if (!/^[a-z0-9][a-z0-9._:/-]{0,95}$/.test(route)) throw new Error('handle 的 name 只能用小写字母、数字和 . _ : / -，最多 96 个字符')
      handlers.set(route, fn)
    },
    turnSection(def) { turnSectionDefs.push(def) },
    historyWindow(def) {
      historyWindowDefs.push(def)
      return () => {
        const index = historyWindowDefs.indexOf(def)
        if (index >= 0) historyWindowDefs.splice(index, 1)
      }
    },
    compactionPolicy(def) {
      if (typeof def?.resolve !== 'function') throw new TypeError('compactionPolicy 需要提供 resolve 函数')
      compactionPolicyDefs.push(def)
      return () => {
        const index = compactionPolicyDefs.indexOf(def)
        if (index >= 0) compactionPolicyDefs.splice(index, 1)
      }
    },
    async listGames(args) {
      calls.listGames += 1
      if (listGamesOverride) return await listGamesOverride(args)
      return [...gameCatalog.values()].map(game => ({
        ...game, chatId: `chat-${game.gameId}`, title: game.gameId, card: '', cardName: '', mode: 'story', updatedAt: game.createdAt,
      }))
    },
    onTurnSettled(fn) {
      settledHandlers.push(fn)
      return () => {
        const index = settledHandlers.indexOf(fn)
        if (index >= 0) settledHandlers.splice(index, 1)
      }
    },
    async getTurnState({ gameId }) {
      if (gameId !== state.gameId) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
      return {
        gameId,
        turn: state.turn,
        textVersion: state.turn > 0 ? versions.get(state.turn) ?? null : null,
        greeting: state.turn === 1,
        generating: state.generating,
        settling: state.settling,
        busy: state.busy || state.generating || state.settling,
        settled: !(state.busy || state.generating || state.settling),
      }
    },
    async getHistory({ gameId, from, to }) {
      if (gameId !== state.gameId) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
      calls.getHistory.push({ from, to })
      const out = []
      for (let turn = Math.max(1, from); turn <= Math.min(to, state.turn, from + 49); turn += 1) {
        const item = turns.get(turn)
        if (item && versions.has(turn)) out.push({ turn, input: item.input, text: item.text, rawText: item.text })
      }
      return out
    },
    async listTurnData(args) {
      calls.listTurnData.push({ ...args })
      const { gameId, turn, textVersion, from = 1, to = turn, limit = 20, cursor } = args
      if (gameId !== state.gameId) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
      if (turn !== state.turn || textVersion !== versions.get(turn)) throw pluginError('TAVERN_PLUGIN_STALE_VERSION', 'anchor stale')
      let visible = records
        .filter(rec => rec.turn >= from && rec.turn <= to && rec.turn <= state.turn && rec.textVersion === versions.get(rec.turn))
        .sort((a, b) => b.turn - a.turn)
      if (cursor && Number.isInteger(cursor.before)) visible = visible.filter(rec => rec.turn < cursor.before)
      const page = visible.slice(0, limit)
      const nextCursor = visible.length > limit ? { before: page[page.length - 1].turn } : null
      return { records: page.map(rec => ({ turn: rec.turn, textVersion: rec.textVersion, data: structuredClone(rec.data) })), nextCursor }
    },
    async saveTurnData({ gameId, turn, textVersion, data }) {
      calls.saveTurnData.push({ turn, textVersion })
      if (gameId !== state.gameId) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
      if (!Number.isSafeInteger(turn) || turn < 1 || turn > state.turn || !versions.has(turn)) {
        throw pluginError('TAVERN_PLUGIN_TURN_UNAVAILABLE', '这一轮不存在')
      }
      if (textVersion !== versions.get(turn)) throw pluginError('TAVERN_PLUGIN_STALE_VERSION', 'textVersion 已变化')
      if (encoder.encode(JSON.stringify(data)).length > 64 * 1024) throw new Error('超过 64 KB')
      const found = records.find(rec => rec.turn === turn && rec.textVersion === textVersion)
      if (found) found.data = structuredClone(data)
      else records.push({ turn, textVersion, data: structuredClone(data) })
    },
    async runTask(input) {
      calls.runTask.push(input)
      return await runTask(input)
    },
    async readGameData({ gameId }) {
      if (!gameCatalog.has(gameId)) return null
      const value = gameDataMap.get(gameId)
      return value === undefined ? null : structuredClone(value)
    },
    async saveGameData({ gameId, data }) {
      if (!gameCatalog.has(gameId)) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
      if (data === undefined) throw new TypeError('data 不能省略')
      if (data === null) gameDataMap.delete(gameId)
      else gameDataMap.set(gameId, structuredClone(data))
    },
    ...(pluginData ? {
      async readPluginData() {
        if (pluginDataState.value !== undefined) return structuredClone(pluginDataState.value)
        return defaultControlSeed ? { compactionControl: structuredClone(defaultControlSeed) } : null
      },
      async savePluginData({ data } = {}) {
        if (data === undefined) throw new TypeError('data 不能省略；要清除请传 null')
        pluginDataState.value = data === null ? undefined : structuredClone(data)
      },
      async updatePluginData(update) {
        if (typeof update !== 'function') throw new TypeError('updatePluginData 需要更新函数')
        const current = pluginDataState.value !== undefined
          ? structuredClone(pluginDataState.value)
          : (defaultControlSeed ? { compactionControl: structuredClone(defaultControlSeed) } : null)
        const next = await update(current)
        pluginDataState.value = next === null || next === undefined ? undefined : structuredClone(next)
        return pluginDataState.value === undefined ? null : structuredClone(pluginDataState.value)
      },
      async getGameCardId({ gameId } = {}) {
        if (gameId !== state.gameId) throw pluginError('TAVERN_PLUGIN_NOT_FOUND', '对局不存在')
        return currentCardId
      },
    } : {}),
  }

  const ctx = {
    tavern,
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effectCleanups.push(cleanup)
    },
  }
  apply(ctx)

  return {
    handlers,
    tavern,
    calls,
    records,
    gameDataMap,
    settledHandlers,
    state,
    versions,
    turns,
    pluginDataState,
    get turnSectionDef() {
      return {
        name: 'chronicle',
        async text(args = {}) {
          const defs = [...turnSectionDefs].sort((a, b) => a.name.localeCompare(b.name))
          const texts = await Promise.all(defs.map(def => def.text(args)))
          return texts.filter(Boolean).join('\n\n')
        },
      }
    },
    get turnSectionDefs() { return turnSectionDefs },
    get historyWindowDefs() { return historyWindowDefs },
    get historyWindowDef() { return historyWindowDefs[0] || null },
    get compactionPolicyDef() { return compactionPolicyDefs[0] || null },
    get compactionPolicyDefs() { return compactionPolicyDefs },
    addGame(gameId, createdAt = 1000) { gameCatalog.set(gameId, { gameId, createdAt }) },
    setListGames(fn) { listGamesOverride = typeof fn === 'function' ? fn : null },
    setCardId(id) { currentCardId = id },
    setRunTask(fn) { runTask = fn },
    async triggerSettled(info = {}) {
      const payload = { gameId: GAME, greeting: false, ...info }
      const results = []
      for (const handler of settledHandlers.slice()) results.push(await handler(payload))
      return Promise.all(results)
    },
    addTurn(text, version = 'v1', input = '') {
      const turn = state.turn + 1
      turns.set(turn, { input, text })
      versions.set(turn, version)
      state.turn = turn
      return turn
    },
    publishTurn(turn, text, version = 'v1', input = '') {
      if (!Number.isSafeInteger(turn) || turn < 1) throw new Error('bad turn')
      turns.set(turn, { input, text })
      versions.set(turn, version)
      state.turn = turn
      return turn
    },
    dispose() { for (const fn of effectCleanups) fn() },
  }
}

function completeSubmission(rows, overrides = {}) {
  return {
    rows,
    global_state: globalState(),
    protagonist: protagonist(),
    options: options(),
    protagonist_skills: [],
    inventory: [],
    quests: [],
    important_characters: [],
    ...overrides,
  }
}

function submitRows(rows, overrides) {
  return async input => {
    const tool = input.tools.find(item => item.name === 'chronicle_submit')
    assert.ok(tool, '工单应包含 chronicle_submit 工具')
    const result = await tool.execute(completeSubmission(rows, overrides))
    assert.equal(result.ok, true, `工具提交应通过：${JSON.stringify(result)}`)
    return { text: '已提交' }
  }
}

function submitPlainRows(rows) {
  return async input => {
    const tool = input.tools.find(item => item.name === 'chronicle_submit')
    assert.ok(tool, '工单应包含 chronicle_submit 工具')
    const result = await tool.execute({ rows })
    assert.equal(result.ok, true, `工具提交应通过：${JSON.stringify(result)}`)
    return { text: '已提交' }
  }
}

function chronicleOf(record) {
  return record?.data?.tables?.chronicle ?? record?.data
}

async function callHost(host, route, args) {
  const handler = host.handlers.get(`shujuku/${route}`)
  assert.equal(typeof handler, 'function', `应注册 ${route}`)
  return await handler(args)
}

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(message)
}

test('apply 注册处理函数与 turnSection，新对局读取为空', async () => {
  const host = createFakeHost()
  assert.deepEqual([...host.handlers.keys()].sort(), ['shujuku/calibrate-time', 'shujuku/classic-backfill', 'shujuku/classic-settings', 'shujuku/compaction-settings', 'shujuku/delete', 'shujuku/delete-template-preset', 'shujuku/host-status', 'shujuku/injection-settings', 'shujuku/locks', 'shujuku/logs', 'shujuku/memory-receipts', 'shujuku/read', 'shujuku/reset', 'shujuku/reset-database', 'shujuku/restore-tables', 'shujuku/save-locks', 'shujuku/save-template-preset', 'shujuku/set-active-template', 'shujuku/set-auto', 'shujuku/set-classic-settings', 'shujuku/set-compaction-master', 'shujuku/set-game-compaction', 'shujuku/set-game-template', 'shujuku/set-injection', 'shujuku/set-lock', 'shujuku/set-manual-tables', 'shujuku/set-memory-strategy', 'shujuku/set-update-settings', 'shujuku/settings', 'shujuku/summarize', 'shujuku/templates', 'shujuku/update', 'shujuku/update-characters', 'shujuku/update-config', 'shujuku/update-custom-table', 'shujuku/update-elapsed', 'shujuku/update-global', 'shujuku/update-inventory', 'shujuku/update-options', 'shujuku/update-protagonist', 'shujuku/update-quests', 'shujuku/update-skills'])
  assert.equal(host.settledHandlers.length, 1)
  assert.equal(host.turnSectionDef.name, 'chronicle')
  assert.equal(host.turnSectionDefs.length, 32)
  assert.equal(host.turnSectionDefs[0].name, 'chronicle')
  assert.equal(host.turnSectionDefs[1].name, 'chronicle-01')
  assert.ok(host.turnSectionDefs.every(def => def.writingReference === true))
  const view = await callHost(host, 'read', { gameId: GAME })
  const { template, templateInfo, customTables, locks, updateSettings, manualSelectedTables, updateMeta, ...coreView } = view
  assert.deepEqual(coreView, { gameId: GAME, turn: 1, textVersion: 'v1', rows: [], bigSummaries: [], hiddenRowIds: [], classicMigration: null, coveredThrough: 0, busy: false, globalState: null, protagonist: null, options: null, protagonistSkills: null, inventory: null, quests: null, importantCharacters: null, timeHistory: [], floors: { 1: 1 }, currentFloor: 1, coveredFloor: 0 })
  assert.equal(template.sheets.length, 8)
  assert.deepEqual(customTables, {})
})

test('手动整理：只整理新增剧情，按轮增量保存并顺序分配编码索引', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：主角推开茶馆的门，向掌柜打听失踪货物。', 'v1', '推门进去')
  const inputs = []
  host.setRunTask(async input => {
    inputs.push(input)
    const tool = input.tools[0]
    const result = await tool.execute(completeSubmission([fields(2, { summary: '茶馆打听失踪货物' })]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })

  const first = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(first, { ok: true, added: 1, throughTurn: 2 })
  assert.equal(host.records.length, 1)
  assert.equal(host.records[0].turn, 2)
  assert.equal(host.records[0].textVersion, 'v1')
  assert.equal(host.records[0].data.version, 2)
  assert.equal(chronicleOf(host.records[0]).version, RECORD_VERSION)
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.equal(chronicleOf(host.records[0]).throughTurn, 2)
  assert.deepEqual(chronicleOf(host.records[0]).rows.map(r => r.code_index), ['AM0001'])
  assert.ok(encoder.encode(JSON.stringify(host.records[0].data)).length < 64 * 1024)

  assert.equal(inputs[0].taskName, 'chronicle-summary')
  assert.equal(inputs[0].title, '整理数据')
  assert.equal(inputs[0].turn, 2)
  assert.equal(inputs[0].tools[0].name, 'chronicle_submit')
  assert.ok(inputs[0].prompt.includes('第 1 轮'))
  assert.ok(inputs[0].prompt.includes('第 2 轮'))
  assert.ok(inputs[0].prompt.includes('推门进去'))
  assert.ok(inputs[0].prompt.includes('开场白：故事开始。'))
  assert.deepEqual(host.calls.listTurnData[0], { gameId: GAME, turn: 2, textVersion: 'v1', from: 1, to: 2, limit: 50 })

  host.addTurn('第三轮正文：掌柜递出旧账册。', 'v1', '翻看账册')
  host.addTurn('第四轮正文：账册缺了一页。', 'v1', '追问缺页')
  host.setRunTask(submitRows([fields(3, { summary: '账册缺页' })]))

  const second = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(second, { ok: true, added: 1, throughTurn: 4 })
  assert.equal(host.records.length, 2)
  assert.equal(host.records[1].turn, 4)
  assert.deepEqual(chronicleOf(host.records[1]).rows.map(r => r.code_index), ['AM0002'])
  assert.ok(inputs.length === 1) // 本地 inputs 只收了第一次；核对第二次通过 calls.runTask
  const secondInput = host.calls.runTask[1]
  assert.ok(secondInput.prompt.includes('本次新增剧情（起始第 3 轮，结束第 4 轮'))
  assert.ok(secondInput.prompt.includes('第 3 轮') && secondInput.prompt.includes('第 4 轮'))
  assert.ok(!secondInput.prompt.includes('开场白：故事开始。'))
  assert.ok(secondInput.prompt.includes('[AM0001]'))

  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 4)
  assert.equal(view.coveredThrough, 4)
  assert.deepEqual(view.rows.map(r => r.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.rows.map(r => r.summary), ['茶馆打听失踪货物', '账册缺页'])

  const runCountBefore = host.calls.runTask.length
  const third = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(third, { ok: true, added: 0, throughTurn: 4, message: '没有新的剧情需要整理。' })
  assert.equal(host.calls.runTask.length, runCountBefore)
})

test('模型提交非法纪要：返回校验错误、不写入已有纪要；修正后可写入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  const outcomes = []
  host.setRunTask(async input => {
    const bad = await input.tools[0].execute(completeSubmission([fields(2, { chronicle_text: '太短' })]))
    outcomes.push(bad)
    return { text: 'done' }
  })
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /模型提交的纪要未通过校验.*240–480/)
  assert.equal(outcomes[0].ok, false)
  assert.match(outcomes[0].error, /240–480/)
  assert.equal(host.records.length, 0)
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows, [])
  const failedLogs = await callHost(host, 'logs', { limit: 100 })
  assert.ok(failedLogs.entries.some(entry => entry.stage === 'tool' && entry.level === 'warn' && /未通过校验/.test(entry.message)))
  assert.ok(failedLogs.entries.some(entry => entry.stage === 'summarize' && entry.level === 'error' && entry.message === '整理失败'))

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  const outcomes2 = []
  host2.setRunTask(async input => {
    outcomes2.push(await input.tools[0].execute(completeSubmission([{ ...fields(2), time_span: '错了' }])))
    outcomes2.push(await input.tools[0].execute(completeSubmission([fields(2, { summary: '修正后概要' })])))
    // 已经成功提交后再提交应被拒绝，且不改变已捕获结果
    outcomes2.push(await input.tools[0].execute({ rows: [fields(3, { summary: '重复提交' })] }))
    return { text: 'done' }
  })
  const res = await callHost(host2, 'summarize', { gameId: GAME })
  assert.deepEqual(res, { ok: true, added: 1, throughTurn: 2 })
  assert.equal(outcomes2[0].ok, false)
  assert.equal(outcomes2[1].ok, true)
  assert.equal(outcomes2[2].ok, false)
  assert.match(outcomes2[2].error, /已经提交过/)
  assert.deepEqual(chronicleOf(host2.records[0]).rows.map(r => r.summary), ['修正后概要'])
})

test('对局忙碌时拒绝整理；同一局并发整理被拒绝', async () => {
  const busyHost = createFakeHost()
  busyHost.addTurn('第二轮正文。', 'v1', '继续')
  busyHost.state.busy = true
  await assert.rejects(callHost(busyHost, 'summarize', { gameId: GAME }), /正在生成或结算/)
  assert.equal(busyHost.calls.runTask.length, 0)

  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  let releaseEntered
  let releaseGate
  const entered = new Promise(resolve => { releaseEntered = resolve })
  const gate = new Promise(resolve => { releaseGate = resolve })
  host.setRunTask(async input => {
    releaseEntered()
    await gate
    const result = await input.tools[0].execute(completeSubmission([fields(2)]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  const first = callHost(host, 'summarize', { gameId: GAME })
  await entered
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /正在整理纪要/)
  await assert.rejects(callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0001' }), /正在整理纪要/)
  releaseGate()
  assert.equal((await first).ok, true)
})

test('整理期间剧情版本变化：保存被拒，不写入过期纪要', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2)]))
    assert.equal(result.ok, true)
    host.versions.set(2, 'v2') // 模拟中途编辑/重生成，当前显示版本变了
    return { text: 'ok' }
  })
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /剧情在整理期间发生了变化/)
  assert.equal(host.records.length, 0)
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows, [])
})

test('编辑纪要：更新所在的按轮记录，非法修改不写入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '原始概览' })]))
  await callHost(host, 'summarize', { gameId: GAME })

  const updated = await callHost(host, 'update', {
    gameId: GAME, codeIndex: 'AM0001', patch: { summary: '修改后的概览', location: '城东·诊所' },
  })
  assert.deepEqual(updated, { ok: true, code_index: 'AM0001' })
  assert.equal(host.records.length, 1)
  assert.equal(chronicleOf(host.records[0]).rows[0].summary, '修改后的概览')
  assert.equal(chronicleOf(host.records[0]).rows[0].location, '城东·诊所')
  assert.equal(chronicleOf(host.records[0]).rows[0].chronicle_text.length, 240)

  await assert.rejects(callHost(host, 'update', {
    gameId: GAME, codeIndex: 'AM0001', patch: { chronicle_text: '太短' },
  }), /240–480/)
  assert.equal(chronicleOf(host.records[0]).rows[0].summary, '修改后的概览')

  await assert.rejects(callHost(host, 'update', {
    gameId: GAME, codeIndex: 'AM0001', patch: { code_index: 'AM0002' },
  }), /编码索引不能修改/)
  await assert.rejects(callHost(host, 'update', {
    gameId: GAME, codeIndex: 'AM9999', patch: { summary: '没有这条' },
  }), /未找到/)
  assert.equal(host.calls.saveTurnData.length, 2) // 一次整理保存 + 一次成功编辑保存
})

test('回退与换版本：只读当前剧情线的增量记录，重新整理编码索引重新接续', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '回退前的第一条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4, { summary: '回退前的第二条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.equal(host.records.length, 2)

  // 回退到第 2 轮：第 4 轮记录不可见
  host.state.turn = 2
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 2)
  assert.equal(view.coveredThrough, 2)
  assert.deepEqual(view.rows.map(r => r.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(r => r.summary), ['回退前的第一条'])

  // 重新走到第 4 轮，且版本换成 v2，旧第 4 轮记录不应被读出
  host.addTurn('第三轮新正文。', 'v2', '新选择')
  host.addTurn('第四轮新正文。', 'v2', '再选择')
  host.setRunTask(submitRows([fields(4, { summary: '回退后的新第二条' })]))
  const res = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(res, { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.coveredThrough, 4)
  assert.deepEqual(view.rows.map(r => r.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.rows.map(r => r.summary), ['回退前的第一条', '回退后的新第二条'])
  assert.equal(host.records.length, 3) // 旧第 4 轮记录仍在假宿主存储里，但当前剧情线读不到
  assert.equal(host.records[2].textVersion, 'v2')
  assert.deepEqual(chronicleOf(host.records[2]).rows.map(r => r.code_index), ['AM0002'])
})

test('turnSection 注入：六张最新表与经典常驻纪要正文；无数据或读取失败时返回空串', async () => {
  const host = createFakeHost()
  const sectionText = () => host.turnSectionDef.text({ gameId: GAME, turn: host.state.turn + 1 })
  assert.equal(await sectionText(), '')
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '注入测试概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  const text = await sectionText()
  assert.ok(text.includes('<最新数据与记录>'))
  assert.ok(text.includes('</最新数据与记录>'))
  assert.ok(text.includes('# 全局数据表'))
  assert.ok(text.includes('| 旧城区·茶馆 | 0407-10-20 09:00 |  | 0分 |'))
  assert.ok(text.includes('# 主角信息表'))
  assert.ok(text.includes('# 选项表'))
  assert.ok(!text.includes('# 主角技能表')) // 空表不注入
  assert.ok(!text.includes('<已发生的事件概览>'))
  assert.ok(text.includes('<记忆回溯>'))
  assert.ok(text.includes('| 2026-03-15 09:00 ~ 2026-03-15 09:30 | 旧城区·茶馆 |'))
  assert.ok(text.includes('第2条记'))
  assert.ok(text.includes('注入测试概要'))
  assert.ok(text.indexOf('<最新数据与记录>') < text.indexOf('<记忆回溯>'))
  const chunks = await Promise.all(host.turnSectionDefs.map(def => def.text({ gameId: GAME, turn: 3, input: '继续' })))
  assert.ok(chunks.every(chunk => chunk.length <= 8000))
  const hit = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '请回想 AM0001' })
  assert.ok(hit.includes('<记忆回溯>'))
  assert.ok(hit.includes('AM0001'))
  assert.ok(hit.includes('第2条记'))
  assert.equal(await host.turnSectionDef.text({ gameId: 'missing', turn: 1 }), '')
})

test('turnSection 注入重要角色：索引常驻，按姓名关键词触发角色明细；重置纪要后仍注入角色', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '带重要角色的注入' })],
      { important_characters: characters() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  let text = await host.turnSectionDef.text({ gameId: GAME, turn: 3 })
  assert.ok(text.includes('<记忆回溯>'))
  assert.ok(text.includes('林默'))
  assert.ok(text.includes('城东诊所医师'))
  assert.ok(text.includes('带重要角色的注入'))
  assert.ok(text.includes('<已登场角色>'))
  assert.ok(!text.includes('# 重要角色表'))
  assert.ok(text.includes('| 林默 | 城东诊所医师 |'))
  assert.ok(!text.includes('短发戴眼镜'))
  const hitText = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '林默 AM0001' })
  assert.ok(hitText.includes('# 重要角色表'))
  assert.ok(hitText.includes('短发戴眼镜'))
  assert.ok(hitText.includes('| 林默 | 男/32 | 城东诊所医师 |'))
  assert.ok(hitText.includes('<记忆回溯>'))
  assert.ok(hitText.indexOf('<最新数据与记录>') < hitText.indexOf('<记忆回溯>'))
  assert.ok(hitText.indexOf('<记忆回溯>') < hitText.indexOf('<已登场角色>'))
  assert.ok(hitText.indexOf('<已登场角色>') < hitText.indexOf('# 重要角色表'))
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'inject' && entry.detail.includes('"characters":2')))

  // 重置纪要只清空纪要与进度；其他表与重要角色索引仍保留，纪要索引与行不再出现
  await callHost(host, 'reset', { gameId: GAME })
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.importantCharacters.rows.length, 2)
  text = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '周伯' })
  assert.ok(!text.includes('<已发生的事件概览>'))
  assert.ok(!text.includes('<记忆回溯>'))
  assert.ok(text.includes('<最新数据与记录>'))
  assert.ok(text.includes('<已登场角色>'))
  assert.ok(text.includes('周伯'))
  assert.ok(text.includes('# 重要角色表'))
  assert.ok(text.includes('茶馆掌柜'))
  const chunks = await Promise.all(host.turnSectionDefs.map(def => def.text({ gameId: GAME, turn: 3, input: '周伯' })))
  assert.ok(chunks.every(chunk => chunk.length <= 8000))
})

test('宿主缺少按轮分页能力时给出明确错误，注入返回空串', async () => {
  const host = createFakeHost({ turnDataPage: false })
  await assert.rejects(callHost(host, 'read', { gameId: GAME }), /未开放按轮分页数据接口/)
  host.addTurn('第二轮正文。')
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /未开放按轮分页数据接口/)
  await assert.rejects(callHost(host, 'reset', { gameId: GAME }), /未开放按轮分页数据接口/)
  assert.equal(await host.turnSectionDef.text({ gameId: GAME, turn: 2 }), '')
})

test('重置本局纪要：清空当前剧情线纪要和进度，随后可从第 1 轮重新整理', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：推门进茶馆。', 'v1', '推门进去')
  host.setRunTask(submitRows([fields(2, { summary: '重置前的纪要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows.map(item => item.summary), ['重置前的纪要'])
  assert.equal(host.calls.saveTurnData.length, 1)

  const reset = await callHost(host, 'reset', { gameId: GAME })
  assert.deepEqual(reset, { ok: true, cleared: 1, clearedRows: 1 })
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(chronicleOf(host.records[0]), { version: 1, kind: 'chronicle-delta', throughTurn: 0, rows: [] })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.turn, 2)
  const afterResetText = await host.turnSectionDef.text({ gameId: GAME, turn: 3 })
  assert.ok(!afterResetText.includes('<已发生的事件概览>'))
  assert.ok(!afterResetText.includes('<记忆回溯>'))
  assert.ok(afterResetText.includes('<最新数据与记录>'))
  assert.equal(host.calls.listTurnData.at(-1).turn, 2) // 重置不清聊天正文
  assert.ok(host.calls.runTask.length === 1)

  const runInputs = []
  host.setRunTask(async input => {
    runInputs.push(input)
    const result = await input.tools[0].execute({ rows: [fields(1, { summary: '重置后重新整理的纪要' })] })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  const again = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(again, { ok: true, added: 1, throughTurn: 2 })
  assert.ok(runInputs[0].prompt.includes('本次新增剧情（起始第 1 轮，结束第 2 轮'))
  assert.ok(runInputs[0].prompt.includes('现有纪要为空'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(item => item.summary), ['重置后重新整理的纪要'])
  assert.equal(view.coveredThrough, 2)
  assert.equal(host.records.length, 1)
  assert.equal(chronicleOf(host.records[0]).throughTurn, 2)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'reset' && entry.message === '已清空本局纪要'))
  assert.ok(logs.some(entry => entry.stage === 'summarize' && entry.message === '开始整理纪要' && entry.detail.includes('"fromTurn":1')))

  const emptyHost = createFakeHost()
  emptyHost.addTurn('第二轮正文。')
  const none = await callHost(emptyHost, 'reset', { gameId: GAME })
  assert.deepEqual(none, { ok: true, cleared: 0, clearedRows: 0 })
})

test('重置多轮纪要：清空全部按轮记录中的纪要并忽略旧清空标记', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '第一条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4, { summary: '第二条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.equal(host.records.length, 2)
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  const reset = await callHost(host, 'reset', { gameId: GAME })
  assert.deepEqual(reset, { ok: true, cleared: 2, clearedRows: 2 })
  assert.ok(host.records.every(record => chronicleOf(record).throughTurn === 0 && chronicleOf(record).rows.length === 0))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)

  const runInputs = []
  host.setRunTask(async input => {
    runInputs.push(input)
    const result = await input.tools[0].execute({ rows: [fields(1, { summary: '重新整理后的纪要' })] })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  const again = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(again, { ok: true, added: 1, throughTurn: 4 })
  assert.ok(runInputs[0].prompt.includes('本次新增剧情（起始第 1 轮，结束第 4 轮'))
  assert.equal(host.records.length, 2)
  assert.equal(chronicleOf(host.records[0]).throughTurn, 0)
  assert.equal(host.records[1].turn, 4)
  assert.deepEqual(chronicleOf(host.records[1]).rows.map(item => item.code_index), ['AM0001'])
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.summary), ['重新整理后的纪要'])
  assert.equal(view.coveredThrough, 4)
})

test('重置与其他纪要操作互斥：整理中、对局忙碌时拒绝', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.state.busy = true
  await assert.rejects(callHost(host, 'reset', { gameId: GAME }), /正在生成或结算/)
  host.state.busy = false

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  let releaseEntered
  let releaseGate
  const entered = new Promise(resolve => { releaseEntered = resolve })
  const gate = new Promise(resolve => { releaseGate = resolve })
  host2.setRunTask(async input => {
    releaseEntered()
    await gate
    const result = await input.tools[0].execute(completeSubmission([fields(2)]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  const first = callHost(host2, 'summarize', { gameId: GAME })
  await entered
  await assert.rejects(callHost(host2, 'reset', { gameId: GAME }), /正在处理纪要/)
  releaseGate()
  assert.equal((await first).ok, true)
})

test('调试日志：记录整理、模型、工具、保存、注入与编辑失败', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：推门进茶馆。', 'v1', '推门进去')
  host.setRunTask(submitRows([fields(2, { summary: '日志测试概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await host.turnSectionDef.text({ gameId: GAME, turn: 3 })

  let result = await callHost(host, 'logs', { limit: 100 })
  assert.ok(Array.isArray(result.entries))
  const entries = result.entries
  assert.ok(entries.length >= 5)
  for (const stage of ['summarize', 'model', 'tool', 'save', 'inject']) {
    assert.ok(entries.some(entry => entry.stage === stage), `应记录 ${stage} 阶段日志`)
  }
  const save = entries.find(entry => entry.stage === 'save')
  assert.equal(save.level, 'info')
  assert.ok(save.detail.includes('AM0001'))
  assert.ok(entries.every(entry => Number.isInteger(entry.seq) && typeof entry.at === 'string'))

  await assert.rejects(callHost(host, 'update', {
    gameId: GAME, codeIndex: 'AM0001', patch: { summary: '超'.repeat(31) },
  }), /概览/)
  result = await callHost(host, 'logs', { limit: 100 })
  const last = result.entries.at(-1)
  assert.equal(last.level, 'error')
  assert.equal(last.stage, 'edit')
  assert.equal(last.message, '编辑纪要失败')
  assert.ok(last.detail.includes('概览'))

  const limited = await callHost(host, 'logs', { limit: 2 })
  assert.equal(limited.entries.length, 2)
  assert.deepEqual(limited.entries.map(entry => entry.seq), result.entries.slice(-2).map(entry => entry.seq))
})

test('不连续轮次编号：按当前可见的第 1、2、120 轮整理，下一段与重置后都不断档', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆会面。', 'v1', '推门进去')
  host.publishTurn(120, '第三轮正文：旧账册出现缺页。', 'v1', '翻看账册')
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 120)
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.currentFloor, 3)
  assert.deepEqual(view.floors, { 120: 3 })

  host.setRunTask(submitRows([fields(1, { summary: '不连续轮次整理' })]))
  const first = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(first, { ok: true, added: 1, throughTurn: 120 })
  const firstInput = host.calls.runTask[0]
  assert.equal(firstInput.turn, 120)
  assert.ok(firstInput.prompt.includes('本次新增剧情（起始第 1 轮，结束第 120 轮'))
  assert.ok(firstInput.prompt.includes('【第 1 轮】'))
  assert.ok(firstInput.prompt.includes('【第 2 轮】'))
  assert.ok(firstInput.prompt.includes('【第 120 轮】'))
  assert.ok(!firstInput.prompt.includes('【第 3 轮】'))
  assert.equal(host.records.length, 1)
  assert.equal(host.records[0].turn, 120)
  assert.equal(chronicleOf(host.records[0]).throughTurn, 120)
  assert.deepEqual(chronicleOf(host.records[0]).rows.map(item => item.code_index), ['AM0001'])
  assert.equal(host.calls.getHistory.length, 6) // 读取视图换算楼层 3 次 + 整理读取剧情 3 次（1–50、51–100、101–120）

  host.publishTurn(121, '第四轮正文：掌柜补上缺失的一页。', 'v1', '询问缺页')
  host.setRunTask(submitRows([fields(2, { summary: '下一轮新增纪要' })]))
  const second = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(second, { ok: true, added: 1, throughTurn: 121 })
  const secondInput = host.calls.runTask[1]
  assert.ok(secondInput.prompt.includes('本次新增剧情（起始第 121 轮，结束第 121 轮'))
  assert.ok(secondInput.prompt.includes('【第 121 轮】'))
  assert.ok(!secondInput.prompt.includes('【第 120 轮】'))
  let current = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(current.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.equal(current.coveredThrough, 121)

  const reset = await callHost(host, 'reset', { gameId: GAME })
  assert.deepEqual(reset, { ok: true, cleared: 2, clearedRows: 2 })
  current = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(current.rows, [])
  assert.equal(current.coveredThrough, 0)

  host.setRunTask(submitRows([fields(1, { summary: '重置后不连续轮次整理' })]))
  const third = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(third, { ok: true, added: 1, throughTurn: 121 })
  const thirdInput = host.calls.runTask[2]
  for (const label of ['【第 1 轮】', '【第 2 轮】', '【第 120 轮】', '【第 121 轮】']) {
    assert.ok(thirdInput.prompt.includes(label), `重置后应包含 ${label}`)
  }
  current = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(current.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(current.coveredThrough, 121)
})

test('单条删除：只移除该条纪要，保留整理进度，被删编号不复用', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '第一条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4, { summary: '第二条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  const deleted = await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  assert.deepEqual(deleted, { ok: true, code_index: 'AM0002' })
  assert.equal(host.records[1].data.kind, 'shujuku-data')
  assert.deepEqual(chronicleOf(host.records[1]), {
    version: 1, kind: 'chronicle-delta', throughTurn: 4, nextCode: 3, rows: [],
  })
  assert.equal(host.records[1].turn, 4)
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.coveredThrough, 4)
  assert.equal(view.turn, 4)

  const runsBefore = host.calls.runTask.length
  const noNew = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(noNew, { ok: true, added: 0, throughTurn: 4, message: '没有新的剧情需要整理。' })
  assert.equal(host.calls.runTask.length, runsBefore)

  host.addTurn('第五轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(5, { summary: '删除后的新纪要' })]))
  const next = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(next, { ok: true, added: 1, throughTurn: 5 })
  const input = host.calls.runTask.at(-1)
  assert.ok(input.prompt.includes('[AM0001]'))
  assert.ok(!input.prompt.includes('AM0002'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0003'])
  assert.equal(view.coveredThrough, 5)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'delete' && entry.message === '纪要已删除' && entry.detail.includes('AM0002')))
})

test('删除旧记录中的纪要只改该轮记录，不存在的条目不写入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '旧记录第一条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4, { summary: '旧记录第二条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  const savesBefore = host.calls.saveTurnData.length

  const deleted = await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0001' })
  assert.deepEqual(deleted, { ok: true, code_index: 'AM0001' })
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(chronicleOf(host.records[0]), {
    version: 1, kind: 'chronicle-delta', throughTurn: 2, nextCode: 2, rows: [],
  })
  assert.equal(chronicleOf(host.records[1]).rows[0].code_index, 'AM0002')
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0002'])
  assert.equal(view.coveredThrough, 4)

  await assert.rejects(callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0001' }), /未找到/)
  await assert.rejects(callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM1' }), /编码索引无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore + 1)
  const fails = (await callHost(host, 'logs', { limit: 100 })).entries.filter(entry => entry.stage === 'delete' && entry.level === 'error')
  assert.ok(fails.length >= 2)
  assert.ok(fails.every(entry => entry.message === '删除纪要失败'))

  host.addTurn('第五轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(5, { summary: '旧记录删除后的新纪要' })]))
  const res = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(res, { ok: true, added: 1, throughTurn: 5 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0002', 'AM0003'])
})

test('删光全部纪要后仍保留整理进度，重置后可重新生成', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '唯一一条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0001' })

  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 2)
  const afterDeleteText = await host.turnSectionDef.text({ gameId: GAME, turn: 3 })
  assert.ok(!afterDeleteText.includes('<已发生的事件概览>'))
  assert.ok(!afterDeleteText.includes('<记忆回溯>'))
  assert.ok(afterDeleteText.includes('<最新数据与记录>'))
  const parked = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(parked, { ok: true, added: 0, throughTurn: 2, message: '没有新的剧情需要整理。' })

  const reset = await callHost(host, 'reset', { gameId: GAME })
  assert.deepEqual(reset, { ok: true, cleared: 1, clearedRows: 0 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)

  host.setRunTask(submitRows([fields(1, { summary: '删光重置后重新整理' })]))
  const again = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(again, { ok: true, added: 1, throughTurn: 2 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(item => item.summary), ['删光重置后重新整理'])
})

test('自动整理设置：默认关闭，按局保存在整局数据，非法开关拒绝', async () => {
  const host = createFakeHost()
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: false, memoryStrategy: 'classic' })
  assert.deepEqual(await callHost(host, 'set-auto', { gameId: GAME, enabled: true }), { ok: true, autoSummarize: true })
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: true, memoryStrategy: 'classic' })
  assert.deepEqual(host.gameDataMap.get(GAME), { autoSummarize: true })
  assert.equal(host.calls.runTask.length, 0) // 仅开启设置不立即调用模型

  await assert.rejects(callHost(host, 'set-auto', { gameId: GAME, enabled: 'yes' }), /布尔值/)
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: true, memoryStrategy: 'classic' })
  assert.deepEqual(await callHost(host, 'set-auto', { gameId: GAME, enabled: false }), { ok: true, autoSummarize: false })
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: false, memoryStrategy: 'classic' })
  assert.ok((await callHost(host, 'logs', { limit: 100 })).entries.some(entry => entry.stage === 'settings' && entry.level === 'error'))
})

test('自动整理：开启后补整理已有剧情并监听回合结束，关闭后不调用模型，开场白通知忽略', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：推门进茶馆。', 'v1', '推门进去')
  let runCount = 0
  host.setRunTask(async input => {
    runCount += 1
    const row = runCount === 1
      ? fields(2, { summary: '自动整理第一条' })
      : runCount === 2
        ? fields(3, { summary: '自动整理第二条' })
        : fields(4, { summary: '自动整理第三条' })
    const args = runCount === 1 ? completeSubmission([row]) : { rows: [row] }
    const result = await input.tools[0].execute(args)
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })

  // 默认关闭：回合结束通知不会调用整理
  await host.triggerSettled({ turn: 2, textVersion: 'v1' })
  assert.equal(host.calls.runTask.length, 0)
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows, [])

  // 对局已有写完的非开场白剧情时，开启自动整理会立即补整理
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  await waitFor(() => host.calls.runTask.length === 1 && host.records.length === 1, '开启自动整理应立即补整理已有未整理剧情')
  await host.triggerSettled({ turn: 1, textVersion: 'v1', greeting: true })
  assert.equal(host.calls.runTask.length, 1)
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(item => item.summary), ['自动整理第一条'])
  assert.equal(view.coveredThrough, 2)
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'auto' && entry.message === '开启自动整理后补整理现有剧情'))
  assert.ok(logs.some(entry => entry.stage === 'auto' && entry.message === '自动整理完成' && entry.detail.includes('"added":1')))

  // 关闭后新回合不自动整理
  await callHost(host, 'set-auto', { gameId: GAME, enabled: false })
  host.addTurn('第三轮正文：掌柜递出旧账册。', 'v1', '翻看账册')
  await host.triggerSettled({ turn: 3, textVersion: 'v1' })
  assert.equal(host.calls.runTask.length, 1)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.coveredThrough, 2)

  // 再次开启后立即补上待整理的新增轮次
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  await waitFor(() => host.calls.runTask.length === 2 && host.records.length === 2, '再次开启应补整理待整理剧情')
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.rows.map(item => item.summary), ['自动整理第一条', '自动整理第二条'])
  assert.equal(view.coveredThrough, 3)

  // 开启状态下新回合结束自动整理新增部分
  host.addTurn('第四轮正文：掌柜补上账册缺页。', 'v1', '追问缺页')
  await host.triggerSettled({ turn: 4, textVersion: 'v1' })
  assert.equal(host.calls.runTask.length, 3)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002', 'AM0003'])
  assert.deepEqual(view.rows.map(item => item.summary), ['自动整理第一条', '自动整理第二条', '自动整理第三条'])
  assert.equal(view.coveredThrough, 4)
  logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'auto' && entry.message === '回合已结束，安排自动整理'))
})

test('开启自动整理：只有开场白或对局正在生成时不立即调用模型', async () => {
  const host = createFakeHost()
  host.setRunTask(submitRows([fields(2, { summary: '不应在开场白时调用' })]))
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(host.calls.runTask.length, 0)
  assert.deepEqual(host.records, [])

  const busyHost = createFakeHost()
  busyHost.addTurn('第二轮正文。', 'v1', '继续')
  busyHost.state.generating = true
  busyHost.setRunTask(submitRows([fields(2, { summary: '忙碌后的自动整理' })]))
  await callHost(busyHost, 'set-auto', { gameId: GAME, enabled: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(busyHost.calls.runTask.length, 0)
  busyHost.state.generating = false
  await busyHost.triggerSettled({ turn: 2, textVersion: 'v1' })
  assert.equal(busyHost.calls.runTask.length, 1)
  const view = await callHost(busyHost, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
})

test('自动整理排队：当前整理进行中又有新回合结束，完成当前后继续整理新增轮次', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  host.addTurn('第二轮正文：进入茶馆。', 'v1', '进入茶馆')
  let releaseEntered
  let releaseGate
  const entered = new Promise(resolve => { releaseEntered = resolve })
  const gate = new Promise(resolve => { releaseGate = resolve })
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const index = runs
    const tool = input.tools[0]
    if (index === 1) {
      releaseEntered()
      await gate
      const result = await tool.execute(completeSubmission([fields(2, { summary: '自动第一轮' })]))
      assert.equal(result.ok, true)
      return { text: 'ok' }
    }
    const result = await tool.execute({ rows: [fields(3, { summary: '自动第二轮' })] })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })

  const firstTrigger = host.triggerSettled({ turn: 2, textVersion: 'v1' })
  await entered
  host.addTurn('第三轮正文：发现账册缺页。', 'v1', '追问缺页')
  const secondTrigger = host.triggerSettled({ turn: 3, textVersion: 'v1' })
  releaseGate()
  await Promise.all([firstTrigger, secondTrigger])

  await waitFor(() => runs === 2, '等待第二次自动整理')
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.rows.map(item => item.summary), ['自动第一轮', '自动第二轮'])
  assert.equal(view.coveredThrough, 3)
  assert.ok(host.calls.runTask[0].prompt.includes('【第 1 轮】'))
  assert.ok(host.calls.runTask[0].prompt.includes('【第 2 轮】'))
  assert.ok(host.calls.runTask[1].prompt.includes('起始第 3 轮，结束第 3 轮'))
  assert.ok(host.calls.runTask[1].prompt.includes('【第 3 轮】'))
})

test('自动整理失败不抛给宿主，不写入且不自动重试；手动整理仍可重试成功', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute({ rows: [{ ...fields(2), chronicle_text: '太短' }] })
    assert.equal(result.ok, false)
    return { text: '模型没有给出合法提交' }
  })
  await host.triggerSettled({ turn: 2, textVersion: 'v1' })
  assert.equal(host.records.length, 0)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(host.calls.runTask.length, 1)
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'auto' && entry.level === 'warn' && entry.message === '自动整理未完成'))
  assert.ok(logs.some(entry => entry.stage === 'summarize' && entry.level === 'error' && entry.message === '整理失败'))

  host.setRunTask(submitRows([fields(2, { summary: '手动重试成功' })]))
  const manual = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(manual, { ok: true, added: 1, throughTurn: 2 })
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(item => item.summary), ['手动重试成功'])
})

test('自动整理遇到手动整理进行中会等待，手动完成后不重复整理同一批内容', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  host.addTurn('第二轮正文。', 'v1', '继续')
  let releaseEntered
  let releaseGate
  const entered = new Promise(resolve => { releaseEntered = resolve })
  const gate = new Promise(resolve => { releaseGate = resolve })
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    if (runs > 1) throw new Error('同一批内容不应再次调用模型')
    releaseEntered()
    await gate
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '手动先完成' })]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })

  const manual = callHost(host, 'summarize', { gameId: GAME })
  await entered
  const settled = host.triggerSettled({ turn: 2, textVersion: 'v1' })
  releaseGate()
  const [manualResult] = await Promise.all([manual, settled])
  assert.deepEqual(manualResult, { ok: true, added: 1, throughTurn: 2 })
  assert.equal(host.calls.runTask.length, 1)
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.deepEqual(view.rows.map(item => item.summary), ['手动先完成'])
  assert.equal(view.coveredThrough, 2)
})

test('全局数据表：整理同时保存，缺少时沿用上一条，编辑/删除/重置不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆会面。', 'v1', '继续')
  const submitted = []
  host.setRunTask(async input => {
    submitted.push(input)
    const args = submitted.length === 1
      ? completeSubmission([fields(2, { summary: '带全局状态' })])
      : submitted.length === 2
        ? { rows: [fields(3, { summary: '沿用全局状态' })] }
        : {
            rows: [fields(4, { summary: '更新全局状态' })],
            global_state: globalState({
              current_location: '城东·诊所',
              cur_time: '0407-10-20 10:30',
              prev_scene_time: '0407-10-20 09:00',
              elapsed_time: '1小时30分',
            }),
          }
    const result = await input.tools[0].execute(args)
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: 'ok' }
  })

  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.equal(host.records[0].data.version, 2)
  assert.deepEqual(host.records[0].data.tables.globalState, normalizeGlobalState(globalState()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.globalState, {
    turn: 2, textVersion: 'v1', current_location: '旧城区·茶馆', cur_time: '0407-10-20 09:00', prev_scene_time: null, elapsed_time: '0分',
  })
  assert.ok(host.calls.runTask[0].prompt.includes('全局数据表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未建立全局状态'))
  assert.ok(host.calls.runTask[0].prompt.includes('global_state'))

  host.addTurn('第三轮正文：继续调查。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.equal(host.records[1].data.kind, 'chronicle-delta') // 未提交全局状态且该轮原本没有其它表：保持旧格式
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 3)
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.ok(host.calls.runTask[1].prompt.includes('当前地点：旧城区·茶馆'))
  assert.ok(host.calls.runTask[1].prompt.includes('当前时间：0407-10-20 09:00'))

  host.addTurn('第四轮正文：转往城东诊所。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.turn, 4)
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.globalState.elapsed_time, '1小时30分')
  assert.equal(view.globalState.prev_scene_time, '0407-10-20 09:00')

  // 编辑包含全局状态的轮次记录：只改纪要，全局状态原样保留
  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  const editedRecord = host.records.find(record => record.turn === 2)
  assert.equal(editedRecord.data.kind, 'shujuku-data')
  assert.equal(editedRecord.data.tables.chronicle.rows[0].summary, '改过的第一条')
  assert.deepEqual(editedRecord.data.tables.globalState, normalizeGlobalState(globalState()))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.find(item => item.code_index === 'AM0001').summary, '改过的第一条')
  assert.equal(view.globalState.turn, 4)

  // 删除最新轮次的唯一一行：该轮信封里的全局状态仍保留
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0003' })
  const deletedRecord = host.records.find(record => record.turn === 4)
  assert.equal(deletedRecord.data.kind, 'shujuku-data')
  assert.deepEqual(deletedRecord.data.tables.chronicle.rows, [])
  assert.equal(deletedRecord.data.tables.globalState.cur_time, '0407-10-20 10:30')
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.equal(view.globalState.cur_time, '0407-10-20 10:30')

  // 重置只清空纪要与整理进度，不删除全局数据
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.globalState.turn, 4)
  assert.equal(view.globalState.current_location, '城东·诊所')
  const resetRecord = host.records.find(record => record.turn === 4)
  assert.equal(resetRecord.data.kind, 'shujuku-data')
  assert.equal(resetRecord.data.tables.chronicle.throughTurn, 0)
  assert.equal(resetRecord.data.tables.globalState.current_location, '城东·诊所')

  const logs = (await callHost(host, 'logs', { limit: 200 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"globalTime":"0407-10-20 09:00"')))
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"globalTime":"0407-10-20 10:30"')))
})

test('全局状态校验失败不写纪要，修正后可同时保存；省略 global_state 仍可保存纪要', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  const outcomes = []
  host.setRunTask(async input => {
    const tool = input.tools[0]
    outcomes.push(await tool.execute(completeSubmission(
      [fields(2, { summary: '第一次被拒' })],
      { global_state: globalState({ cur_time: '2024/01/01 09:00' }) },
    )))
    outcomes.push(await tool.execute(completeSubmission([fields(2, { summary: '修正后保存' })])))
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.equal(outcomes[0].ok, false)
  assert.match(outcomes[0].error, /当前时间格式/)
  assert.equal(outcomes[1].ok, true)
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).rows.map(item => item.summary), ['修正后保存'])
  const validationLogs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(validationLogs.some(entry => entry.stage === 'tool' && entry.level === 'warn' && entry.detail.includes('当前时间格式')))

  // 首次整理没有旧快照：只交纪要（或漏交任何一张表）会被拒绝，可在同一次任务内补交重试
  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  const missingOutcomes = []
  host2.setRunTask(async input => {
    missingOutcomes.push(await input.tools[0].execute({ rows: [fields(2, { summary: '只提交纪要' })] }))
    missingOutcomes.push(await input.tools[0].execute(completeSubmission([fields(2, { summary: '补齐八表' })])))
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host2, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.equal(missingOutcomes[0].ok, false)
  assert.match(missingOutcomes[0].error, /必须一次显式提交全部八张表/)
  assert.match(missingOutcomes[0].error, /global_state、protagonist、options、protagonist_skills、inventory、quests、important_characters/)
  assert.equal(missingOutcomes[1].ok, true)
  const view = await callHost(host2, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_1, options().option_1)
  assert.deepEqual(view.protagonistSkills.rows, [])
  assert.deepEqual(view.inventory.rows, [])
  assert.deepEqual(view.quests.rows, [])
  assert.deepEqual(view.importantCharacters.rows, [])
  assert.deepEqual(view.rows.map(item => item.summary), ['补齐八表'])
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
})

test('手动编辑全局数据表：只改全局字段并保留同轮纪要，校验失败不写入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '第一条' })]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const patch = {
    current_location: '城东·诊所',
    cur_time: '0407-10-20 10:30',
    prev_scene_time: '0407-10-20 09:00',
    elapsed_time: '1小时30分',
  }
  assert.deepEqual(await callHost(host, 'update-global', { gameId: GAME, patch }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.globalState.cur_time, '0407-10-20 10:30')
  assert.equal(view.globalState.prev_scene_time, '0407-10-20 09:00')
  assert.equal(view.globalState.elapsed_time, '1小时30分')
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.rows[0].summary, '第一条')
  assert.equal(view.coveredThrough, 2)
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].code_index, 'AM0001')
  assert.equal(record.data.tables.globalState.current_location, '城东·诊所')

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-global', {
    gameId: GAME, patch: { cur_time: '2024/01/01 00:00' },
  }), /当前时间格式/)
  await assert.rejects(callHost(host, 'update-global', {
    gameId: GAME, patch: { elapsed_time: '3 小时' },
  }), /经过的时间格式/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.cur_time, '0407-10-20 10:30')
  assert.equal(view.globalState.elapsed_time, '1小时30分')
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'global' && entry.level === 'info' && entry.message === '全局数据已保存'))
  assert.ok(logs.some(entry => entry.stage === 'global' && entry.level === 'error' && entry.message === '保存全局数据失败'))
})

test('手动编辑全局数据：同一轮没有纪要及时也可保存，之后整理会保留它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'update-global', { gameId: GAME, patch: globalState() }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(host.records.length, 1)
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.equal(host.records[0].data.tables.chronicle, undefined)
  assert.equal(host.records[0].data.tables.globalState.cur_time, '0407-10-20 09:00')

  host.setRunTask(submitRows([fields(2, { summary: '整理后保留手动全局数据' })]))
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(host.records.length, 1)
  assert.equal(host.records[0].data.tables.chronicle.rows[0].code_index, 'AM0001')
  assert.equal(host.records[0].data.tables.globalState.elapsed_time, '0分')
})

test('全局数据随当前剧情线和轮次版本可见：回退、重生成后显示对应状态', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  let stateToSubmit = globalState()
  host.setRunTask(async input => {
    const submission = {
      rows: [fields(host.state.turn, { summary: `第${host.state.turn}轮纪要` })],
      global_state: stateToSubmit,
    }
    const result = await input.tools[0].execute(host.state.turn === 2 ? completeSubmission(submission.rows, { global_state: stateToSubmit }) : submission)
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME }) // turn 2 v1 -> A
  const stateA = globalState()

  host.addTurn('第三轮正文（第一版）。', 'v1', '继续')
  const stateB = globalState({
    current_location: '城东·诊所', cur_time: '0407-10-20 10:30',
    prev_scene_time: '0407-10-20 09:00', elapsed_time: '1小时30分',
  })
  stateToSubmit = stateB
  await callHost(host, 'summarize', { gameId: GAME }) // turn 3 v1 -> B
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.turn, 3)
  assert.equal(view.globalState.current_location, '城东·诊所')

  // 回退到第 2 轮：第 3 轮记录不可见，全局数据回到第 2 轮保存的 A
  host.state.turn = 2
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 2)
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, stateA.current_location)
  assert.equal(view.globalState.cur_time, stateA.cur_time)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])

  // 在第 3 轮重新生成新版本 v2：整理保存新分支 C，不覆盖旧 v1 的 B
  host.publishTurn(3, '第三轮正文（重生成版本）。', 'v2', '继续')
  const stateC = globalState({
    current_location: '旧城区·旅馆', cur_time: '0407-10-20 12:00',
    prev_scene_time: '0407-10-20 09:00', elapsed_time: '3小时',
  })
  stateToSubmit = stateC
  await callHost(host, 'summarize', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 3)
  assert.equal(view.globalState.current_location, '旧城区·旅馆')
  assert.equal(view.globalState.cur_time, '0407-10-20 12:00')
  assert.equal(host.records.filter(record => record.turn === 3).length, 2)
  const v1Record = host.records.find(record => record.turn === 3 && record.textVersion === 'v1')
  const v2Record = host.records.find(record => record.turn === 3 && record.textVersion === 'v2')
  assert.equal(v1Record.data.tables.globalState.current_location, '城东·诊所')
  assert.equal(v2Record.data.tables.globalState.current_location, '旧城区·旅馆')

  // 切回旧版本 v1：仍是 B；两个版本各自保留纪要与全局数据
  host.versions.set(3, 'v1')
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.deepEqual(v1Record.data.tables.chronicle.rows.map(item => item.code_index), ['AM0002'])
  // 两个版本各自是独立分支：都从第 2 轮已有 AM0001 接续，各自分配 AM0002
  assert.deepEqual(v2Record.data.tables.chronicle.rows.map(item => item.code_index), ['AM0002'])
})

test('主角信息表：整理同时保存，缺少时沿用上一条，编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：主角在旧档案室任职后离开。', 'v1', '继续')
  const submitted = []
  host.setRunTask(async input => {
    submitted.push(input)
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '建立主角信息' })], { protagonist: protagonist() }))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  assert.ok(submitted[0].prompt.includes('主角信息表'))
  assert.ok(submitted[0].prompt.includes('尚未建立主角信息'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.protagonist, normalizeProtagonistInfo(protagonist()))
  assert.equal(host.records[0].data.tables.globalState.current_location, '旧城区·茶馆')
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.protagonist, { turn: 2, textVersion: 'v1', ...protagonist() })
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"protagonistName":"沈砚"')))

  // 下一次整理省略 protagonist：纪要照常保存，主角信息沿用上一条可见记录
  host.addTurn('第三轮正文：继续调查。', 'v1', '继续')
  host.setRunTask(submitPlainRows([fields(3, { summary: '未提交主角信息的整理' })]))
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('人物名称：沈砚'))
  assert.ok(host.calls.runTask[1].prompt.includes('过往经历：曾在旧档案室任职'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonist.turn, 2)
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  // 编辑/删除纪要、重置纪要都不改主角信息
  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  const edited = host.records.find(record => record.turn === 2)
  assert.equal(edited.data.tables.globalState.current_location, '旧城区·茶馆')
  assert.equal(edited.data.tables.protagonist.char_name, '沈砚')
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  const resetRecord = host.records.find(record => record.turn === 2)
  assert.equal(resetRecord.data.tables.chronicle.throughTurn, 0)
  assert.equal(resetRecord.data.tables.protagonist.char_name, '沈砚')
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.protagonist.turn, 2)
  assert.equal(view.protagonist.occupation, '调查员')
})

test('手动编辑主角信息表：保留同轮纪要与其它表，校验失败不写入；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '同时保存三张表' })], { protagonist: protagonist() }))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })

  assert.deepEqual(await callHost(host, 'update-protagonist', {
    gameId: GAME,
    patch: { occupation: '档案馆顾问', past_experience: '离开旧档案室后成为顾问' },
  }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.protagonist.past_experience, '离开旧档案室后成为顾问')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.protagonist.personality, '谨慎，寡言')
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '同时保存三张表')
  assert.equal(record.data.tables.globalState.cur_time, '0407-10-20 09:00')
  assert.equal(record.data.tables.protagonist.occupation, '档案馆顾问')

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-protagonist', { gameId: GAME, patch: { char_name: '   ' } }), /人物名称不能为空/)
  await assert.rejects(callHost(host, 'update-protagonist', { gameId: GAME, patch: { past_experience: '甲'.repeat(301) } }), /过往经历不能超过 300 字/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.protagonist.char_name, '沈砚')
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'protagonist' && entry.level === 'info' && entry.message === '主角信息已保存'))
  assert.ok(logs.some(entry => entry.stage === 'protagonist' && entry.level === 'error' && entry.message === '保存主角信息失败'))

  // 同一轮没有纪要与全局数据时，也可先保存纯主角信息信封
  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-protagonist', { gameId: GAME, patch: protagonist() }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.protagonist.turn, 2)
  assert.equal(view2.protagonist.char_name, '沈砚')
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.protagonist.occupation, '调查员')
})

test('选项表：整理时随纪要生成四项下一轮选项，省略时沿用上一条，编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆内有人低声交谈。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '生成下一步选项' })], { options: options() }))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.ok(host.calls.runTask[0].prompt.includes('选项表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未生成选项'))
  assert.ok(host.calls.runTask[0].prompt.includes('options'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.options, normalizeOptionsInfo(options()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.options, { turn: 2, textVersion: 'v1', ...options() })
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"optionsCount":4')))

  // 下一次整理省略 options：纪要照常保存，选项沿用上一条可见记录
  host.addTurn('第三轮正文：掌柜递出旧账册。', 'v1', '继续')
  host.setRunTask(submitPlainRows([fields(3, { summary: '未提交选项的整理' })]))
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('已有选项'))
  assert.ok(host.calls.runTask[1].prompt.includes('主角向掌柜打听失踪货物线索'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.options.turn, 2)
  assert.equal(view.options.option_4, '主角借机凑近低声试探对方真实意图')
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  // 编辑、删除纪要及重置纪要都不改选项表
  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.options.option_1, '主角向掌柜打听失踪货物线索')
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.options.turn, 2)
  assert.equal(view.options.option_3, '主角递出清水安抚受惊的同行者')
})

test('手动编辑选项表：只改传入选项并保留同轮纪要；校验失败不写入；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '带选项的整理' })], { protagonist: protagonist(), options: options() }))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })

  assert.deepEqual(await callHost(host, 'update-options', {
    gameId: GAME, patch: { option_1: '主角翻看账册缺页对应的旧记录' },
  }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.options.option_1, '主角翻看账册缺页对应的旧记录')
  assert.equal(view.options.option_2, options().option_2)
  assert.equal(view.options.option_4, options().option_4)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.char_name, '沈砚')
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '带选项的整理')
  assert.equal(record.data.tables.options.option_1, '主角翻看账册缺页对应的旧记录')
  assert.equal(record.data.tables.protagonist.char_name, '沈砚')

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-options', { gameId: GAME, patch: { option_2: '   ' } }), /选项二不能为空/)
  await assert.rejects(callHost(host, 'update-options', { gameId: GAME, patch: { option_3: '甲'.repeat(121) } }), /选项三不能超过 120 字/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.options.option_1, '主角翻看账册缺页对应的旧记录')
  assert.equal(view.options.option_2, options().option_2)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'options' && entry.level === 'info' && entry.message === '选项已保存'))
  assert.ok(logs.some(entry => entry.stage === 'options' && entry.level === 'error' && entry.message === '保存选项失败'))

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-options', { gameId: GAME, patch: options() }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.protagonist, null)
  assert.equal(view2.options.turn, 2)
  assert.equal(view2.options.option_3, options().option_3)
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.options.option_4, options().option_4)
})

test('主角技能表：整理时校验并保存完整列表，省略沿用上一条，空数组清空；编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：主角熟练处理外伤。', 'v1', '继续')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const tool = input.tools[0]
    if (runs === 1) {
      const bad = await tool.execute(completeSubmission(
        [fields(2, { summary: '非法技能' })],
        { protagonist_skills: [{ skill_name: '野外急救', skill_type: '装备' }] },
      ))
      assert.equal(bad.ok, false)
      assert.match(bad.error, /只能是“主动”或“被动”/)
      const good = await tool.execute(completeSubmission(
        [fields(2, { summary: '学会技能' })],
        { protagonist_skills: skills() },
      ))
      assert.equal(good.ok, true)
    } else if (runs === 2) {
      const result = await tool.execute({ rows: [fields(3, { summary: '未提交技能快照' })] })
      assert.equal(result.ok, true)
    } else {
      const result = await tool.execute({ rows: [fields(4, { summary: '失去全部技能' })], protagonist_skills: [] })
      assert.equal(result.ok, true)
    }
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.ok(host.calls.runTask[0].prompt.includes('主角技能表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未记录主角技能'))
  assert.ok(host.calls.runTask[0].prompt.includes('protagonist_skills'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.protagonistSkills, normalizeProtagonistSkills(skills()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonistSkills.turn, 2)
  assert.deepEqual(view.protagonistSkills.rows, skills())
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'tool' && entry.level === 'warn' && entry.detail.includes('只能是“主动”或“被动”')))
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"skillsCount":2')))

  // 下一次整理省略 protagonist_skills：沿用上一条可见快照，纪要继续保存
  host.addTurn('第三轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('已有技能'))
  assert.ok(host.calls.runTask[1].prompt.includes('野外急救（主动）'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonistSkills.turn, 2)
  assert.deepEqual(view.protagonistSkills.rows, skills())
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  // 明确提交空数组：保存空快照，清空旧技能
  host.addTurn('第四轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonistSkills.turn, 4)
  assert.deepEqual(view.protagonistSkills.rows, [])
  logs = (await callHost(host, 'logs', { limit: 200 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"skillsCount":0')))

  // 编辑/删除纪要、重置纪要均不改变技能快照
  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.protagonistSkills.rows.length, 2)
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.protagonistSkills.turn, 4)
  assert.deepEqual(view.protagonistSkills.rows, [])
  assert.equal(host.records.find(record => record.turn === 2).data.tables.protagonistSkills.rows.length, 2)
})

test('手动编辑主角技能表：完整替换、保留同轮纪要与其它表、非法拒绝；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '带技能的整理' })],
      { protagonist_skills: skills() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const nextRows = [
    { skill_name: '野外急救', skill_type: '主动', skill_level: '精通', effect_desc: '可在低光环境下快速止血' },
    { skill_name: '档案检索', skill_type: '被动', skill_level: '', effect_desc: '快速查找旧档案' },
  ]
  assert.deepEqual(await callHost(host, 'update-skills', { gameId: GAME, rows: nextRows }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonistSkills.turn, 2)
  assert.deepEqual(view.protagonistSkills.rows, nextRows)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '带技能的整理')
  assert.equal(record.data.tables.globalState.cur_time, '0407-10-20 09:00')
  assert.equal(record.data.tables.protagonistSkills.rows.length, 2)

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-skills', { gameId: GAME, rows: [nextRows[0], { ...nextRows[1], skill_name: '野外急救' }] }), /技能名称不能重复/)
  await assert.rejects(callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '新技能', skill_type: '装备' }] }), /只能是“主动”或“被动”/)
  await assert.rejects(callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '  ', skill_type: '主动' }] }), /技能名称不能为空/)
  await assert.rejects(callHost(host, 'update-skills', { gameId: GAME, rows: null }), /修改内容无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.protagonistSkills.rows, nextRows)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'skills' && entry.level === 'info' && entry.message === '主角技能已保存'))
  assert.ok(logs.some(entry => entry.stage === 'skills' && entry.level === 'error' && entry.message === '保存主角技能失败'))

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.deepEqual(view.protagonistSkills.rows, nextRows)

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-skills', { gameId: GAME, rows: [nextRows[0]] }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.protagonistSkills.turn, 2)
  assert.deepEqual(view2.protagonistSkills.rows, [nextRows[0]])
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.protagonistSkills.rows.length, 1)
})

test('背包物品表：整理时校验并保存完整列表，省略沿用上一条，空数组清空；编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：翻找旧档案室，找到铜钥匙与急救绷带。', 'v1', '继续')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const tool = input.tools[0]
    if (runs === 1) {
      const bad = await tool.execute(completeSubmission(
        [fields(2, { summary: '非法物品' })],
        { inventory: [{ item_name: '铜钥匙', quantity: 0 }] },
      ))
      assert.equal(bad.ok, false)
      assert.match(bad.error, /数量必须是正整数/)
      const good = await tool.execute(completeSubmission(
        [fields(2, { summary: '获得物品' })],
        { inventory: inventory() },
      ))
      assert.equal(good.ok, true)
    } else if (runs === 2) {
      const result = await tool.execute({ rows: [fields(3, { summary: '未提交背包快照' })] })
      assert.equal(result.ok, true)
    } else {
      const result = await tool.execute({ rows: [fields(4, { summary: '背包丢失全部物品' })], inventory: [] })
      assert.equal(result.ok, true)
    }
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.ok(host.calls.runTask[0].prompt.includes('背包物品表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未记录背包物品'))
  assert.ok(host.calls.runTask[0].prompt.includes('inventory'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.inventory, normalizeInventory(inventory()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.inventory.turn, 2)
  assert.deepEqual(view.inventory.rows, inventory())
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'tool' && entry.level === 'warn' && entry.detail.includes('数量必须是正整数')))
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"inventoryCount":2')))

  host.addTurn('第三轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('已有物品'))
  assert.ok(host.calls.runTask[1].prompt.includes('铜钥匙 ×1'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.inventory.turn, 2)
  assert.deepEqual(view.inventory.rows, inventory())
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  host.addTurn('第四轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.inventory.turn, 4)
  assert.deepEqual(view.inventory.rows, [])
  logs = (await callHost(host, 'logs', { limit: 200 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"inventoryCount":0')))

  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.inventory.rows.length, 2)
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.inventory.turn, 4)
  assert.deepEqual(view.inventory.rows, [])
  assert.equal(host.records.find(record => record.turn === 2).data.tables.inventory.rows.length, 2)
})

test('手动编辑背包物品表：完整替换、保留同轮纪要与其它表、非法拒绝；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '带背包的整理' })],
      { inventory: inventory() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const nextRows = [
    { item_name: '急救绷带', quantity: '5', description: '处理外伤的基础用品', category: '消耗品' },
    { item_name: '干粮', quantity: 2, description: '', category: '消耗品' },
  ]
  assert.deepEqual(await callHost(host, 'update-inventory', { gameId: GAME, rows: nextRows }), { ok: true })
  const expected = [
    { item_name: '急救绷带', quantity: 5, description: '处理外伤的基础用品', category: '消耗品' },
    { item_name: '干粮', quantity: 2, description: '', category: '消耗品' },
  ]
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.inventory.turn, 2)
  assert.deepEqual(view.inventory.rows, expected)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '带背包的整理')
  assert.equal(record.data.tables.globalState.cur_time, '0407-10-20 09:00')
  assert.deepEqual(record.data.tables.inventory.rows, expected)

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-inventory', { gameId: GAME, rows: [expected[0], { ...expected[1], item_name: '急救绷带' }] }), /物品名称不能重复/)
  await assert.rejects(callHost(host, 'update-inventory', { gameId: GAME, rows: [{ item_name: '钥匙', quantity: 0 }] }), /数量必须是正整数/)
  await assert.rejects(callHost(host, 'update-inventory', { gameId: GAME, rows: [{ item_name: '钥匙', quantity: '两把' }] }), /数量必须是正整数/)
  await assert.rejects(callHost(host, 'update-inventory', { gameId: GAME, rows: null }), /修改内容无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.inventory.rows, expected)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'inventory' && entry.level === 'info' && entry.message === '背包物品已保存'))
  assert.ok(logs.some(entry => entry.stage === 'inventory' && entry.level === 'error' && entry.message === '保存背包物品失败'))

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.deepEqual(view.inventory.rows, expected)

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-inventory', { gameId: GAME, rows: [{ item_name: '铜钥匙', quantity: 1 }] }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.inventory.turn, 2)
  assert.deepEqual(view2.inventory.rows, [{ item_name: '铜钥匙', quantity: 1, description: '', category: '' }])
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.inventory.rows.length, 1)
})

test('任务与事件表：整理时校验并保存完整列表，省略沿用上一条，空数组清空；编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：老周委托核查仓库失窃案，又听说账册缺页。', 'v1', '继续')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const tool = input.tools[0]
    if (runs === 1) {
      const bad = await tool.execute(completeSubmission(
        [fields(2, { summary: '非法任务' })],
        { quests: [{ quest_name: '核查仓库失窃案', quest_type: '日常任务' }] },
      ))
      assert.equal(bad.ok, false)
      assert.match(bad.error, /只能是“主线任务”或“支线任务”/)
      const good = await tool.execute(completeSubmission(
        [fields(2, { summary: '记下任务' })],
        { quests: quests() },
      ))
      assert.equal(good.ok, true)
    } else if (runs === 2) {
      const result = await tool.execute({ rows: [fields(3, { summary: '未提交任务快照' })] })
      assert.equal(result.ok, true)
    } else {
      const result = await tool.execute({ rows: [fields(4, { summary: '任务全部完结' })], quests: [] })
      assert.equal(result.ok, true)
    }
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.ok(host.calls.runTask[0].prompt.includes('任务与事件表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未记录任务与事件'))
  assert.ok(host.calls.runTask[0].prompt.includes('quests'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.quests, normalizeQuests(quests()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.quests.turn, 2)
  assert.deepEqual(view.quests.rows, normalizeQuests(quests()).rows)
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'tool' && entry.level === 'warn' && entry.detail.includes('只能是“主线任务”或“支线任务”')))
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"questsCount":2')))

  host.addTurn('第三轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('已有任务'))
  assert.ok(host.calls.runTask[1].prompt.includes('[主线任务] 核查仓库失窃案'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.quests.turn, 2)
  assert.equal(view.quests.rows.length, 2)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  host.addTurn('第四轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.quests.turn, 4)
  assert.deepEqual(view.quests.rows, [])
  logs = (await callHost(host, 'logs', { limit: 200 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"questsCount":0')))

  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.quests.rows.length, 2)
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.quests.turn, 4)
  assert.deepEqual(view.quests.rows, [])
  assert.equal(host.records.find(record => record.turn === 2).data.tables.quests.rows.length, 2)
})

test('重要角色表：整理时校验并保存完整列表，省略沿用上一条，空数组清空；编辑/删除/重置纪要不改它', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：城东诊所医师林默与茶馆掌柜周伯登场。', 'v1', '继续')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const tool = input.tools[0]
    if (runs === 1) {
      const bad = await tool.execute(completeSubmission(
        [fields(2, { summary: '非法角色' })],
        { important_characters: [{ name: '林默', brief_intro: '城东诊所医师', is_absent: '可能' }] },
      ))
      assert.equal(bad.ok, false)
      assert.match(bad.error, /只能是“是”或“否”/)
      const good = await tool.execute(completeSubmission(
        [fields(2, { summary: '记下重要角色' })],
        { important_characters: characters() },
      ))
      assert.equal(good.ok, true)
    } else if (runs === 2) {
      const result = await tool.execute({ rows: [fields(3, { summary: '未提交角色快照' })] })
      assert.equal(result.ok, true)
    } else {
      const result = await tool.execute({ rows: [fields(4, { summary: '角色全部离场或清空' })], important_characters: [] })
      assert.equal(result.ok, true)
    }
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  assert.ok(host.calls.runTask[0].prompt.includes('重要角色表'))
  assert.ok(host.calls.runTask[0].prompt.includes('尚未记录重要角色'))
  assert.ok(host.calls.runTask[0].prompt.includes('important_characters'))
  assert.equal(host.records[0].data.kind, 'shujuku-data')
  assert.deepEqual(host.records[0].data.tables.importantCharacters, normalizeImportantCharacters(characters()))
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.turn, 2)
  assert.deepEqual(view.importantCharacters.rows, normalizeImportantCharacters(characters()).rows)
  let logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'tool' && entry.level === 'warn' && entry.detail.includes('只能是“是”或“否”')))
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"charactersCount":2')))

  host.addTurn('第三轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(host.calls.runTask[1].prompt.includes('已有角色'))
  assert.ok(host.calls.runTask[1].prompt.includes('林默'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.turn, 2)
  assert.equal(view.importantCharacters.rows.length, 2)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  host.addTurn('第四轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.turn, 4)
  assert.deepEqual(view.importantCharacters.rows, [])
  logs = (await callHost(host, 'logs', { limit: 200 })).entries
  assert.ok(logs.some(entry => entry.stage === 'save' && entry.detail.includes('"charactersCount":0')))

  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0001', patch: { summary: '改过的第一条' } })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.importantCharacters.rows.length, 2)
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0002' })
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.importantCharacters.turn, 4)
  assert.deepEqual(view.importantCharacters.rows, [])
  assert.equal(host.records.find(record => record.turn === 2).data.tables.importantCharacters.rows.length, 2)
})

test('手动编辑任务与事件表：完整替换、保留同轮纪要与其它表、非法拒绝；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '带任务的整理' })],
      { quests: quests() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const nextRows = [
    { ...quests()[0], current_progress: '已取得值班记录', time_limit: '剩余2天' },
    { quest_name: '采购止血药', quest_type: '支线任务', issuer: '林默' },
  ]
  assert.deepEqual(await callHost(host, 'update-quests', { gameId: GAME, rows: nextRows }), { ok: true })
  const expected = normalizeQuests(nextRows).rows
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.quests.turn, 2)
  assert.deepEqual(view.quests.rows, expected)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '带任务的整理')
  assert.equal(record.data.tables.globalState.cur_time, '0407-10-20 09:00')
  assert.deepEqual(record.data.tables.quests.rows, expected)

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-quests', { gameId: GAME, rows: [expected[0], { ...expected[1], quest_name: '核查仓库失窃案' }] }), /任务名称不能重复/)
  await assert.rejects(callHost(host, 'update-quests', { gameId: GAME, rows: [{ quest_name: '核对账册', quest_type: '日常任务' }] }), /只能是“主线任务”或“支线任务”/)
  await assert.rejects(callHost(host, 'update-quests', { gameId: GAME, rows: [{ quest_name: '  ', quest_type: '支线任务' }] }), /任务名称不能为空/)
  await assert.rejects(callHost(host, 'update-quests', { gameId: GAME, rows: null }), /修改内容无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.quests.rows, expected)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'quests' && entry.level === 'info' && entry.message === '任务与事件已保存'))
  assert.ok(logs.some(entry => entry.stage === 'quests' && entry.level === 'error' && entry.message === '保存任务与事件失败'))

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.deepEqual(view.quests.rows, expected)

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-quests', { gameId: GAME, rows: [nextRows[0]] }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.quests.turn, 2)
  assert.deepEqual(view2.quests.rows, normalizeQuests([nextRows[0]]).rows)
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.quests.rows.length, 1)
})

test('手动编辑重要角色表：完整替换、保留同轮纪要与其它表、非法拒绝；无数据可新建', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '带角色的整理' })],
      { important_characters: characters() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const nextRows = [
    { ...characters()[0], is_absent: '是', past_experience: '协助主角脱险后暂离城东。' },
    { ...characters()[1], name: '许七', brief_intro: '诊所学徒' },
  ]
  assert.deepEqual(await callHost(host, 'update-characters', { gameId: GAME, rows: nextRows }), { ok: true })
  const expected = normalizeImportantCharacters(nextRows).rows
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.turn, 2)
  assert.deepEqual(view.importantCharacters.rows, expected)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.kind, 'shujuku-data')
  assert.equal(record.data.tables.chronicle.rows[0].summary, '带角色的整理')
  assert.equal(record.data.tables.globalState.cur_time, '0407-10-20 09:00')
  assert.deepEqual(record.data.tables.importantCharacters.rows, expected)

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-characters', { gameId: GAME, rows: [expected[0], { ...expected[1], name: '林默' }] }), /角色姓名不能重复/)
  await assert.rejects(callHost(host, 'update-characters', { gameId: GAME, rows: [{ name: '许七', is_absent: '可能' }] }), /只能是“是”或“否”/)
  await assert.rejects(callHost(host, 'update-characters', { gameId: GAME, rows: [{ name: '许七', brief_intro: '甲'.repeat(16) }] }), /一句话介绍不能超过 15 字/)
  await assert.rejects(callHost(host, 'update-characters', { gameId: GAME, rows: [{ name: '  ' }] }), /角色姓名不能为空/)
  await assert.rejects(callHost(host, 'update-characters', { gameId: GAME, rows: null }), /修改内容无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.importantCharacters.rows, expected)
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'characters' && entry.level === 'info' && entry.message === '重要角色已保存'))
  assert.ok(logs.some(entry => entry.stage === 'characters' && entry.level === 'error' && entry.message === '保存重要角色失败'))

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.deepEqual(view.importantCharacters.rows, expected)

  const host2 = createFakeHost()
  host2.addTurn('第二轮正文。', 'v1', '继续')
  assert.deepEqual(await callHost(host2, 'update-characters', { gameId: GAME, rows: [nextRows[0]] }), { ok: true })
  const view2 = await callHost(host2, 'read', { gameId: GAME })
  assert.deepEqual(view2.rows, [])
  assert.equal(view2.coveredThrough, 0)
  assert.equal(view2.globalState, null)
  assert.equal(view2.importantCharacters.turn, 2)
  assert.deepEqual(view2.importantCharacters.rows, normalizeImportantCharacters([nextRows[0]]).rows)
  assert.equal(host2.records[0].data.kind, 'shujuku-data')
  assert.equal(host2.records[0].data.tables.chronicle, undefined)
  assert.equal(host2.records[0].data.tables.importantCharacters.rows.length, 1)
})

test('八张表同轮共存：一次整理保存全部，再逐一手工维护互不覆盖，重置只清纪要', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute({
      rows: [fields(2, { summary: '一次保存八张表' })],
      global_state: globalState(),
      protagonist: protagonist(),
      options: options(),
      protagonist_skills: skills(),
      inventory: inventory(),
      quests: quests(),
      important_characters: characters(),
    })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_4, options().option_4)
  assert.equal(view.protagonistSkills.rows.length, 2)
  assert.equal(view.inventory.rows.length, 2)
  assert.equal(view.quests.rows.length, 2)
  assert.equal(view.importantCharacters.rows.length, 2)
  const tables = host.records.find(record => record.turn === 2).data.tables
  for (const key of ['chronicle', 'globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters']) {
    assert.ok(tables[key], `信封应包含 ${key}`)
  }

  await callHost(host, 'update-global', { gameId: GAME, patch: { current_location: '城东·诊所' } })
  await callHost(host, 'update-protagonist', { gameId: GAME, patch: { occupation: '档案馆顾问' } })
  await callHost(host, 'update-options', { gameId: GAME, patch: { option_1: '主角先去城东诊所' } })
  await callHost(host, 'update-skills', { gameId: GAME, rows: [skills()[0]] })
  await callHost(host, 'update-inventory', { gameId: GAME, rows: [inventory()[1]] })
  await callHost(host, 'update-quests', { gameId: GAME, rows: [{ ...quests()[0], current_progress: '已取得值班记录' }] })
  await callHost(host, 'update-characters', { gameId: GAME, rows: [{ ...characters()[0], is_absent: '是' }] })

  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.rows[0].summary, '一次保存八张表')
  assert.equal(view.coveredThrough, 2)
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.globalState.cur_time, '0407-10-20 09:00')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_1, '主角先去城东诊所')
  assert.equal(view.options.option_4, options().option_4)
  assert.equal(view.protagonistSkills.rows.length, 1)
  assert.equal(view.protagonistSkills.rows[0].skill_name, '野外急救')
  assert.deepEqual(view.inventory.rows.map(item => item.item_name), ['铜钥匙'])
  assert.equal(view.quests.rows.length, 1)
  assert.equal(view.quests.rows[0].current_progress, '已取得值班记录')
  assert.equal(view.importantCharacters.rows.length, 1)
  assert.equal(view.importantCharacters.rows[0].is_absent, '是')
  assert.equal(view.importantCharacters.rows[0].name, '林默')
  // 七次手工维护都写同一轮信封，最后仍只保留一条轮次记录且所有表都在
  assert.equal(host.records.filter(record => record.turn === 2).length, 1)
  const finalTables = host.records.find(record => record.turn === 2).data.tables
  for (const key of ['chronicle', 'globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters']) {
    assert.ok(finalTables[key], `逐一手工维护后仍应保留 ${key}`)
  }

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.options.option_1, '主角先去城东诊所')
  assert.equal(view.protagonistSkills.rows.length, 1)
  assert.equal(view.inventory.rows.length, 1)
  assert.equal(view.quests.rows.length, 1)
  assert.equal(view.importantCharacters.rows.length, 1)
})

test('八张表快照随当前剧情线与轮次版本可见：回退读第2轮，重生成v2独立，切回v1保留', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  const state2 = {
    global: globalState(), protagonist: protagonist(), options: options(),
    skills: [skills()[0]], inventory: [inventory()[0]], quests: [quests()[0]], characters: [characters()[0]],
  }
  const state3v1 = {
    global: globalState({
      current_location: '城东·诊所', cur_time: '0407-10-20 10:30',
      prev_scene_time: '0407-10-20 09:00', elapsed_time: '1小时30分',
    }),
    protagonist: protagonist({ occupation: '档案馆顾问' }),
    options: options({ option_1: 'v1 新选项' }),
    skills: [skills()[1]],
    inventory: [inventory()[1]],
    quests: [{ ...quests()[1], current_progress: 'v1进度' }],
    characters: [{ ...characters()[0], is_absent: '是' }],
  }
  const state3v2 = {
    global: globalState({
      current_location: '旧城区·旅馆', cur_time: '0407-10-20 12:00',
      prev_scene_time: '0407-10-20 09:00', elapsed_time: '3小时',
    }),
    protagonist: protagonist({ occupation: '旅馆老板' }),
    options: options({ option_1: 'v2 新选项' }),
    skills: [],
    inventory: [],
    quests: [],
    characters: [characters()[1]],
  }
  host.setRunTask(async input => {
    const turn = host.state.turn
    const version = host.versions.get(turn)
    const state = turn === 2 ? state2 : version === 'v2' ? state3v2 : state3v1
    const result = await input.tools[0].execute({
      rows: [fields(turn, { summary: `第${turn}轮-${version}` })],
      global_state: state.global,
      protagonist: state.protagonist,
      options: state.options,
      protagonist_skills: state.skills,
      inventory: state.inventory,
      quests: state.quests,
      important_characters: state.characters,
    })
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  await callHost(host, 'summarize', { gameId: GAME })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.options.option_1, 'v1 新选项')
  assert.deepEqual(view.protagonistSkills.rows, [skills()[1]])
  assert.deepEqual(view.inventory.rows, normalizeInventory([inventory()[1]]).rows)
  assert.deepEqual(view.quests.rows, normalizeQuests([{ ...quests()[1], current_progress: 'v1进度' }]).rows)
  assert.equal(view.importantCharacters.rows[0].is_absent, '是')

  // 回退到第 2 轮：第 3 轮所有表的快照均不可见
  host.state.turn = 2
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.turn, 2)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.turn, 2)
  assert.equal(view.protagonist.occupation, '调查员')
  assert.equal(view.options.turn, 2)
  assert.equal(view.options.option_1, options().option_1)
  assert.equal(view.protagonistSkills.turn, 2)
  assert.deepEqual(view.protagonistSkills.rows, [skills()[0]])
  assert.equal(view.inventory.turn, 2)
  assert.deepEqual(view.inventory.rows, normalizeInventory([inventory()[0]]).rows)
  assert.equal(view.quests.turn, 2)
  assert.equal(view.quests.rows[0].quest_name, '核查仓库失窃案')
  assert.equal(view.importantCharacters.turn, 2)
  assert.equal(view.importantCharacters.rows[0].name, '林默')

  // 第 3 轮重生成 v2：保存独立的新分支快照，不覆盖旧 v1
  host.publishTurn(3, '第三轮正文（重生成）。', 'v2', '继续')
  await callHost(host, 'summarize', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '旧城区·旅馆')
  assert.equal(view.protagonist.occupation, '旅馆老板')
  assert.equal(view.options.option_1, 'v2 新选项')
  assert.deepEqual(view.protagonistSkills.rows, [])
  assert.deepEqual(view.inventory.rows, [])
  assert.deepEqual(view.quests.rows, [])
  assert.equal(view.importantCharacters.rows[0].name, '周伯')
  assert.equal(host.records.filter(record => record.turn === 3).length, 2)

  // 切回旧 v1：仍是旧分支的第 3 轮快照与编号
  host.versions.set(3, 'v1')
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.options.option_1, 'v1 新选项')
  assert.deepEqual(view.protagonistSkills.rows, [skills()[1]])
  assert.deepEqual(view.inventory.rows, normalizeInventory([inventory()[1]]).rows)
  assert.equal(view.quests.rows[0].current_progress, 'v1进度')
  assert.equal(view.importantCharacters.rows[0].is_absent, '是')
  assert.deepEqual(view.rows.map(item => item.summary), ['第2轮-v1', '第3轮-v1'])
})

test('自动整理跨回合：省略表的回合沿用快照，手工维护后下一轮自动整理带入新值，回退恢复', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  host.addTurn('第二轮正文：茶馆会面。', 'v1', '继续')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const tool = input.tools[0]
    const result = runs === 1
      ? await tool.execute({
          rows: [fields(2, { summary: '第二轮纪要' })],
          global_state: globalState(), protagonist: protagonist(), options: options(),
          protagonist_skills: skills(), inventory: inventory(), quests: quests(), important_characters: characters(),
        })
      : await tool.execute({ rows: [fields(host.state.turn, { summary: `第${host.state.turn}轮纪要` })] })
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: 'ok' }
  })
  await host.triggerSettled({ turn: 2, textVersion: 'v1' })
  assert.equal(runs, 1)
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.protagonist.turn, 2)
  assert.equal(view.options.turn, 2)
  assert.equal(view.protagonistSkills.turn, 2)
  assert.equal(view.inventory.turn, 2)
  assert.equal(view.quests.turn, 2)
  assert.equal(view.importantCharacters.turn, 2)

  // 第三轮自动整理：模型只交纪要，提示词仍带全部表的上一轮值，视图沿用第 2 轮快照
  host.addTurn('第三轮正文。', 'v1', '继续')
  await host.triggerSettled({ turn: 3, textVersion: 'v1' })
  assert.equal(runs, 2)
  const prompt3 = host.calls.runTask[1].prompt
  for (const text of ['当前地点：旧城区·茶馆', '人物名称：沈砚', '已有选项', '过目不忘', '铜钥匙 ×1', '核查仓库失窃案', '林默']) {
    assert.ok(prompt3.includes(text), `第三轮整理提示词应包含 ${text}`)
  }
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])
  assert.equal(view.coveredThrough, 3)
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.protagonist.turn, 2)
  assert.equal(view.options.turn, 2)
  assert.equal(view.protagonistSkills.turn, 2)
  assert.equal(view.inventory.turn, 2)
  assert.equal(view.quests.turn, 2)
  assert.equal(view.importantCharacters.turn, 2)

  // 第三轮手工维护七张非纪要表：保存到第 3 轮信封
  await callHost(host, 'update-global', { gameId: GAME, patch: { current_location: '城东·诊所' } })
  await callHost(host, 'update-protagonist', { gameId: GAME, patch: { occupation: '档案馆顾问' } })
  await callHost(host, 'update-options', { gameId: GAME, patch: { option_1: '主角前往城东诊所' } })
  await callHost(host, 'update-skills', { gameId: GAME, rows: [skills()[1]] })
  await callHost(host, 'update-inventory', { gameId: GAME, rows: [inventory()[1]] })
  await callHost(host, 'update-quests', { gameId: GAME, rows: [{ ...quests()[0], current_progress: '已取得值班记录' }] })
  await callHost(host, 'update-characters', { gameId: GAME, rows: [{ ...characters()[0], is_absent: '是' }] })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.coveredThrough, 3)
  assert.equal(view.globalState.turn, 3)
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.options.option_1, '主角前往城东诊所')
  assert.deepEqual(view.protagonistSkills.rows, [skills()[1]])
  assert.deepEqual(view.inventory.rows.map(item => item.item_name), ['铜钥匙'])
  assert.equal(view.quests.rows[0].current_progress, '已取得值班记录')
  assert.equal(view.importantCharacters.rows[0].is_absent, '是')
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002'])

  // 第四轮自动整理：模型仍只交纪要，提示词带入第 3 轮手工维护后的值，快照继续沿用第 3 轮
  host.addTurn('第四轮正文。', 'v1', '继续')
  await host.triggerSettled({ turn: 4, textVersion: 'v1' })
  assert.equal(runs, 3)
  const prompt4 = host.calls.runTask[2].prompt
  for (const text of ['当前地点：城东·诊所', '职业/身份：档案馆顾问', '主角前往城东诊所', '过目不忘', '铜钥匙 ×1', '已取得值班记录', '林默']) {
    assert.ok(prompt4.includes(text), `第四轮整理提示词应包含 ${text}`)
  }
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001', 'AM0002', 'AM0003'])
  assert.equal(view.coveredThrough, 4)
  assert.equal(view.globalState.turn, 3)
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.occupation, '档案馆顾问')
  assert.equal(view.options.option_1, '主角前往城东诊所')
  assert.deepEqual(view.protagonistSkills.rows, [skills()[1]])
  assert.deepEqual(view.inventory.rows.map(item => item.item_name), ['铜钥匙'])
  assert.equal(view.quests.rows[0].current_progress, '已取得值班记录')
  assert.equal(view.importantCharacters.rows[0].is_absent, '是')

  // 回退到第 2 轮：自动整理、手工维护与第 3/4 轮记录全部不可见，回到第 2 轮八表状态
  host.state.turn = 2
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.coveredThrough, 2)
  assert.equal(view.globalState.turn, 2)
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.occupation, '调查员')
  assert.equal(view.options.option_1, options().option_1)
  assert.equal(view.protagonistSkills.rows.length, 2)
  assert.equal(view.inventory.rows.length, 2)
  assert.equal(view.quests.rows.length, 2)
  assert.equal(view.importantCharacters.rows.length, 2)
  assert.equal(view.importantCharacters.rows[0].is_absent, '否')
})

test('从导出 JSON 恢复表格快照：只覆盖非空表、保留纪要与其它表、非法拒绝且不写入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(2, { summary: '导入前纪要' })]))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const exported = {
    schema: 'shujuku-data-export', version: 1, gameId: 'another-game',
    globalState: globalState({ current_location: '城东·诊所' }),
    protagonist: protagonist(),
    options: options(),
    protagonistSkills: { rows: skills() },
    inventory: { rows: inventory() },
    quests: { rows: quests() },
    importantCharacters: { rows: characters() },
  }
  assert.deepEqual(await callHost(host, 'restore-tables', { gameId: GAME, exported }), { ok: true, restored: 7 })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])
  assert.equal(view.rows[0].summary, '导入前纪要')
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_1, options().option_1)
  assert.equal(view.protagonistSkills.rows.length, 2)
  assert.equal(view.inventory.rows.length, 2)
  assert.equal(view.quests.rows.length, 2)
  assert.equal(view.importantCharacters.rows.length, 2)
  const record = host.records.find(item => item.turn === 2)
  assert.equal(record.data.tables.chronicle.rows[0].summary, '导入前纪要')
  assert.equal(record.data.tables.globalState.current_location, '城东·诊所')
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'import' && entry.level === 'info' && entry.message === '表格数据已恢复'))

  // 只有非空表会被恢复，其余表保持原值；纪要与进度不变
  const partial = {
    schema: 'shujuku-data-export', version: 1,
    globalState: null, protagonist: null, options: null, protagonistSkills: null, inventory: null, quests: null,
    importantCharacters: { rows: [characters()[0]] },
  }
  assert.deepEqual(await callHost(host, 'restore-tables', { gameId: GAME, exported: partial }), { ok: true, restored: 1 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_1, options().option_1)
  assert.equal(view.protagonistSkills.rows.length, 2)
  assert.equal(view.inventory.rows.length, 2)
  assert.equal(view.quests.rows.length, 2)
  assert.equal(view.importantCharacters.rows.length, 1)
  assert.deepEqual(view.rows.map(item => item.code_index), ['AM0001'])

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { ...exported, version: 3 } }), /导入数据格式不受支持/)
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { ...exported, importantCharacters: { rows: [{ name: '林默', is_absent: '可能' }] } } }), /只能是“是”或“否”/)
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { schema: 'shujuku-data-export', version: 1 } }), /没有可恢复的表格快照/)
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: null }), /导入数据无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.rows.length, 1)
  const logsAfter = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logsAfter.some(entry => entry.stage === 'import' && entry.level === 'error' && entry.message === '恢复表格数据失败'))
  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.globalState.current_location, '城东·诊所')
  assert.equal(view.importantCharacters.rows.length, 1)
})

test('代码计时：首次提交基线与经过时间，之后只交经过时间由代码算当前时间，年龄锚点自动更新', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：降生。', 'v1', '继续')
  const outcomes = []
  const firstProtagonist = {
    ...protagonist({ char_name: '沈砚', gender_age: '男·0岁' }),
    gender: '男',
    age_anchor: { kind: 'birth', time: '0407-10-20 15:45' },
  }
  const firstCharacters = [{
    ...characters()[0],
    name: '希露菲叶特',
    gender_age: '女·约两个月',
    gender: '女',
    age_anchor: { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true },
  }]
  host.setRunTask(async input => {
    const tool = input.tools[0]
    if (host.state.turn === 2) {
      const result = await tool.execute(completeSubmission(
        [fields(2, { summary: '主角降生' })],
        {
          global_state: { current_location: '布耶纳村·农家', baseline_time: '0407-10-20 15:40', elapsed_time: '20分' },
          protagonist: firstProtagonist,
          important_characters: firstCharacters,
        },
      ))
      outcomes.push(result)
      return { text: 'ok' }
    }
    const noGlobal = await tool.execute({ rows: [fields(3, { summary: '缺全局状态' })] })
    const legacyGlobal = await tool.execute({
      rows: [fields(3, { summary: '旧格式' })],
      global_state: globalState(),
    })
    const changedBaseline = await tool.execute({
      rows: [fields(3, { summary: '改基线' })],
      global_state: { current_location: '布耶纳村·格雷拉特家宅邸', baseline_time: '0407-10-20 15:41', elapsed_time: '1天' },
    })
    outcomes.push(noGlobal, legacyGlobal, changedBaseline)
    const ok = await tool.execute({
      rows: [fields(3, { summary: '满月零三天后拜访' })],
      global_state: { current_location: '布耶纳村·格雷拉特家宅邸', elapsed_time: '33天18小时' },
    })
    outcomes.push(ok)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.globalState, {
    turn: 2, textVersion: 'v1', time_mode: 'managed', baseline_time: '0407-10-20 15:40',
    current_location: '布耶纳村·农家', cur_time: '0407-10-20 16:00', prev_scene_time: null, elapsed_time: '20分',
  })
  assert.equal(view.protagonist.gender_age, '男·0天')
  assert.deepEqual(view.protagonist.age_anchor, { kind: 'birth', time: '0407-10-20 15:45' })
  assert.equal(view.importantCharacters.rows[0].gender_age, '女·约2个月')
  assert.equal(view.timeHistory.length, 1)
  assert.ok(host.calls.runTask[0].prompt.includes('首次建立时间状态'))
  assert.ok(host.calls.runTask[0].prompt.includes('baseline_time'))
  assert.ok(host.calls.runTask[0].prompt.includes('只允许按“天→小时→分”顺序'))

  host.addTurn('第三轮正文：拜访。', 'v1', '继续')
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.equal(outcomes[0].ok, true)
  assert.equal(outcomes[1].ok, false)
  assert.match(outcomes[1].error, /代码计时已启用，global_state 必须提交/)
  assert.equal(outcomes[2].ok, false)
  assert.match(outcomes[2].error, /代码计时只需提交 current_location 与 elapsed_time/)
  assert.equal(outcomes[3].ok, false)
  assert.match(outcomes[3].error, /基线时间已固定，不能修改/)
  assert.equal(outcomes[4].ok, true)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.baseline_time, '0407-10-20 15:40')
  assert.equal(view.globalState.prev_scene_time, '0407-10-20 16:00')
  assert.equal(view.globalState.cur_time, '0407-11-23 10:00')
  assert.equal(view.globalState.elapsed_time, '33天18小时')
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.elapsed_time, entry.cur_time]), [
    [2, '20分', '0407-10-20 16:00'],
    [3, '33天18小时', '0407-11-23 10:00'],
  ])
  assert.equal(view.protagonist.gender_age, '男·1个月2天')
  assert.equal(view.importantCharacters.rows[0].gender_age, '女·约3个月')
  assert.ok(host.calls.runTask[1].prompt.includes('已启用代码计时'))
  assert.ok(host.calls.runTask[1].prompt.includes('基线时间固定为 0407-10-20 15:40'))

  // 手工改地点与最新经过时间：只允许这两个字段，当前时间随之重算
  assert.deepEqual(await callHost(host, 'update-global', {
    gameId: GAME,
    patch: { current_location: '格雷拉特家宅邸·庭院', elapsed_time: '34天' },
  }), { ok: true })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '格雷拉特家宅邸·庭院')
  assert.equal(view.globalState.cur_time, '0407-11-23 16:00')
  assert.equal(view.globalState.prev_scene_time, '0407-10-20 16:00')
  await assert.rejects(callHost(host, 'update-global', { gameId: GAME, patch: { cur_time: '0407-11-24 00:00' } }), /不能直接修改/)
  await assert.rejects(callHost(host, 'update-global', { gameId: GAME, patch: { baseline_time: '0407-10-20 15:41' } }), /不能直接修改/)

  // 手工改角色/主角其它字段时沿用已有锚点并按当前时间重算年龄
  const rawCharacter = { ...view.importantCharacters.rows[0], appearance: '新外貌', gender: undefined, age_anchor: undefined }
  delete rawCharacter.gender
  delete rawCharacter.age_anchor
  assert.deepEqual(await callHost(host, 'update-characters', { gameId: GAME, rows: [rawCharacter] }), { ok: true })
  assert.deepEqual(await callHost(host, 'update-protagonist', { gameId: GAME, patch: { occupation: '农家幼童' } }), { ok: true })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.importantCharacters.rows[0].appearance, '新外貌')
  assert.deepEqual(view.importantCharacters.rows[0].age_anchor, { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true })
  assert.equal(view.importantCharacters.rows[0].gender_age, '女·约3个月')
  assert.equal(view.protagonist.occupation, '农家幼童')
  assert.deepEqual(view.protagonist.age_anchor, { kind: 'birth', time: '0407-10-20 15:45' })
  assert.equal(view.protagonist.gender_age, '男·1个月3天')
  // 手动改年龄文本并显式清除锚点后，年龄不再由代码覆盖
  assert.deepEqual(await callHost(host, 'update-protagonist', {
    gameId: GAME,
    patch: { gender_age: '男·0岁（手动年龄）', age_anchor: null },
  }), { ok: true })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonist.gender_age, '男·0岁（手动年龄）')
  assert.equal(view.protagonist.age_anchor, undefined)

  // 旧版时间状态在下一轮整理时自动迁移为代码计时，基线取旧状态当前时间
  const legacyHost = createFakeHost()
  legacyHost.addTurn('第二轮正文。', 'v1', '继续')
  legacyHost.setRunTask(async input => {
    const turn = legacyHost.state.turn
    const result = await input.tools[0].execute(turn === 2
      ? completeSubmission([fields(turn, { summary: '计时记录' })])
      : {
          rows: [fields(turn, { summary: '计时记录' })],
          global_state: { current_location: '城东·诊所', elapsed_time: '33天18小时' },
        })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(legacyHost, 'summarize', { gameId: GAME })
  legacyHost.addTurn('第三轮正文。', 'v1', '继续')
  await callHost(legacyHost, 'summarize', { gameId: GAME })
  const migrated = (await callHost(legacyHost, 'read', { gameId: GAME })).globalState
  assert.equal(migrated.time_mode, 'managed')
  assert.equal(migrated.baseline_time, '0407-10-20 09:00')
  assert.equal(migrated.prev_scene_time, '0407-10-20 09:00')
  assert.equal(migrated.cur_time, '0407-11-23 03:00')
})

test('修改历史经过时间：仅改目标轮及其后代码计时快照，保留纪要与其它表；非法拒绝；重置保留时间记录', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮。', 'v1', '继续')
  const elapsedByTurn = new Map([[2, '20分'], [3, '1天'], [4, '2天']])
  const locationByTurn = new Map([[2, '农家'], [3, '乡道'], [4, '家宅邸']])
  host.setRunTask(async input => {
    const turn = host.state.turn
    const global_state = turn === 2
      ? { current_location: locationByTurn.get(turn), baseline_time: '0407-10-20 15:40', elapsed_time: elapsedByTurn.get(turn) }
      : { current_location: locationByTurn.get(turn), elapsed_time: elapsedByTurn.get(turn) }
    const submission = {
      rows: [fields(turn, { summary: `第${turn}轮` })],
      protagonist: protagonist(),
      global_state,
    }
    const result = await input.tools[0].execute(turn === 2
      ? completeSubmission(submission.rows, { protagonist: submission.protagonist, global_state })
      : submission)
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  for (const turn of [3, 4]) {
    host.addTurn(`第${turn}轮。`, 'v1', '继续')
    await callHost(host, 'summarize', { gameId: GAME })
  }
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.cur_time, '0407-10-23 16:00')
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.cur_time, entry.prev_scene_time]), [
    [2, '0407-10-20 16:00', null],
    [3, '0407-10-21 16:00', '0407-10-20 16:00'],
    [4, '0407-10-23 16:00', '0407-10-21 16:00'],
  ])

  assert.deepEqual(await callHost(host, 'update-elapsed', { gameId: GAME, entryTurn: 3, elapsed_time: '3天' }), {
    ok: true, entryTurn: 3, elapsed_time: '3天', changed: 2, affectedTurns: [3, 4], cur_time: '0407-10-25 16:00',
  })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.elapsed_time, entry.cur_time, entry.prev_scene_time]), [
    [2, '20分', '0407-10-20 16:00', null],
    [3, '3天', '0407-10-23 16:00', '0407-10-20 16:00'],
    [4, '2天', '0407-10-25 16:00', '0407-10-23 16:00'],
  ])
  assert.deepEqual(view.rows.map(item => item.summary), ['第2轮', '第3轮', '第4轮'])
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.globalState.baseline_time, '0407-10-20 15:40')
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'time' && entry.level === 'info' && entry.message === '经过时间已修改'))

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'update-elapsed', { gameId: GAME, entryTurn: 3, elapsed_time: '约3天' }), /经过的时间格式/)
  await assert.rejects(callHost(host, 'update-elapsed', { gameId: GAME, entryTurn: 9, elapsed_time: '1天' }), /没有可修改的代码计时记录/)
  await assert.rejects(callHost(host, 'update-elapsed', { gameId: GAME, entryTurn: 0, elapsed_time: '1天' }), /轮次无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  const errorLogs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(errorLogs.some(entry => entry.stage === 'time' && entry.level === 'error' && entry.message === '修改经过时间失败'))

  await callHost(host, 'reset', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.globalState.cur_time, '0407-10-25 16:00')
  assert.equal(view.timeHistory.length, 3)
  assert.equal(view.protagonist.char_name, '沈砚')
})

test('校准代码计时：当前时间只改最新轮，基线校准整体平移全部计时记录；非法拒绝；保留纪要与年龄锚点', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮。', 'v1', '继续')
  host.setRunTask(async input => {
    const turn = host.state.turn
    const protagonistInfo = {
      ...protagonist({ char_name: '沈砚', gender_age: '男·0天' }),
      gender: '男',
      age_anchor: { kind: 'birth', time: '0407-10-20 15:45' },
    }
    const importantCharacters = [{
      ...characters()[0],
      name: '希露菲叶特',
      gender_age: '女·约两个月',
      gender: '女',
      age_anchor: { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true },
    }]
    const global_state = turn === 2
      ? { current_location: '农家', baseline_time: '0407-10-20 15:40', elapsed_time: '20分' }
      : { current_location: '乡道', elapsed_time: '1天' }
    const submission = {
      rows: [fields(turn, { summary: `校准第${turn}轮` })],
      protagonist: protagonistInfo,
      important_characters: importantCharacters,
      global_state,
    }
    const result = await input.tools[0].execute(turn === 2
      ? completeSubmission(submission.rows, {
          protagonist: protagonistInfo,
          important_characters: importantCharacters,
          global_state,
        })
      : submission)
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮。', 'v1', '继续')
  await callHost(host, 'summarize', { gameId: GAME })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.cur_time, '0407-10-21 16:00')
  assert.equal(view.protagonist.gender_age, '男·1天')

  assert.deepEqual(await callHost(host, 'calibrate-time', { gameId: GAME, mode: 'current', time: '0407-10-21 18:00' }), {
    ok: true, mode: 'current', baseline_time: '0407-10-20 15:40', cur_time: '0407-10-21 18:00', changed: 1, affectedTurns: [3],
  })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.cur_time, entry.prev_scene_time, entry.baseline_time]), [
    [2, '0407-10-20 16:00', null, '0407-10-20 15:40'],
    [3, '0407-10-21 18:00', '0407-10-20 18:00', '0407-10-20 15:40'],
  ])
  assert.equal(view.protagonist.gender_age, '男·1天')
  assert.equal(view.importantCharacters.rows[0].gender_age, '女·约2个月')
  assert.deepEqual(view.rows.map(item => item.summary), ['校准第2轮', '校准第3轮'])
  const sameSaves = host.calls.saveTurnData.length
  assert.deepEqual(await callHost(host, 'calibrate-time', { gameId: GAME, mode: 'current', time: '0407-10-21 18:00' }), {
    ok: true, mode: 'current', baseline_time: '0407-10-20 15:40', cur_time: '0407-10-21 18:00', changed: 0, affectedTurns: [],
  })
  assert.equal(host.calls.saveTurnData.length, sameSaves)
  await assert.rejects(callHost(host, 'calibrate-time', { gameId: GAME, mode: 'current', time: '0407-10-21 15:00' }), /早于基线/)
  assert.equal(host.calls.saveTurnData.length, sameSaves)

  assert.deepEqual(await callHost(host, 'calibrate-time', { gameId: GAME, mode: 'baseline', time: '0407-10-20 16:40' }), {
    ok: true, mode: 'baseline', baseline_time: '0407-10-20 16:40', cur_time: '0407-10-21 19:00', changed: 2, affectedTurns: [2, 3],
  })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.cur_time, entry.prev_scene_time, entry.baseline_time]), [
    [2, '0407-10-20 17:00', null, '0407-10-20 16:40'],
    [3, '0407-10-21 19:00', '0407-10-20 19:00', '0407-10-20 16:40'],
  ])
  assert.equal(view.protagonist.gender_age, '男·1天')
  assert.deepEqual(view.protagonist.age_anchor, { kind: 'birth', time: '0407-10-20 15:45' })
  assert.deepEqual(view.importantCharacters.rows[0].age_anchor, { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true })
  assert.deepEqual(view.rows.map(item => item.summary), ['校准第2轮', '校准第3轮'])
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'time' && entry.level === 'info' && entry.message === '当前时间已校准'))
  assert.ok(logs.some(entry => entry.stage === 'time' && entry.level === 'info' && entry.message === '计时基线已校准'))

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'calibrate-time', { gameId: GAME, mode: 'other', time: '0407-10-21 19:00' }), /校准方式只能是/)
  await assert.rejects(callHost(host, 'calibrate-time', { gameId: GAME, mode: 'current', time: '2026/10/21 19:00' }), /校准时间格式/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  const errorLogs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(errorLogs.some(entry => entry.stage === 'time' && entry.level === 'error' && entry.message === '校准时间失败'))

  const emptyHost = createFakeHost()
  await assert.rejects(callHost(emptyHost, 'calibrate-time', { gameId: GAME, mode: 'current', time: '0407-10-21 19:00' }), /还没有启用代码计时的记录/)
})

test('重置本局数据库：清空八表与时间/基线记录，保留聊天并可重新整理建立新基线', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const turn = host.state.turn
    const protagonistInfo = {
      ...protagonist({ char_name: '旧主角', gender_age: '男·0天' }),
      gender: '男',
      age_anchor: { kind: 'birth', time: '0407-10-20 15:45' },
    }
    const importantCharacters = [{
      ...characters()[0],
      name: '旧角色',
      gender_age: '女·约2个月',
      gender: '女',
      age_anchor: { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true },
    }]
    const global_state = turn === 2
      ? { current_location: '旧地点', baseline_time: '0407-10-20 15:40', elapsed_time: '20分' }
      : { current_location: '旧地点二', elapsed_time: '1天' }
    const submission = {
      rows: [fields(turn, { summary: `旧纪要${turn}` })],
      global_state,
      protagonist: protagonistInfo,
      important_characters: importantCharacters,
    }
    const result = await input.tools[0].execute(turn === 2
      ? completeSubmission(submission.rows, {
          global_state,
          protagonist: protagonistInfo,
          important_characters: importantCharacters,
        })
      : submission)
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(await callHost(host, 'update-options', { gameId: GAME, patch: { option_1: '选项一', option_2: '选项二', option_3: '选项三', option_4: '选项四' } }), { ok: true })
  assert.deepEqual(await callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '旧技能', skill_type: '主动', skill_level: '', effect_desc: '' }] }), { ok: true })
  assert.deepEqual(await callHost(host, 'update-inventory', { gameId: GAME, rows: [{ item_name: '旧物品', quantity: 1, description: '', category: '' }] }), { ok: true })
  assert.deepEqual(await callHost(host, 'update-quests', { gameId: GAME, rows: [{ quest_name: '旧任务', quest_type: '主线任务', issuer: '', detail_desc: '', current_progress: '', time_limit: '', reward: '', penalty: '' }] }), { ok: true })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 2)
  assert.equal(view.timeHistory.length, 2)
  assert.equal(view.globalState.baseline_time, '0407-10-20 15:40')
  assert.equal(view.protagonist.char_name, '旧主角')
  assert.equal(view.options.option_1, '选项一')
  assert.equal(view.protagonistSkills.rows[0].skill_name, '旧技能')
  assert.equal(view.inventory.rows[0].item_name, '旧物品')
  assert.equal(view.quests.rows[0].quest_name, '旧任务')
  assert.equal(view.importantCharacters.rows[0].name, '旧角色')

  host.state.busy = true
  await assert.rejects(callHost(host, 'reset-database', { gameId: GAME }), /正在生成或结算/)
  host.state.busy = false
  assert.deepEqual(await callHost(host, 'reset-database', { gameId: GAME }), { ok: true, cleared: 2, clearedRows: 2 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual({
    rows: view.rows,
    coveredThrough: view.coveredThrough,
    globalState: view.globalState,
    protagonist: view.protagonist,
    options: view.options,
    protagonistSkills: view.protagonistSkills,
    inventory: view.inventory,
    quests: view.quests,
    importantCharacters: view.importantCharacters,
    timeHistory: view.timeHistory,
  }, {
    rows: [], coveredThrough: 0, globalState: null, protagonist: null, options: null,
    protagonistSkills: null, inventory: null, quests: null, importantCharacters: null, timeHistory: [],
  })
  assert.equal(host.state.turn, 3)
  const resetLogs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(resetLogs.some(entry => entry.stage === 'reset' && entry.level === 'info' && entry.message === '开始重置本局数据库'))
  assert.ok(resetLogs.some(entry => entry.stage === 'reset' && entry.level === 'info' && entry.message === '已重置本局数据库'))
  assert.deepEqual(await callHost(host, 'reset-database', { gameId: GAME }), { ok: true, cleared: 0, clearedRows: 0 })

  // 重置后从第 1 轮重新整理，要求首次基线并建立全新的时间与表格数据
  host.setRunTask(async input => {
    const missing = await input.tools[0].execute({ rows: [fields(3, { summary: '重置后只交纪要' })] })
    assert.equal(missing.ok, false)
    assert.match(missing.error, /缺少：global_state、protagonist、options、protagonist_skills、inventory、quests、important_characters/)
    const result = await input.tools[0].execute(completeSubmission(
      [fields(3, { summary: '全新开始' })],
      {
        global_state: { current_location: '新地点', baseline_time: '0408-01-01 00:00', elapsed_time: '10分' },
        protagonist: protagonist({ char_name: '新主角', gender_age: '女·0岁' }),
      },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  const freshPrompt = host.calls.runTask.at(-1).prompt
  assert.ok(freshPrompt.includes('【第 1 轮】') && freshPrompt.includes('【第 2 轮】') && freshPrompt.includes('【第 3 轮】'))
  assert.ok(freshPrompt.includes('首次建立时间状态'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(item => [item.code_index, item.summary]), [['AM0001', '全新开始']])
  assert.equal(view.coveredThrough, 3)
  assert.equal(view.globalState.time_mode, 'managed')
  assert.equal(view.globalState.baseline_time, '0408-01-01 00:00')
  assert.equal(view.globalState.cur_time, '0408-01-01 00:10')
  assert.equal(view.globalState.elapsed_time, '10分')
  assert.deepEqual(view.timeHistory.map(entry => [entry.turn, entry.cur_time]), [[3, '0408-01-01 00:10']])
  assert.equal(view.protagonist.char_name, '新主角')
  assert.equal(view.options.turn, 3)
  assert.equal(view.options.option_1, options().option_1)
  assert.equal(view.protagonistSkills.turn, 3)
  assert.deepEqual(view.protagonistSkills.rows, [])
  assert.equal(view.inventory.turn, 3)
  assert.deepEqual(view.inventory.rows, [])
  assert.equal(view.quests.turn, 3)
  assert.deepEqual(view.quests.rows, [])
  assert.equal(view.importantCharacters.turn, 3)
  assert.deepEqual(view.importantCharacters.rows, [])

  // 没有任何纪要、只有手工表格/时间数据的对局也能整体重置
  const manualHost = createFakeHost()
  assert.deepEqual(await callHost(manualHost, 'update-protagonist', { gameId: GAME, patch: { char_name: '手工主角' } }), { ok: true })
  assert.equal((await callHost(manualHost, 'read', { gameId: GAME })).protagonist.char_name, '手工主角')
  assert.deepEqual(await callHost(manualHost, 'reset-database', { gameId: GAME }), { ok: true, cleared: 1, clearedRows: 0 })
  assert.equal((await callHost(manualHost, 'read', { gameId: GAME })).protagonist, null)
})

test('首次整理八表必须显式提交：缺任一表均校验失败，空数组可通过，有旧快照后才允许省略', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  const outcomes = []
  host.setRunTask(async input => {
    const tool = input.tools[0]
    const base = completeSubmission([fields(2, { summary: '首次完整八表' })], {
      protagonist_skills: [], inventory: [], quests: [], important_characters: [],
    })
    for (const key of ['global_state', 'protagonist', 'options', 'protagonist_skills', 'inventory', 'quests', 'important_characters']) {
      const args = { ...base }
      delete args[key]
      outcomes.push([key, await tool.execute(args)])
    }
    outcomes.push(['accepted', await tool.execute(base)])
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 2 })
  for (const [key, result] of outcomes.slice(0, -1)) {
    assert.equal(result.ok, false, `缺少 ${key} 应被拒绝`)
    assert.ok(result.error.includes(key), `错误应指出缺少 ${key}`)
  }
  assert.equal(outcomes.at(-1)[1].ok, true)
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '旧城区·茶馆')
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.options.option_1, options().option_1)
  assert.deepEqual(view.protagonistSkills.rows, [])
  assert.deepEqual(view.inventory.rows, [])
  assert.deepEqual(view.quests.rows, [])
  assert.deepEqual(view.importantCharacters.rows, [])

  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(submitPlainRows([fields(3, { summary: '已有旧快照后可省略其它表' })]))
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  const next = await callHost(host, 'read', { gameId: GAME })
  assert.equal(next.globalState.turn, 2)
  assert.equal(next.protagonist.turn, 2)
  assert.equal(next.options.turn, 2)
  assert.deepEqual(next.rows.map(row => row.summary), ['首次完整八表', '已有旧快照后可省略其它表'])
})

test('数据注入设置：默认全开，按人物卡保存并在同卡切换后保留，不同人物卡互不影响', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：在茶馆见到林默与周伯。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '注入设置测试' })],
      { protagonist_skills: skills(), inventory: inventory(), quests: quests(), important_characters: characters() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })

  const initial = await callHost(host, 'injection-settings', { gameId: GAME })
  assert.equal(initial.available, true)
  assert.deepEqual(initial.tables.map(table => [table.key, table.label, table.locked, table.inject]), [
    ['chronicle', '纪要表与大总结', true, true],
    ['globalState', '全局数据表', false, true],
    ['protagonist', '主角信息表', false, true],
    ['options', '选项表', false, true],
    ['protagonistSkills', '主角技能表', false, true],
    ['inventory', '背包物品表', false, true],
    ['quests', '任务与事件表', false, true],
    ['importantCharacters', '重要角色表', false, true],
  ])

  const before = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '林默 AM0001' })
  for (const part of ['# 全局数据表', '# 主角信息表', '# 选项表', '# 主角技能表', '# 背包物品表', '# 任务与事件表', '<已登场角色>', '林默', '<记忆回溯>']) {
    assert.ok(before.includes(part), `默认应注入 ${part}`)
  }

  for (const table of ['protagonist', 'inventory', 'importantCharacters', 'protagonistSkills', 'quests', 'options']) {
    assert.deepEqual(await callHost(host, 'set-injection', { gameId: GAME, table, enabled: false }), { ok: true, table, inject: false })
  }
  const stored = host.pluginDataState.value
  assert.deepEqual(stored.injection.cards, [{
    cardId: 'card-1',
    disabled: ['protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters'],
  }])
  const after = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '林默 AM0001' })
  for (const part of ['# 主角信息表', '# 选项表', '# 主角技能表', '# 背包物品表', '# 任务与事件表', '<已登场角色>', '# 重要角色表', '沈砚', '林默', '茶馆掌柜']) {
    assert.ok(!after.includes(part), `关闭后不应注入 ${part}`)
  }
  for (const part of ['# 全局数据表', '旧城区·茶馆', '<记忆回溯>', '注入设置测试']) {
    assert.ok(after.includes(part), `仍应注入 ${part}`)
  }
  assert.equal((await callHost(host, 'read', { gameId: GAME })).protagonist.char_name, '沈砚')
  assert.equal((await callHost(host, 'read', { gameId: GAME })).importantCharacters.rows.length, 2)

  // 同一人物卡的新对局 / 切换人物卡：同卡沿用，异卡互不影响
  host.setCardId('card-2')
  const otherCard = await callHost(host, 'injection-settings', { gameId: GAME })
  assert.ok(otherCard.tables.every(table => table.inject === true))
  const otherText = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '林默' })
  assert.ok(otherText.includes('# 主角信息表') && otherText.includes('# 重要角色表'))
  host.setCardId('card-1')
  const sameCard = await callHost(host, 'injection-settings', { gameId: GAME })
  assert.equal(sameCard.tables.find(table => table.key === 'protagonist').inject, false)
  assert.equal(sameCard.tables.find(table => table.key === 'globalState').inject, true)

  assert.deepEqual(await callHost(host, 'set-injection', { gameId: GAME, table: 'protagonist', enabled: true }), { ok: true, table: 'protagonist', inject: true })
  const restored = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续' })
  assert.ok(restored.includes('# 主角信息表') && restored.includes('沈砚'))

  // 无 updatePluginData 时退回串行读取 + 保存，仍能按卡保存
  const update = host.tavern.updatePluginData
  delete host.tavern.updatePluginData
  assert.deepEqual(await callHost(host, 'set-injection', { gameId: GAME, table: 'quests', enabled: true }), { ok: true, table: 'quests', inject: true })
  host.tavern.updatePluginData = update
  assert.equal((await callHost(host, 'injection-settings', { gameId: GAME })).tables.find(table => table.key === 'quests').inject, true)
})

test('数据注入设置边界：纪要表不可关、非法参数拒绝；未绑定人物卡或不支持插件数据时保持全部注入', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '边界测试' })]))
  await callHost(host, 'summarize', { gameId: GAME })

  assert.deepEqual(await callHost(host, 'set-injection', { gameId: GAME, table: 'chronicle', enabled: true }), { ok: true, table: 'chronicle', inject: true })
  await assert.rejects(callHost(host, 'set-injection', { gameId: GAME, table: 'chronicle', enabled: false }), /纪要表固定注入，不能关闭/)
  await assert.rejects(callHost(host, 'set-injection', { gameId: GAME, table: 'unknown', enabled: false }), /数据表无效/)
  await assert.rejects(callHost(host, 'set-injection', { gameId: GAME, table: 'protagonist', enabled: 'no' }), /布尔值/)
  assert.equal(host.pluginDataState.value, undefined)

  await callHost(host, 'set-injection', { gameId: GAME, table: 'protagonist', enabled: false })
  host.setCardId(null)
  const noCard = await callHost(host, 'injection-settings', { gameId: GAME })
  assert.equal(noCard.available, false)
  assert.match(noCard.reason, /未绑定人物卡/)
  assert.ok(noCard.tables.every(table => table.inject === true && table.locked === (table.key === 'chronicle')))
  await assert.rejects(callHost(host, 'set-injection', { gameId: GAME, table: 'options', enabled: false }), /未绑定人物卡/)
  const fallbackText = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续' })
  assert.ok(fallbackText.includes('# 主角信息表') && fallbackText.includes('沈砚'))

  const unsupported = createFakeHost({ pluginData: false })
  unsupported.addTurn('第二轮正文。', 'v1', '继续')
  unsupported.setRunTask(submitRows([fields(2, { summary: '无插件数据接口' })]))
  // 新门控需要读取插件数据里的总开关；没有插件数据接口时直接不运行
  await assert.rejects(callHost(unsupported, 'summarize', { gameId: GAME }), /无法读取插件的开关设置/)
  await assert.rejects(callHost(unsupported, 'injection-settings', { gameId: GAME }), /无法读取插件的开关设置/)
  assert.equal(await unsupported.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续' }), '')
  await assert.rejects(callHost(unsupported, 'set-injection', { gameId: GAME, table: 'options', enabled: false }), /无法读取插件的开关设置/)

  // 读取插件数据异常时注入退回全部开启，不影响正文
  host.setCardId('card-1')
  host.tavern.readPluginData = async () => { throw new Error('read failed') }
  const degraded = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续' })
  assert.ok(degraded.includes('# 主角信息表') && degraded.includes('沈砚'))
  const logs = (await callHost(host, 'logs', { limit: 100 })).entries
  assert.ok(logs.some(entry => entry.stage === 'inject' && entry.level === 'warn' && entry.message.includes('按全部注入处理')))
})

test('数据注入设置只影响正文附带：关闭的表仍参与整理上下文、面板读取、编辑与重置', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆会面。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission(
      [fields(2, { summary: '第一轮整理' })],
      { protagonist_skills: skills(), inventory: inventory(), quests: quests(), important_characters: characters() },
    ))
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-injection', { gameId: GAME, table: 'protagonist', enabled: false })
  await callHost(host, 'set-injection', { gameId: GAME, table: 'protagonistSkills', enabled: false })
  await callHost(host, 'set-injection', { gameId: GAME, table: 'importantCharacters', enabled: false })

  host.addTurn('第三轮正文：周伯递来账册。', 'v1', '翻看账册')
  let secondPrompt = ''
  host.setRunTask(async input => {
    secondPrompt = input.prompt
    const result = await input.tools[0].execute({ rows: [fields(3, { summary: '第二轮整理' })] })
    assert.equal(result.ok, true)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(secondPrompt.includes('沈砚'))
  assert.ok(secondPrompt.includes('林默'))
  assert.ok(secondPrompt.includes('野外急救'))

  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonist.char_name, '沈砚')
  assert.equal(view.protagonistSkills.rows.length, 2)
  assert.equal(view.importantCharacters.rows.length, 2)
  assert.deepEqual(view.rows.map(row => row.summary), ['第一轮整理', '第二轮整理'])

  await assert.rejects(callHost(host, 'update-protagonist', { gameId: GAME, patch: { char_name: '' } }), /不能为空/)
  await callHost(host, 'update-options', { gameId: GAME, patch: { option_1: '新的行动选项' } })
  assert.equal((await callHost(host, 'read', { gameId: GAME })).options.option_1, '新的行动选项')
  const reset = await callHost(host, 'reset', { gameId: GAME })
  assert.deepEqual(reset, { ok: true, cleared: 2, clearedRows: 2 })
  const afterReset = await callHost(host, 'read', { gameId: GAME })
  assert.equal(afterReset.protagonist.char_name, '沈砚')
  assert.equal(afterReset.importantCharacters.rows.length, 2)
})

test('运行门控：只支持提供 compactionPolicy 能力的新宿主，按总开关与单局开关按局放行', async () => {
  const noPolicy = createFakeHost({ compactionPolicy: false })
  assert.equal(noPolicy.compactionPolicyDef, null)
  let status = await callHost(noPolicy, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /上下文压缩策略接口/)
  await assert.rejects(callHost(noPolicy, 'read', { gameId: GAME }), /上下文压缩策略接口/)
  assert.equal(await noPolicy.turnSectionDef.text({ gameId: GAME, turn: 2 }), '')
  assert.equal(await noPolicy.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)

  const noWindow = createFakeHost({ historyWindow: false })
  status = await callHost(noWindow, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /正文历史窗口接口/)
  assert.equal(noWindow.historyWindowDef, null)
  await assert.rejects(callHost(noWindow, 'read', { gameId: GAME }), /正文历史窗口接口/)

  const host = createFakeHost({ defaultCompactionEnabled: false })
  assert.ok(host.compactionPolicyDef)
  assert.equal(host.historyWindowDef.name, 'classic-story-history')
  // 总开关默认关：所有功能不运行、不声明策略；但开关设置仍可读取与修改
  status = await callHost(host, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /总开关/)
  await assert.rejects(callHost(host, 'read', { gameId: GAME }), /总开关/)
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: GAME }), null)
  assert.equal(await host.turnSectionDef.text({ gameId: GAME, turn: 2 }), '')
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)
  assert.equal(host.calls.runTask.length, 0)
  let settings = await callHost(host, 'compaction-settings', { gameId: GAME })
  assert.equal(settings.masterEnabled, false)
  assert.equal(settings.hostSupports, true)

  // 打开总开关：既存对局默认关，不声明策略也不运行
  settings = await callHost(host, 'set-compaction-master', { enabled: true, gameId: GAME })
  assert.equal(settings.masterEnabled, true)
  assert.equal(settings.gameSetting, false)
  assert.equal(settings.gameEffective, false)
  status = await callHost(host, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /本局/)
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: GAME }), null)
  await assert.rejects(callHost(host, 'read', { gameId: GAME }), /本局/)
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)

  // 打开本局开关：只声明前台 off（不声明后台），插件恢复运行
  settings = await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })
  assert.equal(settings.gameSetting, true)
  assert.equal(settings.gameEffective, true)
  assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: GAME }), { foreground: { mode: 'off' } })
  status = await callHost(host, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, true)
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), 5)
  assert.equal((await callHost(host, 'read', { gameId: GAME })).gameId, GAME)
  assert.deepEqual(await callHost(host, 'classic-settings', { gameId: GAME }), {
    ok: true, recentChronicleRows: 15, historyRounds: 5,
  })
  assert.deepEqual(await callHost(host, 'set-classic-settings', { gameId: GAME, patch: { recentChronicleRows: 20, historyRounds: 0 } }), {
    ok: true, recentChronicleRows: 20, historyRounds: 0,
  })
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), 0)
  await assert.rejects(callHost(host, 'set-classic-settings', { gameId: GAME, patch: { recentChronicleRows: 0 } }), /必须是 1–200/)
  await assert.rejects(callHost(host, 'set-classic-settings', { gameId: GAME, patch: { historyRounds: 101 } }), /必须是 0–100/)
  assert.equal(host.pluginDataState.value.classicSettings.recentChronicleRows, 20)
  assert.equal(host.pluginDataState.value.compactionControl.masterEnabled, true)

  // 总开关关闭：硬闸，所有功能停用；单局设置保留但不生效
  settings = await callHost(host, 'set-compaction-master', { enabled: false, gameId: GAME })
  assert.equal(settings.masterEnabled, false)
  assert.equal(settings.gameSetting, true)
  assert.equal(settings.gameEffective, false)
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: GAME }), null)
  status = await callHost(host, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /总开关/)
  await assert.rejects(callHost(host, 'read', { gameId: GAME }), /总开关/)
  assert.equal(await host.turnSectionDef.text({ gameId: GAME, turn: 2 }), '')
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)
  assert.equal(host.calls.runTask.length, 0)
  // 总开关关着时仍可查看和修改单局开关（预配置），只是不生效
  settings = await callHost(host, 'compaction-settings', { gameId: GAME })
  assert.equal(settings.masterEnabled, false)
  assert.equal(settings.gameSetting, true)
  assert.equal(settings.gameEffective, false)

  // 重新打开总开关：单局设置保留，当前局恢复运行
  settings = await callHost(host, 'set-compaction-master', { enabled: true, gameId: GAME })
  assert.equal(settings.masterEnabled, true)
  assert.equal(settings.gameSetting, true)
  assert.equal(settings.gameEffective, true)
  assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: GAME }), { foreground: { mode: 'off' } })
  assert.equal((await callHost(host, 'host-status', { gameId: GAME })).allowed, true)

  // 关闭本局开关：交还宿主，本局不运行
  settings = await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: false })
  assert.equal(settings.gameSetting, false)
  assert.equal(settings.gameEffective, false)
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: GAME }), null)
  status = await callHost(host, 'host-status', { gameId: GAME })
  assert.equal(status.allowed, false)
  assert.match(status.reason, /本局/)
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)
  assert.equal(host.gameDataMap.get(GAME).compactionEnabled, false)
})

test('开关默认与持久：总开关开着期间新建默认开、既存与关闭期间新建默认关；关闭再开与手动设置均保留', async () => {
  const host = createFakeHost({ defaultCompactionEnabled: false })
  const realNow = Date.now
  let now = 5000
  Date.now = () => now
  try {
    host.addGame('g-old', 4000)
    await callHost(host, 'set-compaction-master', { enabled: true })
    host.addGame('g-new-on', 6000)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-new-on' }), { foreground: { mode: 'off' } })
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-old' }), null)
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: GAME }), null)

    now = 7000
    await callHost(host, 'set-compaction-master', { enabled: false })
    host.addGame('g-during-off', 8000)
    host.addGame('g-during-off-untouched', 8000)
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-new-on' }), null)
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-during-off' }), null)

    now = 9000
    await callHost(host, 'set-compaction-master', { enabled: true })
    host.addGame('g-new-after', 10000)
    // 开着期间新建、初始为开的对局，关闭再打开后仍为开
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-new-on' }), { foreground: { mode: 'off' } })
    // 关闭期间新建默认关，重开后仍关
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-during-off' }), null)
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-old' }), null)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-new-after' }), { foreground: { mode: 'off' } })

    // 手动修改持久保存并优先于默认
    await callHost(host, 'set-game-compaction', { gameId: 'g-new-on', enabled: false })
    await callHost(host, 'set-game-compaction', { gameId: 'g-old', enabled: true })
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-new-on' }), null)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-old' }), { foreground: { mode: 'off' } })

    // 关闭期间仍可查看和修改单局设置（预配置），只是不生效
    now = 11000
    await callHost(host, 'set-compaction-master', { enabled: false })
    let view = await callHost(host, 'compaction-settings', { gameId: 'g-during-off' })
    assert.equal(view.masterEnabled, false)
    assert.equal(view.gameSetting, false)
    assert.equal(view.explicit, null)
    await callHost(host, 'set-game-compaction', { gameId: 'g-during-off', enabled: true })
    view = await callHost(host, 'compaction-settings', { gameId: 'g-during-off' })
    assert.equal(view.masterEnabled, false)
    assert.equal(view.gameSetting, true)
    assert.equal(view.gameEffective, false)
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-during-off' }), null)

    // 重开：既有单局设置与默认结果保留，关闭期间的预配置也保留
    now = 12000
    await callHost(host, 'set-compaction-master', { enabled: true })
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-new-on' }), null)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-old' }), { foreground: { mode: 'off' } })
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-during-off' }), { foreground: { mode: 'off' } })
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-during-off-untouched' }), null)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-new-after' }), { foreground: { mode: 'off' } })
    // 持久化结果：总开关与开着时段存插件全局数据，单局手动设置存该局整局数据
    assert.equal(host.pluginDataState.value.compactionControl.masterEnabled, true)
    assert.equal(host.pluginDataState.value.compactionControl.intervals.length, 3)
    assert.equal(host.gameDataMap.get('g-old').compactionEnabled, true)
    assert.equal(host.gameDataMap.get('g-new-on').compactionEnabled, false)
  } finally {
    Date.now = realNow
  }
})

test('开关失败兜底：查不到对局创建时间时不误判为新局，不声明策略也不放行业务', async () => {
  const host = createFakeHost({ defaultCompactionEnabled: false })
  const realNow = Date.now
  const now = 5000
  Date.now = () => now
  try {
    await callHost(host, 'set-compaction-master', { enabled: true })
    host.addGame('g-unknown', 6000)
    host.setListGames(async () => { throw new Error('listGames unavailable') })
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-unknown' }), null)
    const status = await callHost(host, 'host-status', { gameId: 'g-unknown' })
    assert.equal(status.allowed, false)
    let settings = await callHost(host, 'compaction-settings', { gameId: 'g-unknown' })
    assert.equal(settings.gameSetting, false)
    assert.equal(settings.gameEffective, false)
    assert.equal(settings.defaultEnabled, false)
    await assert.rejects(callHost(host, 'read', { gameId: 'g-unknown' }), /本局/)

    // 列表恢复后能按真实创建时间判定为开启期间新建
    host.setListGames(null)
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-unknown' }), { foreground: { mode: 'off' } })

    // 宿主列表成功但暂时查不到该对局时同样不默认接管
    host.addGame('g-missing', 6000)
    host.setListGames(async () => [])
    assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-missing' }), null)
    await callHost(host, 'set-game-compaction', { gameId: 'g-missing', enabled: true })
    assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-missing' }), { foreground: { mode: 'off' } })
    settings = await callHost(host, 'compaction-settings', { gameId: 'g-missing' })
    assert.equal(settings.explicit, true)
    assert.equal(settings.gameSetting, true)
  } finally {
    Date.now = realNow
  }
})

test('开关持久：写入保留插件根字段与整局未知字段，新服务实例重启后设置与默认判定保持', async () => {
  const host = createFakeHost({ defaultCompactionEnabled: false })
  host.pluginDataState.value = {
    unrelatedRoot: { keep: true },
    compactionControl: { version: 1, masterEnabled: false, intervals: [] },
  }
  host.addGame('g-old', 3000)
  host.gameDataMap.set('g-old', { unrelatedGame: { keep: true }, autoSummarize: true })
  const realNow = Date.now
  let now = 5000
  Date.now = () => now
  try {
    await callHost(host, 'set-compaction-master', { enabled: true, gameId: 'g-old' })
    await callHost(host, 'set-game-compaction', { gameId: 'g-old', enabled: true })
    host.addGame('g-new', 6000)
    assert.deepEqual(host.pluginDataState.value.unrelatedRoot, { keep: true })
    assert.equal(host.pluginDataState.value.compactionControl.masterEnabled, true)
    assert.deepEqual(host.gameDataMap.get('g-old'), { unrelatedGame: { keep: true }, autoSummarize: true, compactionEnabled: true })

    // 新服务实例模拟插件重启：总开关时段与单局设置从持久层恢复
    const restarted = createChronicleService(host.tavern)
    assert.deepEqual(await restarted.resolveCompactionPolicy('g-old'), { foreground: { mode: 'off' } })
    assert.deepEqual(await restarted.resolveCompactionPolicy('g-new'), { foreground: { mode: 'off' } })
    host.addGame('g-existing', 4000)
    assert.equal(await restarted.resolveCompactionPolicy('g-existing'), null)
    assert.equal(await restarted.resolveCompactionPolicy(''), null)
    assert.equal(await restarted.resolveCompactionPolicy(undefined), null)
    assert.ok(host.calls.listGames >= 2)
  } finally {
    Date.now = realNow
  }
})

test('运行门控：除门控状态与开关接口外，全部业务接口受总开关与单局开关硬闸约束', async () => {
  const host = createFakeHost({ defaultCompactionEnabled: false })
  const ungated = new Set([
    'shujuku/host-status', 'shujuku/compaction-settings',
    'shujuku/set-compaction-master', 'shujuku/set-game-compaction',
  ])
  const gatedRoutes = [...host.handlers.keys()].filter(route => !ungated.has(route))
  assert.ok(gatedRoutes.length >= 30)
  for (const route of gatedRoutes) {
    await assert.rejects(
      host.handlers.get(route)({ gameId: GAME }),
      error => error?.code === 'SHUJUKU_HOST_GATE' && /总开关/.test(error.message),
      route,
    )
  }
  const realNow = Date.now
  Date.now = () => 5000
  try {
    await callHost(host, 'set-compaction-master', { enabled: true })
  } finally {
    Date.now = realNow
  }
  for (const route of gatedRoutes) {
    await assert.rejects(
      host.handlers.get(route)({ gameId: GAME }),
      error => error?.code === 'SHUJUKU_HOST_GATE' && /本局/.test(error.message),
      route,
    )
  }
  // 开关接口不受硬闸影响，可在阻塞状态下读写
  const settings = await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })
  assert.equal(settings.masterEnabled, true)
  assert.equal(settings.gameSetting, true)
  assert.equal(settings.gameEffective, true)
})

test('在途整理中止：关闭本局开关立即取消后台任务，不写入结果且运行态清理后可重试', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆会面。', 'v1', '继续')
  let signal = null
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  let aborted = false
  host.setRunTask(async input => {
    signal = input.signal
    entered()
    return await new Promise((resolve, reject) => {
      const onAbort = () => {
        aborted = true
        reject(Object.assign(new Error('任务已取消'), { name: 'AbortError' }))
      }
      if (input.signal.aborted) onAbort()
      else input.signal.addEventListener('abort', onAbort, { once: true })
    })
  })
  const pending = callHost(host, 'summarize', { gameId: GAME })
  await enteredPromise
  assert.equal(host.calls.saveTurnData.length, 0)
  const settings = await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: false })
  assert.equal(settings.gameEffective, false)
  await assert.rejects(
    pending,
    error => error?.code === 'SHUJUKU_COMPACTION_STOPPED' && /已中止，结果未保存/.test(error.message),
  )
  assert.equal(aborted, true)
  assert.equal(signal.aborted, true)
  assert.equal(host.calls.saveTurnData.length, 0)
  assert.equal(host.records.length, 0)
  // 运行态已清理：重新开启本局后可正常整理并写入
  host.setRunTask(submitRows([fields(2, { summary: '重开后的整理' })]))
  assert.equal((await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })).gameEffective, true)
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  assert.equal(host.records.length, 1)
})

test('在途整理中止：关闭总开关后宿主忽略取消信号并返回结果，仍丢弃提交不保存', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：仓库线索。', 'v1', '继续')
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  let release
  const releasePromise = new Promise(resolve => { release = resolve })
  let captured = null
  let toolResult = null
  host.setRunTask(async input => {
    captured = input
    entered()
    await releasePromise
    toolResult = await input.tools[0].execute(completeSubmission([fields(2, { summary: '关闭后仍返回的整理' })]))
    return { text: '已完成' }
  })
  const pending = callHost(host, 'summarize', { gameId: GAME })
  await enteredPromise
  const settings = await callHost(host, 'set-compaction-master', { enabled: false })
  assert.equal(settings.masterEnabled, false)
  assert.equal(captured.signal.aborted, true)
  release()
  await assert.rejects(
    pending,
    error => error?.code === 'SHUJUKU_COMPACTION_STOPPED' && /已中止，结果未保存/.test(error.message),
  )
  assert.equal(toolResult.ok, false)
  assert.match(toolResult.error, /已中止/)
  assert.equal(host.calls.saveTurnData.length, 0)
  assert.equal(host.records.length, 0)
})

test('在途补全大总结中止：关闭总开关后取消任务且不写入大总结', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 100 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(1), fields(2), fields(3)]))
  await callHost(host, 'summarize', { gameId: GAME })
  if (host.records[0]?.data?.tables) delete host.records[0].data.tables.classicMode
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 1 } })
  const savedBefore = host.calls.saveTurnData.length
  let entered
  const enteredPromise = new Promise(resolve => { entered = resolve })
  let signal = null
  host.setRunTask(async input => {
    signal = input.signal
    entered()
    return await new Promise((resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
    })
  })
  const pending = callHost(host, 'classic-backfill', { gameId: GAME })
  await enteredPromise
  await callHost(host, 'set-compaction-master', { enabled: false })
  await assert.rejects(
    pending,
    error => error?.code === 'SHUJUKU_COMPACTION_STOPPED' && /已中止，结果未保存/.test(error.message),
  )
  assert.equal(signal.aborted, true)
  assert.equal(host.calls.saveTurnData.length, savedBefore)
})

test('整局设置写入串行：并发的单局开关与自动整理保存不会互相覆盖字段，失败后队列继续可用', async () => {
  const host = createFakeHost()
  host.gameDataMap.set(GAME, { unrelatedGame: { keep: true } })
  const realRead = host.tavern.readGameData
  const realSave = host.tavern.saveGameData
  host.tavern.readGameData = async args => {
    const snapshot = await realRead(args)
    await new Promise(resolve => setTimeout(resolve, 15))
    return snapshot
  }
  host.tavern.saveGameData = async args => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return await realSave(args)
  }
  await Promise.all([
    callHost(host, 'set-auto', { gameId: GAME, enabled: false }),
    callHost(host, 'set-game-compaction', { gameId: GAME, enabled: false }),
  ])
  assert.deepEqual(host.gameDataMap.get(GAME), {
    unrelatedGame: { keep: true },
    autoSummarize: false,
    compactionEnabled: false,
  })

  await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })
  let failOnce = true
  host.tavern.saveGameData = async args => {
    await new Promise(resolve => setTimeout(resolve, 5))
    if (failOnce) {
      failOnce = false
      throw new Error('write failed once')
    }
    return await realSave(args)
  }
  await assert.rejects(callHost(host, 'set-auto', { gameId: GAME, enabled: true }), /write failed once/)
  await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })
  assert.deepEqual(host.gameDataMap.get(GAME), {
    unrelatedGame: { keep: true },
    autoSummarize: false,
    compactionEnabled: true,
  })
})

test('压缩策略解析：对局列表慢时不阻塞宿主且不重复读取，后台列表完成后恢复新局接管', async () => {
  const host = createFakeHost({ defaultCompactionEnabled: false })
  const realNow = Date.now
  Date.now = () => 5000
  try {
    await callHost(host, 'set-compaction-master', { enabled: true })
  } finally {
    Date.now = realNow
  }
  host.addGame('g-slow', 6000)
  let releaseCatalog = null
  let listCalls = 0
  host.setListGames(async () => {
    listCalls += 1
    return await new Promise(resolve => { releaseCatalog = resolve })
  })
  const startedAt = Date.now()
  const first = await host.compactionPolicyDef.resolve({ gameId: 'g-slow' })
  const elapsed = Date.now() - startedAt
  assert.equal(first, null)
  assert.equal(listCalls, 1)
  assert.ok(elapsed < 480, `列表卡住时 resolve 应在宿主时限内交还策略，实际 ${elapsed}ms`)
  // 列表仍在等待时重复调用不再触发新的列表读取
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-slow' }), null)
  assert.equal(listCalls, 1)
  assert.equal(typeof releaseCatalog, 'function')
  releaseCatalog([{ gameId: GAME, createdAt: 1000 }, { gameId: 'g-slow', createdAt: 6000 }])
  await waitFor(async () => (await host.compactionPolicyDef.resolve({ gameId: 'g-slow' })) !== null, '后台列表读取完成后应恢复按新局接管')
  assert.deepEqual(await host.compactionPolicyDef.resolve({ gameId: 'g-slow' }), { foreground: { mode: 'off' } })
  assert.equal(listCalls, 1)

  // 列表成功返回但不含该局：冷却期内重复解析不反复读取列表
  host.addGame('g-missing', 6000)
  host.setListGames(async () => {
    listCalls += 1
    return []
  })
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-missing' }), null)
  const afterMissingLookup = listCalls
  assert.equal(await host.compactionPolicyDef.resolve({ gameId: 'g-missing' }), null)
  assert.equal(listCalls, afterMissingLookup)
})

test('经典大总结：达到可见窗口后才允许追加，增量保存并只隐藏写入前可见纪要，新行可见且可继续整理', async () => {
  const host = createFakeHost()
  assert.deepEqual(await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2, historyRounds: 3 } }), {
    ok: true, recentChronicleRows: 2, historyRounds: 3,
  })
  host.addTurn('第二轮正文：茶馆见闻。', 'v1', '进茶馆')
  const early = []
  host.setRunTask(async input => {
    const tool = input.tools[0]
    const rejected = await tool.execute(completeSubmission(
      [fields(2, { summary: '早交总结' }), fields(2, { summary: '第二条' })],
      { big_summary: '还不允许的阶段总结' },
    ))
    early.push(rejected)
    const ok = await tool.execute(completeSubmission([
      fields(1, { summary: '第一条概览' }),
      fields(2, { summary: '第二条概览' }),
    ]))
    early.push(ok)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 2, throughTurn: 2 })
  assert.equal(early[0].ok, false)
  assert.match(early[0].error, /未达到经典窗口 2 条/)
  assert.equal(early[1].ok, true)
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(row => row.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])

  host.addTurn('第三轮正文：新人物登场。', 'v1', '继续')
  let secondPrompt = ''
  host.setRunTask(async input => {
    secondPrompt = input.prompt
    const tool = input.tools[0]
    const empty = await tool.execute({ rows: [fields(3, { summary: '第三条概览' })], big_summary: '   ' })
    assert.equal(empty.ok, false)
    assert.match(empty.error, /big_summary 不能为空/)
    const ok = await tool.execute({ rows: [fields(3, { summary: '第三条概览' })], big_summary: '阶段总结一：茶馆线索完整归档。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  assert.deepEqual(await callHost(host, 'summarize', { gameId: GAME }), { ok: true, added: 1, throughTurn: 3 })
  assert.ok(secondPrompt.includes('当前可见纪要共 2 条，近期窗口阈值是 2 条'))
  assert.ok(secondPrompt.includes('尚无大总结'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(row => row.code_index), ['AM0001', 'AM0002', 'AM0003'])
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '阶段总结一：茶馆线索完整归档。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002'])
  let text = await host.turnSectionDef.text({ gameId: GAME, turn: 4 })
  assert.ok(text.includes('<大总结>\n| 总结 |\n|---|\n| 阶段总结一：茶馆线索完整归档。 |\n</大总结>'))
  assert.ok(text.includes('第三条概览'))
  assert.ok(text.includes('第3条记'))
  assert.ok(!text.includes('第一条概览') && !text.includes('第1条记'))
  assert.ok(!text.includes('第二条概览') && !text.includes('第2条记'))

  // 追加式存储：总结只存当轮新增行，不在后续轮重存整表；隐藏状态单独完整记录。
  const secondRecord = host.records.find(record => record.turn === 3)
  assert.equal(secondRecord.data.tables.classicSummary.additions.length, 1)
  assert.equal(secondRecord.data.tables.classicSummary.additions[0].row_id, 1)
  assert.deepEqual(secondRecord.data.tables.classicState.hiddenRowIds, ['AM0001', 'AM0002'])
  assert.equal(host.records.find(record => record.turn === 2).data.tables?.classicSummary, undefined)

  // 未达阈值时不新增大总结：新行保持可见，已有总结不变，隐藏列表不扩大。
  host.addTurn('第四轮正文：新人物继续交谈。', 'v1', '追问')
  let thirdPrompt = ''
  host.setRunTask(async input => {
    thirdPrompt = input.prompt
    const ok = await input.tools[0].execute({ rows: [fields(4, { summary: '第四条概览' })] })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  assert.ok(!thirdPrompt.includes('第一条概览') && !thirdPrompt.includes('第二条概览'))
  assert.ok(thirdPrompt.includes('第三条概览'))
  assert.ok(thirdPrompt.includes('阶段总结一：茶馆线索完整归档。'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries.map(row => row.row_id), [1])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002'])
  assert.equal(view.rows.length, 4)
  assert.equal(host.records.find(record => record.turn === 4).data.tables?.classicSummary, undefined)

  // 再次达阈值时追加第二条，隐藏此前可见的第三、四条；同样不重复保存旧总结行。
  host.addTurn('第五轮正文：离开茶馆。', 'v1', '离开')
  host.setRunTask(async input => {
    const ok = await input.tools[0].execute({ rows: [fields(5, { summary: '第五条概览' })], big_summary: '阶段总结二：离开茶馆后的新线索。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries, [
    { row_id: 1, summary_text: '阶段总结一：茶馆线索完整归档。' },
    { row_id: 2, summary_text: '阶段总结二：离开茶馆后的新线索。' },
  ])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002', 'AM0003', 'AM0004'])
  assert.equal(host.records.find(record => record.turn === 5).data.tables.classicSummary.additions.length, 1)
  assert.equal(host.records.find(record => record.turn === 5).data.tables.classicSummary.additions[0].row_id, 2)
  text = await host.turnSectionDef.text({ gameId: GAME, turn: 6 })
  assert.ok(text.includes('阶段总结一：茶馆线索完整归档。'))
  assert.ok(text.includes('阶段总结二：离开茶馆后的新线索。'))
  assert.ok(text.includes('第五条概览'))
  assert.ok(!text.includes('第三条概览') && !text.includes('第四条概览'))

  // 单条编辑/删除纪要只动纪要，不改大总结与隐藏状态。
  await callHost(host, 'update', { gameId: GAME, codeIndex: 'AM0003', patch: { summary: '第三条已编辑' } })
  await callHost(host, 'delete', { gameId: GAME, codeIndex: 'AM0005' })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.bigSummaries.length, 2)
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002', 'AM0003', 'AM0004'])
  assert.equal(view.rows.find(row => row.code_index === 'AM0003').summary, '第三条已编辑')
  assert.equal(view.rows.some(row => row.code_index === 'AM0005'), false)
})

test('重置语义与单条大小：重置纪要清总结隐藏，重置数据库清全部但保留窗口设置；超大总结整次拒绝不截断', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 1, historyRounds: 2 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const ok = await input.tools[0].execute({ rows: [fields(3)], big_summary: '重置前的大总结。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.bigSummaries.length, 1)
  assert.deepEqual(view.hiddenRowIds, ['AM0001'])

  assert.deepEqual(await callHost(host, 'reset', { gameId: GAME }), { ok: true, cleared: 2, clearedRows: 2 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])
  assert.equal(view.globalState.cur_time, '0407-10-20 09:00')

  // 重置后重新建立经典状态，再验证重置数据库清空全部但保留窗口设置。
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第五轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const ok = await input.tools[0].execute({ rows: [fields(5)], big_summary: '数据库重置前总结。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.bigSummaries.length, 1)
  const resetAll = await callHost(host, 'reset-database', { gameId: GAME })
  assert.equal(resetAll.ok, true)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])
  assert.equal(view.globalState, null)
  assert.deepEqual(await callHost(host, 'classic-settings'), { ok: true, recentChronicleRows: 1, historyRounds: 2 })

  // 单条大总结不加字数上限，但写入仍受宿主单轮 64 KB 限制，超限整次拒绝且不截断、不写入。
  host.addTurn('第六轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(6)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第七轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const ok = await input.tools[0].execute({ rows: [fields(7)], big_summary: '长'.repeat(70000) })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /超过宿主单轮 64 KB 存储上限/)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])
  assert.equal(view.rows.some(row => row.code_index === 'AM0007'), false)
})

test('首次旧数据溢出：面板读取提示需确认，分块补总结后只隐藏较早溢出纪要并写入迁移标记', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 100 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(1), fields(2)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(3)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4)]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第五轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(5)]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.equal(host.records.length, 4)

  // 模拟旧版数据：没有迁移标记、没有任何大总结与隐藏状态，随后窗口降为 2。
  for (const record of host.records) {
    if (record.data?.tables) delete record.data.tables.classicMode
  }
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2 } })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 5)
  assert.deepEqual(view.classicMigration, {
    needed: true, overflowRows: 3, batches: 1, recentChronicleRows: 2,
  })
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /需先在面板确认补全大总结/)
  assert.equal(host.calls.runTask.length, 4)

  const backfillCalls = []
  host.setRunTask(async input => {
    backfillCalls.push(input)
    return { text: '补总结一：前三轮旧纪要归档。' }
  })
  assert.deepEqual(await callHost(host, 'classic-backfill', { gameId: GAME }), {
    ok: true, generated: 1, hiddenRows: 3, batches: 1,
  })
  assert.equal(backfillCalls.length, 1)
  assert.equal(backfillCalls[0].taskName, 'classic-backfill')
  assert.equal(backfillCalls[0].title, '补全大总结')
  assert.equal(backfillCalls[0].turn, 5)
  assert.ok(backfillCalls[0].prompt.includes('AM0001') && backfillCalls[0].prompt.includes('AM0003'))
  assert.ok(!backfillCalls[0].prompt.includes('AM0004') && !backfillCalls[0].prompt.includes('AM0005'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.classicMigration, null)
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '补总结一：前三轮旧纪要归档。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002', 'AM0003'])
  assert.equal(view.rows.length, 5)
  const injected = await host.turnSectionDef.text({ gameId: GAME, turn: 6 })
  assert.ok(injected.includes('补总结一：前三轮旧纪要归档。'))
  assert.ok(injected.includes('第4条记') && injected.includes('第5条记'))
  assert.ok(!injected.includes('第1条记') && !injected.includes('第2条记') && !injected.includes('第3条记'))
  assert.equal(host.records.find(record => record.turn === 5).data.tables.classicMode.initialized, true)

  // 迁移后正常整理可继续追加，行号接续，不重跑补总结。
  host.addTurn('第六轮正文。', 'v1', '继续')
  let normalPrompt = ''
  host.setRunTask(async input => {
    normalPrompt = input.prompt
    const ok = await input.tools[0].execute({ rows: [fields(6)], big_summary: '阶段总结二：后续剧情。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  assert.ok(normalPrompt.includes('第4条概览') && normalPrompt.includes('第5条概览'))
  assert.ok(!normalPrompt.includes('第1条概览') && !normalPrompt.includes('第2条概览') && !normalPrompt.includes('第3条概览'))
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries.map(row => row.row_id), [1, 2])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002', 'AM0003', 'AM0004', 'AM0005'])
  assert.deepEqual(await callHost(host, 'classic-backfill', { gameId: GAME }), {
    ok: true, generated: 0, hiddenRows: 0, batches: 0,
  })
})

test('导出导入 v2：带大总结与隐藏状态并覆盖旧经典状态，旧版 v1 保持原行为不改经典记忆', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 1 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(2, { summary: '原纪要一' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(async input => {
    const ok = await input.tools[0].execute({ rows: [fields(3, { summary: '原纪要二' })], big_summary: '原大总结。' })
    assert.equal(ok.ok, true)
    return { text: 'ok' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  const before = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(before.bigSummaries, [{ row_id: 1, summary_text: '原大总结。' }])
  assert.deepEqual(before.hiddenRowIds, ['AM0001'])

  // 旧版 v1 导入：只恢复七张非纪要表，不改大总结、隐藏状态与纪要。
  const legacy = {
    schema: 'shujuku-data-export', version: 1,
    globalState: { current_location: '旧版导入地点', cur_time: '0407-10-21 09:00', prev_scene_time: null, elapsed_time: '0分' },
  }
  assert.deepEqual(await callHost(host, 'restore-tables', { gameId: GAME, exported: legacy }), { ok: true, restored: 1 })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.globalState.current_location, '旧版导入地点')
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '原大总结。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001'])
  assert.equal(view.rows.length, 2)

  // v2 导入：替换大总结与隐藏状态，不改纪要行，可恢复为空列表。
  const v2 = {
    schema: 'shujuku-data-export', version: 2,
    globalState: legacy.globalState,
    protagonist: protagonist(),
    bigSummaries: [{ row_id: 5, summary_text: '导入后的新大总结。' }, { row_id: 9, summary_text: '导入后的第二条总结。' }],
    hiddenRowIds: ['AM0002'],
  }
  assert.deepEqual(await callHost(host, 'restore-tables', { gameId: GAME, exported: v2 }), {
    ok: true, restored: 2, classicRestored: true,
  })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries.map(row => [row.row_id, row.summary_text]), [[5, '导入后的新大总结。'], [9, '导入后的第二条总结。']])
  assert.deepEqual(view.hiddenRowIds, ['AM0002'])
  assert.deepEqual(view.rows.map(row => row.summary), ['原纪要一', '原纪要二'])
  assert.equal(view.protagonist.char_name, '沈砚')
  const injected = await host.turnSectionDef.text({ gameId: GAME, turn: 4 })
  assert.ok(injected.includes('导入后的新大总结。'))
  assert.ok(injected.includes('原纪要一')) // AM0001 重新可见
  assert.ok(!injected.includes('原纪要二')) // AM0002 已隐藏

  const savesBefore = host.calls.saveTurnData.length
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { ...v2, bigSummaries: undefined } }), /缺少大总结或隐藏纪要状态/)
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { ...v2, bigSummaries: [{ row_id: 1, summary_text: '   ' }] } }), /总结内容不能为空/)
  await assert.rejects(callHost(host, 'restore-tables', { gameId: GAME, exported: { ...v2, hiddenRowIds: ['BAD'] } }), /编码无效/)
  assert.equal(host.calls.saveTurnData.length, savesBefore)
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.bigSummaries[0].row_id, 5)
})

test('重置纪要覆盖没有纪要表的经典状态记录：补总结落在无纪要轮次后仍能清空并重新整理', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2, historyRounds: 2 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(1), fields(2), fields(3), fields(4)]))
  await callHost(host, 'summarize', { gameId: GAME })
  // 去掉新局标记模拟旧数据；推进到第 5 轮，补总结会写在没有 chronicle 表的第 5 轮记录上。
  for (const record of host.records) {
    if (record.data?.tables) delete record.data.tables.classicMode
  }
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.addTurn('第四轮正文。', 'v1', '继续')
  host.addTurn('第五轮正文。', 'v1', '继续')
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.classicMigration?.needed, true)
  host.setRunTask(async () => ({ text: '补总结落在第五轮记录。' }))
  assert.deepEqual(await callHost(host, 'classic-backfill', { gameId: GAME }), {
    ok: true, generated: 1, hiddenRows: 2, batches: 1,
  })
  const classicOnly = host.records.find(record => record.turn === 5)
  assert.equal(classicOnly.data.tables.chronicle, undefined)
  assert.equal(classicOnly.data.tables.classicSummary.additions[0].summary_text, '补总结落在第五轮记录。')
  assert.deepEqual(classicOnly.data.tables.classicState.hiddenRowIds, ['AM0001', 'AM0002'])
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '补总结落在第五轮记录。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002'])

  assert.deepEqual(await callHost(host, 'reset', { gameId: GAME }), { ok: true, cleared: 1, clearedRows: 4 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows, [])
  assert.equal(view.coveredThrough, 0)
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])
  const clearedClassic = host.records.find(record => record.turn === 5).data.tables
  assert.equal(clearedClassic.classicSummary.cleared, true)
  assert.deepEqual(clearedClassic.classicSummary.additions, [])
  assert.deepEqual(clearedClassic.classicState.hiddenRowIds, [])
  assert.equal(clearedClassic.chronicle, undefined)

  // 重置后重新从第 1 轮整理，沿用 AM0001/AM0002 的新纪要不能被旧隐藏状态吞掉。
  host.addTurn('第六轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(6), fields(6, { summary: '重整理第二条' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.rows.map(row => row.code_index), ['AM0001', 'AM0002'])
  assert.deepEqual(view.hiddenRowIds, [])
  assert.deepEqual(view.bigSummaries, [])
  const text = await host.turnSectionDef.text({ gameId: GAME, turn: 7 })
  assert.ok(text.includes('第6条记'))
  assert.ok(text.includes('重整理第二条'))
})

test('迁移标记不提前写入：旧数据临时放大窗口整理后降回仍提示；标记随当前可见线回退消失', async () => {
  // 旧数据（无标记）先把窗口调到 4，整理新增后不写初始化标记；再降到 2 仍会提示补总结。
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 4 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(1), fields(2), fields(3)]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.equal(host.records.find(record => record.turn === 2).data.tables.classicMode.initialized, true)
  for (const record of host.records) {
    if (record.data?.tables) delete record.data.tables.classicMode
  }
  host.addTurn('第三轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(4)]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.equal(host.records.find(record => record.turn === 3).data.tables?.classicMode, undefined)
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2 } })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(view.classicMigration, { needed: true, overflowRows: 2, batches: 1, recentChronicleRows: 2 })
  await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /需先在面板确认补全大总结/)

  // 回退到补总结记录之前：按当前可见线与版本聚合，标记/大总结/隐藏都不再生效，重新提示。
  const rollback = createFakeHost()
  await callHost(rollback, 'set-classic-settings', { patch: { recentChronicleRows: 2 } })
  rollback.addTurn('第二轮正文。', 'v1', '继续')
  rollback.setRunTask(submitRows([fields(1), fields(2), fields(3)]))
  await callHost(rollback, 'summarize', { gameId: GAME })
  for (const record of rollback.records) {
    if (record.data?.tables) delete record.data.tables.classicMode
  }
  rollback.addTurn('第三轮正文。', 'v1', '继续')
  view = await callHost(rollback, 'read', { gameId: GAME })
  assert.equal(view.classicMigration?.needed, true)
  rollback.setRunTask(async () => ({ text: '旧线补总结。' }))
  await callHost(rollback, 'classic-backfill', { gameId: GAME })
  view = await callHost(rollback, 'read', { gameId: GAME })
  assert.equal(view.classicMigration, null)
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '旧线补总结。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001'])

  rollback.publishTurn(2, '回退到第二轮正文。', 'v1')
  view = await callHost(rollback, 'read', { gameId: GAME })
  assert.deepEqual(view.classicMigration, { needed: true, overflowRows: 1, batches: 1, recentChronicleRows: 2 })
  assert.deepEqual(view.bigSummaries, [])
  assert.deepEqual(view.hiddenRowIds, [])
  await assert.rejects(callHost(rollback, 'summarize', { gameId: GAME }), /需先在面板确认补全大总结/)

  rollback.publishTurn(3, '回到第三轮正文。', 'v1')
  view = await callHost(rollback, 'read', { gameId: GAME })
  assert.equal(view.classicMigration, null)
  assert.deepEqual(view.bigSummaries, [{ row_id: 1, summary_text: '旧线补总结。' }])
  assert.deepEqual(view.hiddenRowIds, ['AM0001'])
})

test('全局窗口设置读取失败不静默用默认值：历史窗口不限制，整理与补总结报错且不写数据', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2, historyRounds: 0 } })
  host.addTurn('第二轮正文。', 'v1', '继续')
  host.setRunTask(submitRows([fields(1)]))
  const originalRead = host.tavern.readPluginData
  host.tavern.readPluginData = async () => { throw new Error('模拟插件数据读取失败') }
  try {
    assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), null)
    await assert.rejects(callHost(host, 'summarize', { gameId: GAME }), /读取经典记忆窗口设置失败/)
    await assert.rejects(callHost(host, 'classic-backfill', { gameId: GAME }), /读取经典记忆窗口设置失败/)
    await assert.rejects(callHost(host, 'classic-settings'), /读取经典记忆窗口设置失败/)
    assert.equal(host.calls.runTask.length, 0)
    assert.equal(host.records.length, 0)
    const view = await callHost(host, 'read', { gameId: GAME })
    assert.equal(view.classicMigration, null)
    assert.deepEqual(view.rows, [])
  } finally {
    host.tavern.readPluginData = originalRead
  }
  assert.equal(await host.historyWindowDef.resolve({ gameId: GAME, turn: 2, input: '继续' }), 0)
  assert.deepEqual(await callHost(host, 'classic-settings'), { ok: true, recentChronicleRows: 2, historyRounds: 0 })
})

test('模板：全局预设、自定义表整理与注入、按同名表列迁移并确认', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：掌柜取出人物志。', 'v1', '询问人物')
  const template = {
    version: 1,
    sheets: [
      { key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }], initialRows: [] },
    ],
  }
  assert.equal((await callHost(host, 'save-template-preset', { name: '带人物志', template, activate: true })).ok, true)
  const listed = await callHost(host, 'templates', { gameId: GAME })
  assert.equal(listed.activePreset, '带人物志')
  assert.equal(listed.template.sheets.length, 9)
  assert.equal(listed.template.sheets.find(sheet => sheet.key === 'relations').name, '人物志')

  let schema = null
  host.setRunTask(async input => {
    const tool = input.tools[0]
    schema = tool.parameters
    assert.ok(input.prompt.includes('自定义表'))
    assert.ok(input.prompt.includes('relations'))
    const result = await tool.execute(completeSubmission([fields(1)], {
      custom_tables: { relations: { rows: [{ name: '周伯', note: '茶馆掌柜' }] } },
    }))
    assert.equal(result.ok, true)
    return { text: '已提交' }
  })
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  assert.ok(schema.properties.custom_tables)
  const tables = unpackTurnData(host.records[0].data)
  assert.equal(tables.customTables.relations.rows[0].name, '周伯')
  assert.ok(tables.customTables.relations.rows[0].__rowId)
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.customTables.relations.rows[0].note, '茶馆掌柜')
  const section = await host.turnSectionDef.text({ gameId: GAME, turn: 2, input: '继续' })
  assert.ok(section.includes('周伯'))

  // 同名表、同名列继承；新增列留空。
  await callHost(host, 'save-template-preset', {
    name: '加一列',
    template: { version: 1, sheets: [{ key: 'relations', name: '人物志', columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }, { key: 'rank', name: '身份' }], initialRows: [] }] },
  })
  const switched = await callHost(host, 'set-game-template', { gameId: GAME, mode: 'preset', presetName: '加一列' })
  assert.equal(switched.ok, true)
  const migrated = await callHost(host, 'read', { gameId: GAME })
  assert.equal(migrated.customTables.relations.rows[0].name, '周伯')
  assert.equal(migrated.customTables.relations.rows[0].rank, '')

  // 删除自定义表需要确认；确认后才从当前视图移除。
  await callHost(host, 'save-template-preset', { name: '无人物志', template: { version: 1, sheets: [] } })
  await assert.rejects(callHost(host, 'set-game-template', { gameId: GAME, mode: 'preset', presetName: '无人物志' }), /确认/)
  const dropped = await callHost(host, 'set-game-template', { gameId: GAME, mode: 'preset', presetName: '无人物志', confirm: true })
  assert.deepEqual(dropped.dropped, ['人物志'])
  const afterDrop = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(afterDrop.customTables, {})
})

test('表格锁定：模型整理恢复锁定行与列，手工修改须先解锁', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：主角练习火球术。', 'v1', '练习')
  host.setRunTask(submitRows([fields(1)], { protagonist_skills: [{ skill_name: '火球术', skill_type: '主动', skill_level: '入门', effect_desc: '造成火焰伤害' }] }))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-lock', { gameId: GAME, sheetKey: 'protagonistSkills', scope: 'row', rowId: '火球术', locked: true })
  await callHost(host, 'set-lock', { gameId: GAME, sheetKey: 'globalState', scope: 'col', col: 'current_location', locked: true })
  const lockedView = await callHost(host, 'read', { gameId: GAME })
  assert.deepEqual(lockedView.locks.protagonistSkills.rows, ['火球术'])
  assert.deepEqual(lockedView.locks.globalState.cols, ['current_location'])

  host.addTurn('第三轮正文：主角去了别处。', 'v1', '出门')
  host.setRunTask(submitRows([fields(2)], {
    protagonist_skills: [{ skill_name: '火球术', skill_type: '主动', skill_level: '精通', effect_desc: '被模型改写' }],
    global_state: globalState({ current_location: '城外' }),
  }))
  const result = await callHost(host, 'summarize', { gameId: GAME })
  assert.ok(result.lockedReverted.length > 0)
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.protagonistSkills.rows[0].skill_level, '入门')
  assert.equal(view.globalState.current_location, '旧城区·茶馆')

  await assert.rejects(callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '火球术', skill_type: '主动', skill_level: '精通', effect_desc: '' }] }), /已锁定/)
  await assert.rejects(callHost(host, 'update-global', { gameId: GAME, patch: { current_location: '城外' } }), /已锁定/)
  await callHost(host, 'set-lock', { gameId: GAME, sheetKey: 'protagonistSkills', scope: 'row', rowId: '火球术', locked: false })
  await callHost(host, 'set-lock', { gameId: GAME, sheetKey: 'globalState', scope: 'col', col: 'current_location', locked: false })
  await callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '火球术', skill_type: '主动', skill_level: '精通', effect_desc: '' }] })
  const updated = await callHost(host, 'read', { gameId: GAME })
  assert.equal(updated.protagonistSkills.rows[0].skill_level, '精通')
  assert.deepEqual(updated.locks, {})
  const lockView = await callHost(host, 'locks', { gameId: GAME })
  assert.deepEqual(lockView.locks, {})
})

test('更新配置：全局参数持久化、每表开关随模板、手动整理选表', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：掌柜递出账册。', 'v1', '翻看')
  const savedSettings = await callHost(host, 'set-update-settings', { patch: { autoUpdateThreshold: 5, autoUpdateFrequency: 2, updateBatchSize: 4 } })
  assert.equal(savedSettings.autoUpdateThreshold, 5)
  await assert.rejects(callHost(host, 'set-update-settings', { patch: { updateBatchSize: 0 } }), /整数/)

  const template = {
    version: 1,
    sheets: [
      { key: 'chronicle', update: { auto: true, frequency: 1, skipFloors: 0 } },
      { key: 'protagonist', update: { auto: false, frequency: 1, skipFloors: 0 } },
      { key: 'globalState', update: { auto: true, frequency: 2, skipFloors: 1 } },
    ],
  }
  await callHost(host, 'save-template-preset', { name: '节奏模板', template, activate: true })
  const config = await callHost(host, 'update-config', { gameId: GAME })
  assert.deepEqual(config.settings, { autoUpdateThreshold: 5, autoUpdateFrequency: 2, updateBatchSize: 4 })
  const protagonistSheet = config.sheets.find(sheet => sheet.key === 'protagonist')
  assert.equal(protagonistSheet.update.auto, false)
  assert.equal(config.sheets.find(sheet => sheet.key === 'globalState').update.skipFloors, 1)
  await assert.rejects(callHost(host, 'set-manual-tables', { gameId: GAME, sheetKeys: ['not_a_sheet'] }), /模板中没有/)

  // 先手动全量建立快照，再只选全局表：纪要保持不变，只有全局表被改写。
  host.setRunTask(submitRows([fields(1)]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-manual-tables', { gameId: GAME, sheetKeys: ['globalState'] })
  host.addTurn('第三轮正文：主角走出茶馆。', 'v1', '离开')
  host.setRunTask(submitRows([fields(2)], { global_state: globalState({ current_location: '城外官道' }) }))
  const partial = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(partial, { ok: true, added: 0, throughTurn: 2 })
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 1)
  assert.equal(view.globalState.current_location, '城外官道')
  assert.equal(view.coveredThrough, 2)
  assert.deepEqual(view.manualSelectedTables, ['globalState'])
})

test('更新配置：每表不自动更新时自动整理不改它，模型提交也会被忽略；手动选表只写所选表', async () => {
  const host = createFakeHost()
  await callHost(host, 'save-template-preset', {
    name: '主角不自动',
    template: { version: 1, sheets: [{ key: 'protagonist', update: { auto: false, frequency: 1, skipFloors: 0 } }] },
  })
  await callHost(host, 'set-active-template', { name: '主角不自动' })
  host.addTurn('第二轮正文：主角继续调查。', 'v1', '继续')
  assert.equal((await callHost(host, 'set-auto', { gameId: GAME, enabled: true })).ok, true)
  host.setRunTask(submitRows([fields(1, { summary: '自动整理' })]))
  await host.triggerSettled({ turn: 2, textVersion: 'v1' })
  let view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 1)
  assert.equal(view.protagonist, null) // auto=false：模型提交的主角信息没有被采用
  assert.equal(view.globalState.current_location, '旧城区·茶馆') // 其它到期的表照常写入
  const beforeGlobal = view.globalState

  // 手动只选主角表：纪要与全局数据都不动，只有主角写入。
  await callHost(host, 'set-manual-tables', { gameId: GAME, sheetKeys: ['protagonist'] })
  host.addTurn('第三轮正文：主角想起旧事。', 'v1', '回想')
  host.setRunTask(submitRows([fields(2, { summary: '不应写入' })], {
    global_state: globalState({ current_location: '别处' }),
  }))
  const partial = await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(partial, { ok: true, added: 0, throughTurn: 2 })
  view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 1)
  assert.equal(view.coveredThrough, 2)
  assert.deepEqual(view.globalState, beforeGlobal) // 全局表未被选中：模型提交的「别处」没有写入
  assert.equal(view.protagonist.char_name, '沈砚')
  const prompt = host.calls.runTask[1].prompt
  assert.ok(prompt.includes('本次只更新以下表'))
  assert.ok(!host.calls.runTask[1].tools[0].parameters.properties.global_state)
})

test('更新配置：自动整理按批大小分批消化新楼层并记住每表进度', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-update-settings', { patch: { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 1 } })
  host.addTurn('第二轮正文：进入茶馆。', 'v1', '进茶馆')
  host.addTurn('第三轮正文：询问掌柜。', 'v1', '询问掌柜')
  let runs = 0
  host.setRunTask(async input => {
    runs += 1
    const rows = [fields(runs, { summary: `第${runs}批` })]
    const result = await input.tools[0].execute(completeSubmission(rows))
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: 'ok' }
  })
  await callHost(host, 'set-auto', { gameId: GAME, enabled: true })
  await host.triggerSettled({ turn: 3, textVersion: 'v1' })
  assert.equal(runs, 3)
  assert.ok(host.calls.runTask[0].prompt.includes('【第 1 轮】'))
  assert.ok(!host.calls.runTask[0].prompt.includes('【第 2 轮】'))
  assert.ok(host.calls.runTask[1].prompt.includes('【第 2 轮】'))
  assert.ok(!host.calls.runTask[1].prompt.includes('【第 1 轮】'))
  assert.ok(host.calls.runTask[2].prompt.includes('【第 3 轮】'))
  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 3)
  assert.equal(view.coveredThrough, 3)
  assert.equal(view.updateMeta.floors.chronicle, 3)
})

test('模板列：系统表可改表名、字段名、增删列，提示词、提交格式、视图与注入都按列生效', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：沈砚在雨夜查看现场。', 'v1', '查看现场')
  const preset = {
    version: 1,
    sheets: [
      {
        key: 'globalState', builtin: true, name: '世界状态',
        columns: [
          { key: 'current_location', name: '所在地' },
          { key: 'elapsed_time', name: '流逝' },
          { key: 'weather', name: '天气' },
        ],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
      {
        key: 'protagonist', builtin: true, name: '人物档案',
        columns: [
          { key: 'char_name', name: '姓名' },
          { key: 'gender_age', name: '性别年龄' },
          { key: 'title', name: '称号' },
        ],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
      {
        key: 'protagonistSkills', builtin: true, name: '功法',
        columns: [
          { key: 'skill_name', name: '名称' },
          { key: 'skill_type', name: '类型' },
          { key: 'grade', name: '品阶' },
        ],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
    ],
  }
  await callHost(host, 'save-template-preset', { name: '自定义系统表', template: preset, activate: true })
  const listed = await callHost(host, 'templates', { gameId: GAME })
  const listedSkills = listed.template.sheets.find(sheet => sheet.key === 'protagonistSkills')
  assert.deepEqual(listedSkills.columns.map(column => [column.key, column.name]), [['skill_name', '名称'], ['skill_type', '类型'], ['grade', '品阶']])
  const listedGlobal = listed.template.sheets.find(sheet => sheet.key === 'globalState')
  assert.deepEqual(listedGlobal.columns.map(column => column.key), ['current_location', 'elapsed_time', 'weather'])
  assert.equal(listed.template.sheets.find(sheet => sheet.key === 'protagonist').name, '人物档案')

  let schema = null
  host.setRunTask(async input => {
    const tool = input.tools[0]
    schema = tool.parameters
    assert.ok(input.prompt.includes('世界状态'))
    assert.ok(input.prompt.includes('所在地'))
    assert.ok(input.prompt.includes('weather'))
    assert.ok(input.prompt.includes('天气'))
    assert.ok(input.prompt.includes('人物档案'))
    assert.ok(input.prompt.includes('title'))
    const result = await tool.execute(completeSubmission([fields(1)], {
      global_state: { current_location: '新城区', elapsed_time: '10分', weather: '雨' },
      protagonist: { char_name: '沈砚', gender_age: '男/20', title: '侦探' },
      protagonist_skills: [{ skill_name: '剑气', skill_type: '主动', grade: '黄阶' }],
    }))
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: '已提交' }
  })
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  // 提交格式按模板列生成：隐藏列不再要求，扩展列进入 schema
  assert.ok(schema.properties.global_state.properties.current_location)
  assert.ok(schema.properties.global_state.properties.elapsed_time)
  assert.ok(schema.properties.global_state.properties.weather)
  assert.equal(schema.properties.global_state.properties.baseline_time, undefined)
  assert.equal(schema.properties.global_state.properties.cur_time, undefined)
  assert.deepEqual(schema.properties.global_state.required, ['current_location', 'elapsed_time'])
  assert.ok(schema.properties.protagonist.properties.char_name)
  assert.ok(schema.properties.protagonist.properties.gender_age)
  assert.ok(schema.properties.protagonist.properties.title)
  assert.equal(schema.properties.protagonist.properties.appearance, undefined)
  assert.deepEqual(schema.properties.protagonist.required, ['char_name', 'gender_age'])
  assert.ok(schema.properties.protagonist_skills.items.properties.grade)
  assert.equal(schema.properties.protagonist_skills.items.properties.skill_level, undefined)
  assert.equal(schema.properties.protagonist_skills.items.properties.effect_desc, undefined)
  assert.deepEqual(schema.properties.protagonist_skills.items.required, ['skill_name', 'skill_type'])

  const first = await callHost(host, 'read', { gameId: GAME })
  assert.equal(first.globalState.current_location, '新城区')
  assert.equal(first.globalState.weather, '雨')
  assert.equal(first.globalState.elapsed_time, '10分')
  assert.ok(first.globalState.cur_time.endsWith('00:10'))
  assert.equal(first.protagonist.title, '侦探')
  assert.equal(first.protagonistSkills.rows[0].grade, '黄阶')
  assert.equal(first.template.sheets.find(sheet => sheet.key === 'protagonistSkills').columns[2].name, '品阶')

  // 再次整理：模型只按模板列提交技能，扩展列值保存
  host.addTurn('第三轮正文：沈砚继续查案。', 'v1', '继续查案')
  host.setRunTask(submitRows([fields(2)], {
    global_state: { current_location: '新城区', elapsed_time: '5分', weather: '晴' },
    protagonist: { char_name: '沈砚', gender_age: '男/20', title: '私家侦探' },
    protagonist_skills: [{ skill_name: '剑气', skill_type: '主动', grade: '玄阶' }],
  }))
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  const second = await callHost(host, 'read', { gameId: GAME })
  assert.equal(second.protagonistSkills.rows[0].grade, '玄阶')
  assert.equal(second.globalState.weather, '晴')
  assert.equal(second.protagonist.title, '私家侦探')

  // 手动编辑同样按列校验并保存扩展列
  await callHost(host, 'update-skills', { gameId: GAME, rows: [{ skill_name: '剑气', skill_type: '被动', grade: '地阶' }] })
  const edited = await callHost(host, 'read', { gameId: GAME })
  assert.equal(edited.protagonistSkills.rows[0].skill_type, '被动')
  assert.equal(edited.protagonistSkills.rows[0].grade, '地阶')
  await callHost(host, 'update-global', { gameId: GAME, patch: { current_location: '旧城门', elapsed_time: '5分', weather: '雾' } })
  const editedGlobal = await callHost(host, 'read', { gameId: GAME })
  assert.equal(editedGlobal.globalState.weather, '雾')
  assert.equal(editedGlobal.globalState.current_location, '旧城门')

  // 注入按模板列渲染表名、列名、扩展列
  const section = await host.turnSectionDef.text({ gameId: GAME, turn: 2, input: '继续' })
  assert.ok(section.includes('世界状态表'))
  assert.ok(section.includes('| 所在地 | 流逝 | 天气 |'))
  assert.ok(section.includes('雾'))
  assert.ok(section.includes('功法表'))
  assert.ok(section.includes('| 名称 | 类型 | 品阶 |'))
  assert.ok(section.includes('地阶'))
  assert.ok(!section.includes('| 技能等级/阶段 |'))
})

test('模板删除系统表：removedBuiltins 生效，提示词、提交格式、视图与注入都不再包含被删表', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：主角在茶馆听书。', 'v1', '听书')
  await callHost(host, 'save-template-preset', {
    name: '精简模板',
    template: { version: 1, sheets: [], removedBuiltins: ['options', 'inventory', 'importantCharacters'] },
    activate: true,
  })
  const listed = await callHost(host, 'templates', { gameId: GAME })
  assert.deepEqual(listed.template.removedBuiltins, ['options', 'inventory', 'importantCharacters'])
  assert.equal(listed.template.sheets.length, 5)
  assert.deepEqual(listed.template.sheets.map(sheet => sheet.key).sort(), ['chronicle', 'globalState', 'protagonist', 'protagonistSkills', 'quests'])
  assert.equal(listed.template.sheets.every(sheet => Array.isArray(sheet.columns) && sheet.columns.length > 0), true)

  let schema = null
  host.setRunTask(async input => {
    const tool = input.tools[0]
    schema = tool.parameters
    assert.ok(input.prompt.includes('纪要表'))
    assert.ok(!input.prompt.includes('选项表'))
    assert.ok(!input.prompt.includes('背包物品表'))
    assert.ok(!input.prompt.includes('重要角色表'))
    assert.ok(input.prompt.includes('提交方式'))
    const args = completeSubmission([fields(1)])
    delete args.options
    delete args.inventory
    delete args.important_characters
    const result = await tool.execute(args)
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: '已提交' }
  })
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  assert.equal(schema.properties.options, undefined)
  assert.equal(schema.properties.inventory, undefined)
  assert.equal(schema.properties.important_characters, undefined)
  assert.ok(schema.properties.quests)
  assert.ok(!schema.required.includes('options'))
  assert.ok(!schema.required.includes('inventory'))
  assert.ok(!schema.required.includes('important_characters'))

  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.options, null)
  assert.equal(view.inventory, null)
  assert.equal(view.importantCharacters, null)
  assert.ok(view.protagonist)
  assert.deepEqual(view.template.removedBuiltins, ['options', 'inventory', 'importantCharacters'])
  const section = await host.turnSectionDef.text({ gameId: GAME, turn: 2, input: '继续' })
  assert.ok(section.includes('# 主角信息表'))
  assert.ok(!section.includes('# 选项表'))
  assert.ok(!section.includes('# 背包物品表'))
  assert.ok(!section.includes('# 重要角色表'))
  assert.ok(!section.includes('<已登场角色>'))

  // 删除纪要表后：服务端不再要求 rows/big_summary，也不再写纪要，仍能更新其它启用的表
  await callHost(host, 'save-template-preset', {
    name: '无纪要模板',
    template: { version: 1, sheets: [], removedBuiltins: ['chronicle', 'options', 'inventory', 'importantCharacters'] },
    activate: true,
  })
  host.addTurn('第三轮正文：主角继续听书。', 'v1', '继续')
  let schemaNoChronicle = null
  host.setRunTask(async input => {
    const tool = input.tools[0]
    schemaNoChronicle = tool.parameters
    const args = completeSubmission([], { protagonist: { char_name: '沈砚', gender_age: '男/28', appearance: '', occupation: '', past_experience: '', personality: '' } })
    delete args.rows
    delete args.options
    delete args.inventory
    delete args.important_characters
    const result = await tool.execute(args)
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: '已提交' }
  })
  assert.equal((await callHost(host, 'summarize', { gameId: GAME })).ok, true)
  assert.equal(schemaNoChronicle.properties.rows, undefined)
  assert.equal(schemaNoChronicle.properties.big_summary, undefined)
  assert.ok(!schemaNoChronicle.required.includes('rows'))
  const viewNoChronicle = await callHost(host, 'read', { gameId: GAME })
  assert.equal(viewNoChronicle.rows.length, 0)
  assert.equal(viewNoChronicle.protagonist.char_name, '沈砚')
  const sectionNoChronicle = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续' })
  assert.ok(!sectionNoChronicle.includes('<记忆回溯>'))
  assert.ok(sectionNoChronicle.includes('# 主角信息表'))
})

test('每轮记忆账单：经典注入排除已归纳行但来源保留全部纪要，账单按轮覆盖且只保留内存副本', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2, historyRounds: 3 } })
  host.addTurn('第二轮正文：茶馆见闻。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '第一条概览' }), fields(2, { summary: '第二条概览' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文：新线索。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(3, { summary: '第三条概览' })], {
      big_summary: '阶段总结一：前两条已归纳。',
      important_characters: characters(),
    }))
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: '已提交' }
  })
  await callHost(host, 'summarize', { gameId: GAME })

  const view = await callHost(host, 'read', { gameId: GAME })
  assert.equal(view.rows.length, 3)
  assert.deepEqual(view.hiddenRowIds, ['AM0001', 'AM0002'])
  const text = await host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '林默', storyTurn: 4 })
  assert.ok(!text.includes('第一条概览') && !text.includes('第二条概览'))
  assert.ok(text.includes('第三条概览'))
  assert.ok(text.includes('阶段总结一：前两条已归纳。'))
  assert.ok(text.includes('<已登场角色>') && text.includes('# 重要角色表'))

  // 同一轮多段回调重复读取或重建，账单只保留该轮最新一份。
  await Promise.all(host.turnSectionDefs.map(def => def.text({ gameId: GAME, turn: 4, input: '林默', storyTurn: 4 })))
  await host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '林默', storyTurn: 4 })
  const { entries } = await callHost(host, 'memory-receipts', { gameId: GAME, limit: 50 })
  assert.equal(entries.length, 1)
  const receipt = entries[0]
  assert.equal(receipt.gameId, GAME)
  assert.equal(receipt.turn, 4)
  assert.equal(receipt.storyTurn, 4)
  assert.equal(typeof receipt.recordedAt, 'string')
  assert.equal(receipt.strategy, 'classic')
  assert.equal(receipt.strategyLabel, '经典表格记忆')
  assert.deepEqual(receipt.sources.chronicle, { total: 3, injected: 1, excludedConsolidated: 2 })
  assert.equal(receipt.sources.bigSummaries.total, 1)
  assert.equal(receipt.sources.bigSummaries.injected, 1)
  assert.deepEqual(receipt.sources.tables.injected, ['globalState', 'protagonist', 'options'])
  assert.deepEqual(receipt.sources.tables.rows, { globalState: 1, protagonist: 1, options: 1 })
  assert.deepEqual(receipt.sources.customTables, { injected: [], rows: {} })
  assert.deepEqual(receipt.sources.characters.matched, ['林默'])
  assert.equal(receipt.sources.characters.total, 2)
  assert.equal(receipt.sources.characters.indexInjected, true)
  assert.equal(receipt.sources.characters.injectedRows, 2)
  assert.deepEqual(receipt.omissions.policy, { consolidatedChronicleRows: 2, disabledTables: [], templateInactiveTables: [] })
  assert.deepEqual(receipt.omissions.budget, { sections: 0, chars: 0 })
  assert.equal(receipt.budget.maxCharsPerSection, 8000)
  assert.equal(receipt.budget.maxSections, 32)
  assert.equal(receipt.budget.maxTotalChars, 256000)
  assert.equal(receipt.budget.usedSections, 1)
  assert.equal(receipt.budget.usedChars, text.length)

  // 指定其它对局读不到这一局的账单；返回的是副本，改它不影响服务内记录。
  host.addGame('other')
  assert.deepEqual((await callHost(host, 'memory-receipts', { gameId: 'other' })).entries, [])
  receipt.sources.chronicle.injected = 999
  const reread = await callHost(host, 'memory-receipts', { gameId: GAME })
  assert.equal(reread.entries[0].sources.chronicle.injected, 1)

  // 新账单追加；limit 只取最近几份。
  await host.turnSectionDef.text({ gameId: GAME, turn: 5, input: '继续' })
  const after = await callHost(host, 'memory-receipts', { gameId: GAME, limit: 50 })
  assert.deepEqual(after.entries.map(entry => entry.turn), [4, 5])
  const latest = await callHost(host, 'memory-receipts', { gameId: GAME, limit: 1 })
  assert.deepEqual(latest.entries.map(entry => entry.turn), [5])
})

test('每轮记忆账单：每局最多保留最近 50 条，服务销毁后清空', async () => {
  const host = createFakeHost()
  for (let turn = 1; turn <= 52; turn += 1) {
    await host.turnSectionDef.text({ gameId: GAME, turn })
  }
  const { entries } = await callHost(host, 'memory-receipts', { gameId: GAME, limit: 100 })
  assert.equal(entries.length, 50)
  assert.equal(entries[0].turn, 3)
  assert.equal(entries.at(-1).turn, 52)
  host.dispose()
  const afterDispose = await callHost(host, 'memory-receipts', { gameId: GAME })
  assert.deepEqual(afterDispose.entries, [])
})

test('记忆策略设置：按局保存，默认经典，非法值拒绝', async () => {
  const host = createFakeHost()
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: false, memoryStrategy: 'classic' })
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' }), { ok: true, memoryStrategy: 'llm' })
  assert.deepEqual(await callHost(host, 'settings', { gameId: GAME }), { autoSummarize: false, memoryStrategy: 'llm' })
  assert.equal(host.gameDataMap.get(GAME).memoryStrategy, 'llm')
  await assert.rejects(callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'bogus' }), /记忆策略无效/)
  assert.equal(host.gameDataMap.get(GAME).memoryStrategy, 'llm')
  await assert.rejects(callHost(host, 'set-memory-strategy', { strategy: 'llm' }), /缺少对局标识/)
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'classic' }), { ok: true, memoryStrategy: 'classic' })
  assert.equal(host.gameDataMap.get(GAME).memoryStrategy, 'classic')
})

test('LLM 逻辑召回：全部纪要候选、只召回选中纪要且不注入大总结；空清单成功、失败回退经典', async () => {
  const host = createFakeHost()
  await callHost(host, 'set-classic-settings', { patch: { recentChronicleRows: 2, historyRounds: 3 } })
  host.addTurn('第二轮正文：茶馆见闻。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '第一条概览' }), fields(2, { summary: '第二条概览' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  host.addTurn('第三轮正文：新线索。', 'v1', '继续')
  host.setRunTask(async input => {
    const result = await input.tools[0].execute(completeSubmission([fields(3, { summary: '第三条概览' })], {
      big_summary: '阶段总结一：前两条已归纳。',
      important_characters: characters(),
    }))
    assert.equal(result.ok, true, JSON.stringify(result))
    return { text: '已提交' }
  })
  await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual((await callHost(host, 'read', { gameId: GAME })).hiddenRowIds, ['AM0001', 'AM0002'])
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' }), { ok: true, memoryStrategy: 'llm' })

  const recallCalls = []
  host.setRunTask(async input => {
    recallCalls.push(input)
    return { text: '<recall>AM0001(茶馆旧事), AM0003(第三条线索)</recall>' }
  })
  const beforeCalls = host.calls.runTask.length
  const text = await host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '我想起茶馆的事', storyTurn: 4 })
  // 32 个分段回调共享一次构建，只调用一次默认模型（不重试、不多次调用）。
  assert.equal(host.calls.runTask.length, beforeCalls + 1)
  assert.equal(recallCalls.length, 1)
  const task = recallCalls[0]
  assert.equal(task.taskName, 'memory-recall-llm')
  assert.equal(task.title, 'LLM 逻辑召回')
  assert.equal(task.turn, 3)
  assert.equal(typeof task.signal?.aborted, 'boolean')
  assert.ok(task.prompt.includes('我想起茶馆的事'))
  assert.ok(task.prompt.includes('AM0001') && task.prompt.includes('AM0002') && task.prompt.includes('AM0003'))
  assert.ok(task.prompt.includes('第一条概览') && task.prompt.includes('第二条概览') && task.prompt.includes('第三条概览'))
  assert.ok(!task.prompt.includes(fields(1).chronicle_text))

  // 已归纳的 AM0001 仍可被 LLM 召回，未被选中的 AM0002 不注入；LLM 策略不注入大总结。
  assert.ok(text.includes('第一条概览'))
  assert.ok(text.includes('第三条概览'))
  assert.ok(!text.includes('第二条概览'))
  assert.ok(!text.includes('<大总结>') && !text.includes('阶段总结一：前两条已归纳。'))
  assert.ok(text.includes('# 全局数据表'))
  let receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 4 && entry.storyTurn === 4)
  assert.equal(receipt.requestedStrategy, 'llm')
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.strategyLabel, 'LLM 逻辑召回')
  assert.equal(receipt.fallback, undefined)
  assert.equal(receipt.llmRecall.status, 'ok')
  assert.equal(receipt.llmRecall.candidateCount, 3)
  assert.ok(receipt.llmRecall.catalogChars > 0)
  assert.equal(typeof receipt.llmRecall.elapsedMs, 'number')
  assert.deepEqual(receipt.llmRecall.selected, [
    { code: 'AM0001', reason: '茶馆旧事' },
    { code: 'AM0003', reason: '第三条线索' },
  ])
  assert.deepEqual(receipt.sources.chronicle, { total: 3, injected: 2, excludedConsolidated: 0 })
  assert.deepEqual(receipt.sources.bigSummaries, { total: 1, injected: 0 })
  assert.equal(receipt.omissions.policy.excludedBigSummaries, 1)

  // 合法空清单成功：不注入纪要，但其它经典来源照常。
  host.setRunTask(async () => ({ text: '<recall></recall>' }))
  const emptyText = await host.turnSectionDef.text({ gameId: GAME, turn: 5, input: '随便聊聊', storyTurn: 5 })
  assert.ok(emptyText.includes('# 全局数据表'))
  assert.ok(!emptyText.includes('第一条概览') && !emptyText.includes('第三条概览'))
  assert.ok(!emptyText.includes('<记忆回溯>') && !emptyText.includes('<大总结>'))
  receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 5 && entry.storyTurn === 5)
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.llmRecall.status, 'ok')
  assert.deepEqual(receipt.llmRecall.selected, [])
  assert.equal(receipt.sources.chronicle.injected, 0)

  // 输出缺标签回退经典完整注入（含大总结与未归纳纪要）。
  host.setRunTask(async () => ({ text: '没有召回标签' }))
  const fallbackText = await host.turnSectionDef.text({ gameId: GAME, turn: 6, input: '旧事', storyTurn: 6 })
  assert.ok(fallbackText.includes('<大总结>') && fallbackText.includes('阶段总结一：前两条已归纳。'))
  assert.ok(fallbackText.includes('第三条概览'))
  assert.ok(!fallbackText.includes('第一条概览'))
  receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 6 && entry.storyTurn === 6)
  assert.equal(receipt.requestedStrategy, 'llm')
  assert.equal(receipt.strategy, 'classic')
  assert.equal(receipt.strategyLabel, '经典表格记忆')
  assert.deepEqual(receipt.fallback, { from: 'llm', to: 'classic', reason: 'missing_recall_tag' })
  assert.equal(receipt.llmRecall.status, 'failed')
  assert.equal(receipt.llmRecall.reason, 'missing_recall_tag')
  assert.equal(receipt.sources.bigSummaries.injected, 1)

  // 模型调用抛错回退经典；已取消的信号不调用模型也回退经典。
  host.setRunTask(async () => { throw new Error('模拟模型故障') })
  const errorText = await host.turnSectionDef.text({ gameId: GAME, turn: 7, input: '旧事二', storyTurn: 7 })
  assert.ok(errorText.includes('<大总结>'))
  receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 7 && entry.storyTurn === 7)
  assert.equal(receipt.fallback.reason, 'model_call_failed')
  assert.equal(receipt.llmRecall.status, 'failed')

  host.setRunTask(async () => ({ text: '<recall>AM0003(不该调用)</recall>' }))
  const beforeAbort = host.calls.runTask.length
  const abortedText = await host.turnSectionDef.text({ gameId: GAME, turn: 8, input: '取消', storyTurn: 8, signal: AbortSignal.abort() })
  assert.equal(host.calls.runTask.length, beforeAbort)
  assert.ok(abortedText.includes('<大总结>'))
  receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 8 && entry.storyTurn === 8)
  assert.equal(receipt.fallback.reason, 'aborted')
})

test('LLM 召回竞态：同轮切换策略丢弃旧计划、重置被拒、dispose 取消在途调用', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' }), { ok: true, memoryStrategy: 'llm' })

  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let pendingInput = null
  host.setRunTask(input => {
    pendingInput = input
    startedResolve()
    return new Promise(() => {})
  })
  const pendingPlan = host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '同轮输入', storyTurn: 3 })
  await started
  assert.equal(pendingInput.signal.aborted, false)
  await assert.rejects(callHost(host, 'reset', { gameId: GAME }), /这一局正在处理纪要，请稍候/)

  // 调用挂起时切回经典：旧控制器被取消，旧计划作废，新请求立即按经典构建且不再调用模型。
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'classic' }), { ok: true, memoryStrategy: 'classic' })
  assert.equal(pendingInput.signal.aborted, true)
  const oldText = await pendingPlan
  assert.equal(oldText, '')
  const beforeClassic = host.calls.runTask.length
  const classicText = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '同轮输入', storyTurn: 3 })
  assert.equal(host.calls.runTask.length, beforeClassic)
  assert.ok(classicText.includes('旧事概要'))

  // dispose 会中止在途调用，旧回调不再返回正文内容，账单保持清空。
  assert.deepEqual(await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' }), { ok: true, memoryStrategy: 'llm' })
  let secondStartedResolve
  const secondStarted = new Promise(resolve => { secondStartedResolve = resolve })
  let secondInput = null
  host.setRunTask(input => {
    secondInput = input
    secondStartedResolve()
    return new Promise(() => {})
  })
  const pendingDispose = host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '销毁中', storyTurn: 4 })
  await secondStarted
  host.dispose()
  assert.equal(secondInput.signal.aborted, true)
  const afterDisposeText = await pendingDispose
  assert.equal(afterDisposeText, '')
  assert.deepEqual((await callHost(host, 'memory-receipts', { gameId: GAME })).entries, [])
})

test('记忆策略读取失败：回退经典并在账单记录原因，恢复后继续 LLM 召回', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' })

  const originalReadGameData = host.tavern.readGameData
  host.tavern.readGameData = async () => { throw new Error('模拟读取对局失败') }
  let failedText = ''
  try {
    failedText = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '读取失败', storyTurn: 3 })
  } finally {
    host.tavern.readGameData = originalReadGameData
  }
  assert.ok(failedText.includes('旧事概要'))
  let receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 3 && entry.storyTurn === 3)
  assert.equal(receipt.requestedStrategy, 'unknown')
  assert.equal(receipt.strategy, 'classic')
  assert.deepEqual(receipt.fallback, { from: 'memory-strategy', to: 'classic', reason: 'strategy_read_failed' })
  assert.equal(receipt.llmRecall, undefined)

  host.setRunTask(async () => ({ text: '<recall>AM0001(旧事)</recall>' }))
  const recoveredText = await host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '恢复', storyTurn: 4 })
  assert.ok(recoveredText.includes('旧事概要'))
  receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.turn === 4 && entry.storyTurn === 4)
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.llmRecall.status, 'ok')
})

async function expectPreRegistrationSwitchCancels(switchFn) {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' })
  const originalGetGameCardId = host.tavern.getGameCardId
  let enteredResolve
  const entered = new Promise(resolve => { enteredResolve = resolve })
  let releaseCardId = null
  host.tavern.getGameCardId = async args => {
    enteredResolve()
    await new Promise(resolve => { releaseCardId = resolve })
    return await originalGetGameCardId.call(host.tavern, args)
  }
  const before = host.calls.runTask.length
  const pending = host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '读取阶段关闭', storyTurn: 3 })
  await entered
  await switchFn(host)
  releaseCardId()
  assert.equal(await pending, '')
  assert.equal(host.calls.runTask.length, before)
}

test('LLM 召回在读取阶段关闭总开关：不再调用默认模型且不注入', async () => {
  await expectPreRegistrationSwitchCancels(host => callHost(host, 'set-compaction-master', { enabled: false }))
})

test('LLM 召回在读取阶段关闭本局开关：不再调用默认模型且不注入', async () => {
  await expectPreRegistrationSwitchCancels(host => callHost(host, 'set-game-compaction', { gameId: GAME, enabled: false }))
})

test('运行门控读取期间关闭总开关：旧门控结果作废且不构建注入计划', async () => {
  const host = createFakeHost()
  host.gameDataMap.set(GAME, { memoryStrategy: 'llm', compactionEnabled: true })
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  const originalReadGameData = host.tavern.readGameData
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let releaseRead = null
  let firstRead = true
  host.tavern.readGameData = async args => {
    if (firstRead) {
      firstRead = false
      startedResolve()
      await new Promise(resolve => { releaseRead = resolve })
    }
    return await originalReadGameData.call(host.tavern, args)
  }
  const pending = host.turnSectionDef.text({ gameId: GAME, turn: 2, input: '读取门控中关闭', storyTurn: 2 })
  await started
  const settings = await callHost(host, 'set-compaction-master', { enabled: false })
  assert.equal(settings.masterEnabled, false)
  releaseRead()
  assert.equal(await pending, '')
  await callHost(host, 'set-compaction-master', { enabled: true })
  assert.deepEqual((await callHost(host, 'memory-receipts', { gameId: GAME })).entries, [])
})

test('LLM 策略在纪要表未启用时跳过模型调用，其它来源照常且账单记录跳过', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' })
  await callHost(host, 'save-template-preset', {
    name: '无纪要模板供 LLM',
    template: { version: 1, sheets: [], removedBuiltins: ['chronicle'] },
    activate: true,
  })
  const before = host.calls.runTask.length
  let recallCalled = false
  host.setRunTask(async () => {
    recallCalled = true
    return { text: '<recall>AM0001(不该调用)</recall>' }
  })
  const text = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '继续', storyTurn: 3 })
  assert.equal(host.calls.runTask.length, before)
  assert.equal(recallCalled, false)
  assert.ok(!text.includes('旧事概要'))
  assert.ok(!text.includes('# 纪要表'))
  assert.ok(text.includes('# 主角信息表'))
  const receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.storyTurn === 3)
  assert.equal(receipt.requestedStrategy, 'llm')
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.fallback, undefined)
  assert.equal(receipt.llmRecall.status, 'ok')
  assert.equal(receipt.llmRecall.reason, 'chronicle_disabled')
  assert.deepEqual(receipt.llmRecall.selected, [])
  assert.equal(receipt.llmRecall.candidateCount, 0)
  assert.equal(receipt.sources.chronicle.injected, 0)
  assert.equal(receipt.sources.bigSummaries.injected, 0)
})

test('LLM 策略在模板读取失败时保守跳过召回、不调用模型，其它来源按默认模板兜底', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' })
  const originalReadPluginData = host.tavern.readPluginData
  host.tavern.readPluginData = async () => { throw new Error('模拟模板读取失败') }
  const before = host.calls.runTask.length
  let recallCalled = false
  host.setRunTask(async () => {
    recallCalled = true
    return { text: '<recall>AM0001(不该调用)</recall>' }
  })
  let text = ''
  try {
    text = await host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '模板失败', storyTurn: 3 })
  } finally {
    host.tavern.readPluginData = originalReadPluginData
  }
  assert.equal(host.calls.runTask.length, before)
  assert.equal(recallCalled, false)
  assert.ok(!text.includes('旧事概要'))
  assert.ok(!text.includes('<记忆回溯>'))
  assert.ok(text.includes('# 主角信息表'))
  const receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.storyTurn === 3)
  assert.equal(receipt.requestedStrategy, 'llm')
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.fallback, undefined)
  assert.equal(receipt.llmRecall.status, 'ok')
  assert.equal(receipt.llmRecall.reason, 'template_read_failed')
  assert.deepEqual(receipt.llmRecall.selected, [])
  assert.equal(receipt.llmRecall.candidateCount, 0)
  assert.equal(receipt.sources.chronicle.injected, 0)
  assert.equal(receipt.sources.bigSummaries.injected, 0)
})

test('LLM 召回与压缩接管互斥：关闭本局开关立即中止在途调用且不注入，重开后恢复', async () => {
  const host = createFakeHost()
  host.addTurn('第二轮正文：茶馆旧事。', 'v1', '进茶馆')
  host.setRunTask(submitRows([fields(1, { summary: '旧事概要' })]))
  await callHost(host, 'summarize', { gameId: GAME })
  await callHost(host, 'set-memory-strategy', { gameId: GAME, strategy: 'llm' })

  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  let pendingInput = null
  host.setRunTask(input => {
    pendingInput = input
    startedResolve()
    return new Promise(() => {})
  })
  const pendingPlan = host.turnSectionDef.text({ gameId: GAME, turn: 3, input: '接管中关闭', storyTurn: 3 })
  await started
  assert.equal(pendingInput.signal.aborted, false)
  const settings = await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: false })
  assert.equal(settings.gameEffective, false)
  assert.equal(pendingInput.signal.aborted, true)
  assert.equal(await pendingPlan, '')

  host.setRunTask(async () => ({ text: '<recall>AM0001(旧事)</recall>' }))
  assert.equal((await callHost(host, 'set-game-compaction', { gameId: GAME, enabled: true })).gameEffective, true)
  const text = await host.turnSectionDef.text({ gameId: GAME, turn: 4, input: '接管恢复', storyTurn: 4 })
  assert.ok(text.includes('旧事概要'))
  const receipt = (await callHost(host, 'memory-receipts', { gameId: GAME })).entries.find(entry => entry.storyTurn === 4)
  assert.equal(receipt.strategy, 'llm')
  assert.equal(receipt.llmRecall.status, 'ok')
})
