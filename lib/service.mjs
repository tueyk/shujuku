// shujuku 宿主侧服务：八张表的整理、编辑、查看、固定经典大总结、历史窗口、按轮保存与下一轮正文注入。
// 只调用 DSH Tavern 公开插件接口（ctx.tavern）；不读写宿主文件或数据目录。
import { createLogger } from './logger.mjs'
import {
  buildManagedGlobalState,
  currentGlobalStateFromHost,
  isManagedGlobalState,
  managedTimeHistoryFromHost,
  normalizeGlobalState,
} from './global-state.mjs'
import {
  addMinutesToStoryTime,
  applyAgesToImportantCharacters,
  applyAgesToProtagonist,
  mergeAgeMetaFromExisting,
  minutesBetweenStoryTimes,
  normalizeManagedElapsed,
  normalizeStoryTime,
  parseManagedElapsedMinutes,
} from './timekeeping.mjs'
import { currentProtagonistFromHost, normalizeProtagonistInfo } from './protagonist.mjs'
import { currentOptionsFromHost, normalizeOptionsInfo } from './options.mjs'
import { currentProtagonistSkillsFromHost, normalizeProtagonistSkills } from './skills.mjs'
import { currentInventoryFromHost, normalizeInventory } from './inventory.mjs'
import { currentQuestsFromHost, normalizeQuests } from './quests.mjs'
import { currentImportantCharactersFromHost, normalizeImportantCharacters } from './characters.mjs'
import { chronicleRecordsFromHost, findHostRecord, packTurnData, unpackTurnData } from './storage.mjs'
import {
  RECORD_VERSION,
  MAX_TURN_RECORD_BYTES,
  SUMMARY_TOOL_NAME,
  applyRowDeleteToRecords,
  applyRowEditToRecords,
  buildDeltaRecord,
  buildSummaryPrompt,
  buildSummaryToolSchema,
  createClearedRecord,
  normalizeNewRows,
  reconstructChronicle,
  recordByteLength,
  validateDeltaData,
} from './chronicle.mjs'
import {
  TOGGLEABLE_TABLE_KEYS,
  buildInjectionChunks,
  injectionSettingsView,
  readDisabledTablesFromPluginData,
  writeDisabledTablesToPluginData,
} from './injection.mjs'
import {
  appendBigSummaryAdditions,
  buildClassicBackfillPrompt,
  classicMemoryFromHost,
  createClassicModeState,
  createClassicState,
  createClearedBigSummaryDelta,
  createBigSummaryDelta,
  hiddenRowsAfterBigSummary,
  nextBigSummaryRowId,
  normalizeBigSummaryDelta,
  normalizeBigSummaryRows,
  normalizeClassicSettings,
  normalizeClassicState,
  normalizeHiddenRowIds,
  parseClassicBigSummaryResponse,
  planClassicBackfill,
  readClassicSettingsFromPluginData,
  validateClassicSettingsPatch,
  writeClassicSettingsToPluginData,
} from './classic.mjs'

export const HANDLER_PREFIX = 'shujuku/'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function mergeCharacterAgeMeta(rawInput, existing) {
  const existingRows = Array.isArray(existing?.rows) ? existing.rows : []
  const byName = new Map(existingRows.map(row => [String(row?.name || '').trim(), row]))
  const mergeRow = row => {
    if (!isPlainObject(row)) return row
    const previous = byName.get(String(row.name || '').trim())
    return previous ? mergeAgeMetaFromExisting(row, previous) : row
  }
  if (Array.isArray(rawInput)) return rawInput.map(mergeRow)
  if (isPlainObject(rawInput) && Array.isArray(rawInput.rows)) return { ...rawInput, rows: rawInput.rows.map(mergeRow) }
  return rawInput
}

function managedEntriesFromHost(hostRecords) {
  const entries = []
  for (const raw of hostRecords) {
    if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
    const tables = unpackTurnData(raw.data)
    if (tables.globalState === undefined) continue
    const state = normalizeGlobalState(tables.globalState)
    if (isManagedGlobalState(state)) entries.push({ raw, tables, state })
  }
  entries.sort((a, b) => a.raw.turn - b.raw.turn)
  return entries
}

function isClearedChronicleTable(table) {
  try {
    return validateDeltaData(table).throughTurn === 0
  } catch {
    return false
  }
}

const FRIENDLY_ERRORS = {
  TAVERN_PLUGIN_STALE_VERSION: '剧情在整理期间发生了变化，请重试。',
  TAVERN_PLUGIN_TURN_UNAVAILABLE: '这一轮剧情已不可用，请刷新后重试。',
  TAVERN_PLUGIN_BUSY: '当前对局正在处理，请稍后再试。',
}

function errorDetail(error) {
  if (!error) return ''
  const parts = []
  if (error.code) parts.push(`code=${error.code}`)
  if (error.message) parts.push(`message=${error.message}`)
  else parts.push(String(error))
  return parts.join('；')
}

function friendlyError(error) {
  const code = error && typeof error === 'object' ? error.code : undefined
  const message = FRIENDLY_ERRORS[code]
  if (message) {
    const wrapped = new Error(message)
    if (code) wrapped.code = code
    return wrapped
  }
  return error instanceof Error ? error : new Error(String(error))
}

export function createChronicleService(tavern, { logger = createLogger(), autoRetryDelayMs = 800 } = {}) {
  const running = new Map()
  const resetting = new Set()
  const autoWake = new Set()
  const autoJobs = new Map()
  const pendingPromptPlans = new Map()
  let pluginDataQueue = Promise.resolve()
  let disposed = false
  const retryDelay = Number.isFinite(autoRetryDelayMs) && autoRetryDelayMs >= 0 ? autoRetryDelayMs : 800
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  // 固定经典模式要求宿主前台压缩关闭，并具备可裁剪正文历史的公开接口；任一不满足整插件不运行。
  async function readHostStatus() {
    if (tavern.capabilities?.contextCompaction !== 1 || typeof tavern.getContextCompaction !== 'function') {
      return { allowed: false, reason: '当前宿主未提供上下文压缩模式查询接口，请更新 DSH Tavern；本插件不运行。' }
    }
    if (tavern.capabilities?.historyWindow !== 1 || typeof tavern.historyWindow !== 'function') {
      return { allowed: false, reason: '当前宿主未提供正文历史窗口接口，请更新 DSH Tavern；本插件不运行。' }
    }
    let policy
    try {
      policy = await tavern.getContextCompaction()
    } catch (error) {
      logger.warn('gate', '无法确认上下文压缩模式，本插件不运行', { detail: errorDetail(error) })
      return { allowed: false, reason: '无法确认 DSH Tavern 的上下文压缩模式，本插件暂不运行。' }
    }
    if (policy?.foreground?.mode !== 'off') {
      return { allowed: false, reason: 'DSH Tavern 的剧情前台压缩模式不是「关闭」，本插件不运行。请先把前台压缩设为关闭。' }
    }
    return { allowed: true, reason: '' }
  }

  async function ensureHostAllowsRun() {
    const status = await readHostStatus()
    if (!status.allowed) {
      const error = new Error(status.reason)
      error.code = 'SHUJUKU_HOST_GATE'
      throw error
    }
    return status
  }

  function supportsTurnDataPage() {
    return tavern.capabilities?.turnDataPage === 1 && typeof tavern.listTurnData === 'function'
  }

  async function readClassicPrefs() {
    if (typeof tavern.readPluginData !== 'function') {
      return { ok: false, reason: '当前宿主未开放全局插件数据读取，无法读取经典记忆窗口设置。' }
    }
    try {
      const root = await tavern.readPluginData()
      return { ok: true, settings: readClassicSettingsFromPluginData(root) }
    } catch (error) {
      logger.warn('settings', '读取经典记忆全局设置失败', { detail: errorDetail(error) })
      return { ok: false, reason: '读取经典记忆窗口设置失败。' }
    }
  }

  async function updatePluginDataRoot(mutate) {
    if (typeof tavern.readPluginData !== 'function'
      || (typeof tavern.updatePluginData !== 'function' && typeof tavern.savePluginData !== 'function')) {
      throw new Error('当前宿主未开放全局插件设置接口，无法保存经典记忆设置。')
    }
    if (typeof tavern.updatePluginData === 'function') {
      let result = null
      await tavern.updatePluginData(current => {
        result = mutate(current)
        return result
      })
      return result
    }
    const run = pluginDataQueue.then(async () => {
      const current = await tavern.readPluginData()
      const next = mutate(current)
      await tavern.savePluginData({ data: next })
      return next
    })
    pluginDataQueue = run.catch(() => {})
    return run
  }

  async function readClassicSettings() {
    try {
      await ensureHostAllowsRun()
      const prefs = await readClassicPrefs()
      if (!prefs.ok) throw new Error(prefs.reason)
      return { ok: true, ...prefs.settings }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '读取经典记忆设置失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setClassicSettings(patch) {
    try {
      await ensureHostAllowsRun()
      const validated = validateClassicSettingsPatch(patch)
      const root = await updatePluginDataRoot(current => writeClassicSettingsToPluginData(current, validated))
      const normalized = normalizeClassicSettings(root?.classicSettings)
      logger.info('settings', '经典记忆设置已保存', { detail: normalized })
      return { ok: true, ...normalized }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存经典记忆设置失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  // 迁移标记随当前可见线的按轮记录保存：旧数据没有标记、无大总结/隐藏状态且溢出时才需补总结。
  function classicMigrationNeededFor(chronicle, prefs) {
    if (!chronicle || chronicle.visibleRows.length <= prefs.recentChronicleRows) return false
    if (chronicle.bigSummaries.length > 0 || chronicle.hiddenRowIds.length > 0) return false
    return chronicle.initialized !== true
  }

  function ensureCapabilities() {
    if (!supportsTurnDataPage()) {
      throw new Error('当前宿主未开放按轮分页数据接口，无法读取或保存纪要。')
    }
    if (typeof tavern.saveTurnData !== 'function') throw new Error('当前宿主未开放按轮数据保存接口。')
    if (typeof tavern.getTurnState !== 'function') throw new Error('当前宿主未开放对局状态读取接口。')
  }

  async function getAnchor(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (typeof tavern.getTurnState !== 'function') throw new Error('当前宿主未开放对局状态读取接口。')
    const state = await tavern.getTurnState({ gameId })
    if (!state || !Number.isSafeInteger(state.turn) || state.turn < 0) throw new Error('无法读取当前对局状态。')
    return state
  }

  // 统一用当前剧情线的最新完成轮作为分页锚点；不自行保存聊天副本。
  async function readRecordsAtAnchor(gameId, anchor) {
    ensureCapabilities()
    if (!Number.isSafeInteger(anchor.turn) || anchor.turn < 1) return []
    if (typeof anchor.textVersion !== 'string' || !anchor.textVersion) {
      throw new Error('当前对局缺少正文版本，无法读取纪要。')
    }
    const records = []
    let cursor
    let pages = 0
    while (true) {
      const page = await tavern.listTurnData({
        gameId,
        turn: anchor.turn,
        textVersion: anchor.textVersion,
        from: 1,
        to: anchor.turn,
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
      })
      const batch = Array.isArray(page?.records) ? page.records : []
      records.push(...batch)
      cursor = page?.nextCursor ?? null
      pages += 1
      if (!cursor) break
      if (pages >= 1000) throw new Error('纪要记录分页过多，已停止读取。')
    }
    return records
  }

  async function loadChronicle(gameId, anchor) {
    const hostRecords = await readRecordsAtAnchor(gameId, anchor)
    const chronicle = reconstructChronicle(chronicleRecordsFromHost(hostRecords))
    const classicMemory = classicMemoryFromHost(hostRecords, chronicle.rows)
    const globalState = currentGlobalStateFromHost(hostRecords)
    const nowTime = globalState?.cur_time || null
    return {
      ...chronicle,
      ...classicMemory,
      hostRecords,
      globalState,
      protagonist: applyAgesToProtagonist(currentProtagonistFromHost(hostRecords), nowTime),
      options: currentOptionsFromHost(hostRecords),
      protagonistSkills: currentProtagonistSkillsFromHost(hostRecords),
      inventory: currentInventoryFromHost(hostRecords),
      quests: currentQuestsFromHost(hostRecords),
      importantCharacters: applyAgesToImportantCharacters(currentImportantCharactersFromHost(hostRecords), nowTime),
      timeHistory: managedTimeHistoryFromHost(hostRecords),
    }
  }

  async function readView(gameId) {
    try {
      const anchor = await getAnchor(gameId)
      const busy = Boolean(anchor.generating || anchor.settling || anchor.busy)
      if (anchor.turn < 1) {
        return { gameId, turn: anchor.turn, textVersion: anchor.textVersion ?? null, rows: [], bigSummaries: [], hiddenRowIds: [], classicMigration: null, coveredThrough: 0, busy, globalState: null, protagonist: null, options: null, protagonistSkills: null, inventory: null, quests: null, importantCharacters: null, timeHistory: [], floors: {}, currentFloor: 0, coveredFloor: 0 }
      }
      const chronicle = await loadChronicle(gameId, anchor)
      const prefsResult = await readClassicPrefs()
      const classicPrefs = prefsResult.ok ? prefsResult.settings : null
      const migrationPlan = classicPrefs && classicMigrationNeededFor(chronicle, classicPrefs)
        ? planClassicBackfill({ rows: chronicle.visibleRows, recentChronicleRows: classicPrefs.recentChronicleRows })
        : null
      const floorMap = await readVisibleFloorMap(gameId, anchor.turn).catch(error => {
        logger.warn('read', '读取可见楼层编号失败，暂不显示楼层', { gameId, detail: errorDetail(error) })
        return new Map()
      })
      const neededTurns = [
        anchor.turn,
        chronicle.coveredThrough,
        chronicle.globalState?.turn,
        chronicle.protagonist?.turn,
        chronicle.options?.turn,
        chronicle.protagonistSkills?.turn,
        chronicle.inventory?.turn,
        chronicle.quests?.turn,
        chronicle.importantCharacters?.turn,
        ...chronicle.timeHistory.map(entry => entry.turn),
      ]
      const floors = {}
      for (const turn of new Set(neededTurns)) {
        const floor = floorMap.get(turn)
        if (Number.isSafeInteger(floor) && floor > 0) floors[String(turn)] = floor
      }
      return {
        gameId,
        turn: anchor.turn,
        textVersion: anchor.textVersion,
        rows: chronicle.rows,
        coveredThrough: chronicle.coveredThrough,
        bigSummaries: chronicle.bigSummaries,
        hiddenRowIds: chronicle.hiddenRowIds,
        classicMigration: classicPrefs && migrationPlan?.needed
          ? {
              needed: true,
              overflowRows: migrationPlan.overflowRows.length,
              batches: migrationPlan.batches.length,
              recentChronicleRows: classicPrefs.recentChronicleRows,
            }
          : null,
        busy,
        globalState: chronicle.globalState,
        protagonist: chronicle.protagonist,
        options: chronicle.options,
        protagonistSkills: chronicle.protagonistSkills,
        inventory: chronicle.inventory,
        quests: chronicle.quests,
        importantCharacters: chronicle.importantCharacters,
        timeHistory: chronicle.timeHistory,
        floors,
        currentFloor: floorMap.get(anchor.turn) ?? 0,
        coveredFloor: chronicle.coveredThrough > 0 ? floorMap.get(chronicle.coveredThrough) ?? 0 : 0,
      }
    } catch (error) {
      logger.error('read', '读取纪要失败', { gameId, detail: errorDetail(error) })
      throw error
    }
  }

  async function readStoryTurns(gameId, fromTurn, toTurn) {
    if (typeof tavern.getHistory !== 'function') throw new Error('当前宿主未开放剧情读取接口。')
    const byTurn = new Map()
    // 宿主轮次编号只增不减：回退、重新生成后的当前剧情线可能是不连续的轮次
    // （例如第 1、2、12 轮），且 getHistory 每次按起始轮号最多覆盖 50 个编号窗口。
    // 所以按编号窗口读完整个范围，只收集实际返回的可见轮次，不要求编号连续。
    let cursor = Math.max(1, fromTurn)
    let pages = 0
    while (cursor <= toTurn) {
      const end = Math.min(toTurn, cursor + 49)
      const chunk = await tavern.getHistory({ gameId, from: cursor, to: end })
      pages += 1
      if (pages > 10000) throw new Error('读取剧情分页过多，已停止。')
      if (!Array.isArray(chunk)) {
        cursor = end + 1
        continue
      }
      for (const item of chunk) {
        if (!item || !Number.isSafeInteger(item.turn)) continue
        if (item.turn < cursor || item.turn > end) continue
        byTurn.set(item.turn, item)
      }
      cursor = end + 1
    }
    const ordered = [...byTurn.values()].sort((a, b) => a.turn - b.turn)
    if (ordered.length === 0) {
      throw new Error(`第 ${fromTurn} 至第 ${toTurn} 轮没有读到可整理的剧情，未写入任何纪要。`)
    }
    const result = []
    for (const item of ordered) {
      const turn = item.turn
      const text = String(item.text ?? item.rawText ?? '').trim()
      if (!text) throw new Error(`第 ${turn} 轮正文为空，未写入任何纪要。`)
      result.push({ turn, input: String(item.input ?? ''), text })
    }
    return result
  }

  // 只供界面显示：按当前剧情线可见的助手正文顺序换算为 1 起楼层号，不暴露宿主内部轮次编号。
  async function readVisibleFloorMap(gameId, maxTurn) {
    if (typeof tavern.getHistory !== 'function' || !Number.isSafeInteger(maxTurn) || maxTurn < 1) return new Map()
    const byTurn = new Map()
    let cursor = 1
    let pages = 0
    while (cursor <= maxTurn) {
      const end = Math.min(maxTurn, cursor + 49)
      const chunk = await tavern.getHistory({ gameId, from: cursor, to: end })
      pages += 1
      if (pages > 10000) throw new Error('读取楼层分页过多，已停止。')
      if (Array.isArray(chunk)) {
        for (const item of chunk) {
          if (!isPlainObject(item)) continue
          const turn = item.turn
          if (!Number.isSafeInteger(turn) || turn < cursor || turn > end || byTurn.has(turn)) continue
          byTurn.set(turn, true)
        }
      }
      cursor = end + 1
    }
    const ordered = [...byTurn.keys()].sort((a, b) => a - b)
    return new Map(ordered.map((turn, index) => [turn, index + 1]))
  }

  async function summarize(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (resetting.has(gameId)) throw new Error('这一局正在重置纪要，请稍候。')
    if (running.has(gameId)) {
      logger.warn('summarize', '这一局已有整理在进行，忽略重复请求', { gameId })
      throw new Error('这一局正在整理纪要，请稍候。')
    }
    const controller = new AbortController()
    running.set(gameId, controller)
    try {
      await ensureHostAllowsRun()
      ensureCapabilities()
      if (typeof tavern.runTask !== 'function') throw new Error('当前宿主未开放后台任务接口，无法整理纪要。')
      const anchor = await getAnchor(gameId)
      if (anchor.generating || anchor.settling || anchor.busy) {
        throw new Error('当前对局正在生成或结算，请稍后再整理纪要。')
      }
      if (anchor.turn < 1) throw new Error('当前对局还没有可以整理的剧情。')

      const chronicle = await loadChronicle(gameId, anchor)
      const prefsResult = await readClassicPrefs()
      if (!prefsResult.ok) throw new Error(prefsResult.reason)
      const classicPrefs = prefsResult.settings
      if (classicMigrationNeededFor(chronicle, classicPrefs)) {
        throw new Error(`当前已有 ${chronicle.visibleRows.length} 条可见纪要超过经典窗口 ${classicPrefs.recentChronicleRows} 条，需先在面板确认补全大总结。`)
      }
      const fromTurn = Math.max(1, chronicle.coveredThrough + 1)
      if (fromTurn > anchor.turn) {
        logger.info('summarize', '没有新的剧情需要整理', {
          gameId,
          detail: { turn: anchor.turn, coveredThrough: chronicle.coveredThrough },
        })
        return { ok: true, added: 0, throughTurn: chronicle.coveredThrough, message: '没有新的剧情需要整理。' }
      }

      const storyTurns = await readStoryTurns(gameId, fromTurn, anchor.turn)
      const prompt = buildSummaryPrompt({
        rows: chronicle.visibleRows,
        bigSummaries: chronicle.bigSummaries,
        recentChronicleRows: classicPrefs.recentChronicleRows,
        storyTurns,
        fromTurn,
        toTurn: anchor.turn,
        globalState: chronicle.globalState,
        protagonist: chronicle.protagonist,
        options: chronicle.options,
        protagonistSkills: chronicle.protagonistSkills,
        inventory: chronicle.inventory,
        quests: chronicle.quests,
        importantCharacters: chronicle.importantCharacters,
      })

      logger.info('summarize', '开始整理纪要', {
        gameId,
        detail: {
          turn: anchor.turn,
          textVersion: anchor.textVersion,
          fromTurn,
          toTurn: anchor.turn,
          existingRows: chronicle.rows.length,
          visibleRows: chronicle.visibleRows.length,
          hiddenRows: chronicle.hiddenRowIds.length,
          bigSummaries: chronicle.bigSummaries.length,
          hasGlobalState: Boolean(chronicle.globalState),
          hasProtagonist: Boolean(chronicle.protagonist),
          hasOptions: Boolean(chronicle.options),
          hasProtagonistSkills: Boolean(chronicle.protagonistSkills),
          hasInventory: Boolean(chronicle.inventory),
          hasQuests: Boolean(chronicle.quests),
          hasImportantCharacters: Boolean(chronicle.importantCharacters),
          storyTurns: storyTurns.length,
          storyChars: storyTurns.reduce((sum, item) => sum + item.input.length + item.text.length, 0),
          promptChars: prompt.length,
        },
      })

      let submittedRows = null
      let submittedGlobalState = null
      let submittedProtagonist = null
      let submittedOptions = null
      let submittedSkills = null
      let submittedInventory = null
      let submittedQuests = null
      let submittedCharacters = null
      let submittedBigSummary = null
      let lastValidationError = ''
      let toolAttempts = 0
      const tool = {
        name: SUMMARY_TOOL_NAME,
        description: '提交本次整理出的纪要行与更新后的全局状态（global_state）。全部合法时返回 ok=true；校验失败时按错误修正后重新调用。',
        parameters: buildSummaryToolSchema(),
        async execute(args) {
          toolAttempts += 1
          try {
            if (submittedRows) throw new Error('本次已经提交过纪要，不能重复提交。')
            const candidateRows = normalizeNewRows(args?.rows)
            const existingGlobal = chronicle.globalState
            const rawGlobal = args?.global_state
            const missingTables = []
            if (existingGlobal === null && (rawGlobal === undefined || rawGlobal === null)) missingTables.push('global_state')
            if (chronicle.protagonist === null && (args?.protagonist === undefined || args?.protagonist === null)) missingTables.push('protagonist')
            if (chronicle.options === null && (args?.options === undefined || args?.options === null)) missingTables.push('options')
            if (chronicle.protagonistSkills === null && (args?.protagonist_skills === undefined || args?.protagonist_skills === null)) missingTables.push('protagonist_skills')
            if (chronicle.inventory === null && (args?.inventory === undefined || args?.inventory === null)) missingTables.push('inventory')
            if (chronicle.quests === null && (args?.quests === undefined || args?.quests === null)) missingTables.push('quests')
            if (chronicle.importantCharacters === null && (args?.important_characters === undefined || args?.important_characters === null)) missingTables.push('important_characters')
            if (missingTables.length > 0) {
              throw new Error(`没有旧表快照时，首次整理必须一次显式提交全部八张表；缺少：${missingTables.join('、')}。没有内容的数组请提交空数组 []，对象字段按各表必填项填写。`)
            }
            const existingManaged = existingGlobal?.time_mode === 'managed'
            let candidateGlobalState = null
            if (rawGlobal === undefined || rawGlobal === null) {
              if (existingManaged) throw new Error('代码计时已启用，global_state 必须提交 current_location 与 elapsed_time。')
            } else if (!isPlainObject(rawGlobal)) {
              throw new Error('全局数据必须是对象。')
            } else if (Object.prototype.hasOwnProperty.call(rawGlobal, 'cur_time')
              || Object.prototype.hasOwnProperty.call(rawGlobal, 'prev_scene_time')) {
              if (existingManaged || rawGlobal.time_mode !== undefined || rawGlobal.baseline_time !== undefined) {
                throw new Error('代码计时只需提交 current_location 与 elapsed_time，不要提交 cur_time 或 prev_scene_time。')
              }
              // 旧版提交格式仍兼容：只有尚未启用代码计时的对局才可写入旧式绝对时间。
              candidateGlobalState = normalizeGlobalState(rawGlobal)
            } else {
              if (!Object.prototype.hasOwnProperty.call(rawGlobal, 'elapsed_time')) {
                throw new Error('经过的时间必须提交 elapsed_time（没有时间流逝写“0分”）。')
              }
              let baseline
              let prevTime
              if (existingManaged) {
                baseline = existingGlobal.baseline_time
                prevTime = existingGlobal.cur_time
                if (rawGlobal.baseline_time !== undefined && rawGlobal.baseline_time !== null
                  && normalizeStoryTime(rawGlobal.baseline_time, '基线时间') !== baseline) {
                  throw new Error('基线时间已固定，不能修改。')
                }
              } else if (existingGlobal) {
                baseline = existingGlobal.cur_time
                prevTime = existingGlobal.cur_time
                if (rawGlobal.baseline_time !== undefined && rawGlobal.baseline_time !== null
                  && normalizeStoryTime(rawGlobal.baseline_time, '基线时间') !== baseline) {
                  throw new Error('已有时间状态，基线时间以当前时间为准，不能修改。')
                }
              } else {
                if (rawGlobal.baseline_time === undefined || rawGlobal.baseline_time === null || rawGlobal.baseline_time === '') {
                  throw new Error('首次建立全局状态必须提交 baseline_time、current_location 与 elapsed_time。')
                }
                baseline = normalizeStoryTime(rawGlobal.baseline_time, '基线时间')
                prevTime = null
              }
              candidateGlobalState = buildManagedGlobalState({
                baseline_time: baseline,
                prev_scene_time: prevTime,
                current_location: rawGlobal.current_location,
                elapsed_time: rawGlobal.elapsed_time,
              })
            }
            const rawProtagonist = args?.protagonist === undefined || args?.protagonist === null
              ? null
              : (isPlainObject(args.protagonist) ? mergeAgeMetaFromExisting(args.protagonist, chronicle.protagonist) : args.protagonist)
            const candidateProtagonistRaw = rawProtagonist === null ? null : normalizeProtagonistInfo(rawProtagonist)
            const candidateOptions = args?.options === undefined || args?.options === null
              ? null
              : normalizeOptionsInfo(args.options)
            const candidateSkills = args?.protagonist_skills === undefined || args?.protagonist_skills === null
              ? null
              : normalizeProtagonistSkills(args.protagonist_skills)
            const candidateInventory = args?.inventory === undefined || args?.inventory === null
              ? null
              : normalizeInventory(args.inventory)
            const candidateQuests = args?.quests === undefined || args?.quests === null
              ? null
              : normalizeQuests(args.quests)
            const candidateCharacters = args?.important_characters === undefined || args?.important_characters === null
              ? null
              : normalizeImportantCharacters(mergeCharacterAgeMeta(args.important_characters, chronicle.importantCharacters))
            const derivedNow = candidateGlobalState?.cur_time ?? existingGlobal?.cur_time ?? null
            const candidateProtagonist = candidateProtagonistRaw
              ? applyAgesToProtagonist(candidateProtagonistRaw, derivedNow)
              : null
            const candidateCharactersWithAges = candidateCharacters
              ? applyAgesToImportantCharacters(candidateCharacters, derivedNow)
              : null
            let candidateBigSummary = null
            const rawBigSummary = args?.big_summary
            if (rawBigSummary !== undefined && rawBigSummary !== null) {
              if (typeof rawBigSummary !== 'string') throw new Error('big_summary 必须是文本。')
              const summaryText = rawBigSummary.trim()
              if (!summaryText) throw new Error('big_summary 不能为空。')
              if (chronicle.visibleRows.length < classicPrefs.recentChronicleRows) {
                throw new Error(`当前可见纪要只有 ${chronicle.visibleRows.length} 条，未达到经典窗口 ${classicPrefs.recentChronicleRows} 条，不能新增大总结。`)
              }
              candidateBigSummary = summaryText
            }
            submittedRows = candidateRows
            submittedGlobalState = candidateGlobalState
            submittedProtagonist = candidateProtagonist
            submittedOptions = candidateOptions
            submittedSkills = candidateSkills
            submittedInventory = candidateInventory
            submittedQuests = candidateQuests
            submittedCharacters = candidateCharactersWithAges
            submittedBigSummary = candidateBigSummary
            logger.info('tool', '工具提交通过', {
              gameId,
              detail: {
                attempt: toolAttempts,
                rows: submittedRows.length,
                firstTimeSpan: submittedRows[0]?.time_span ?? '',
                globalTime: submittedGlobalState?.cur_time ?? '',
                protagonistName: submittedProtagonist?.char_name ?? '',
                optionsCount: submittedOptions ? 4 : 0,
                skillsCount: submittedSkills ? submittedSkills.rows.length : 0,
                inventoryCount: submittedInventory ? submittedInventory.rows.length : 0,
                questsCount: submittedQuests ? submittedQuests.rows.length : 0,
                charactersCount: submittedCharacters ? submittedCharacters.rows.length : 0,
                bigSummary: Boolean(submittedBigSummary),
              },
            })
            return { ok: true, count: submittedRows.length }
          } catch (error) {
            lastValidationError = String(error?.message || error)
            let argsExcerpt = ''
            try { argsExcerpt = JSON.stringify(args ?? null).slice(0, 700) } catch { argsExcerpt = String(args) }
            logger.warn('tool', '工具提交未通过校验', {
              gameId,
              detail: { attempt: toolAttempts, error: lastValidationError, argsExcerpt },
            })
            return { ok: false, error: lastValidationError }
          }
        },
      }

      const startedAt = Date.now()
      logger.info('model', '调用后台模型整理纪要', { gameId, detail: { turn: anchor.turn, promptChars: prompt.length } })
      const taskResult = await tavern.runTask({
        gameId,
        prompt,
        tools: [tool],
        taskName: 'chronicle-summary',
        title: '整理数据',
        turn: anchor.turn,
        signal: controller.signal,
      })
      const replyText = typeof taskResult?.text === 'string' ? taskResult.text : ''
      logger.info('model', '模型调用结束', {
        gameId,
        detail: {
          elapsedMs: Date.now() - startedAt,
          replyChars: replyText.length,
          replyExcerpt: replyText.slice(0, 500),
        },
      })

      if (!submittedRows) {
        throw new Error(lastValidationError
          ? `模型提交的纪要未通过校验：${lastValidationError}`
          : '模型没有提交纪要，本次未写入。')
      }

      const data = buildDeltaRecord({
        existingRows: chronicle.rows,
        newRows: submittedRows,
        throughTurn: anchor.turn,
        nextCode: chronicle.nextCodeNumber,
      })
      validateDeltaData(data)
      // 同一轮若已有全局数据等其它表，保存时合并进信封并保留；只有纪要表时仍写旧格式。
      const anchorHost = findHostRecord(chronicle.hostRecords, anchor.turn, anchor.textVersion)
      const tables = anchorHost ? unpackTurnData(anchorHost.data) : {}
      const nextTables = { ...tables, chronicle: data }
      if (submittedGlobalState) nextTables.globalState = submittedGlobalState
      if (submittedProtagonist) nextTables.protagonist = submittedProtagonist
      if (submittedOptions) nextTables.options = submittedOptions
      if (submittedSkills !== null) nextTables.protagonistSkills = submittedSkills
      if (submittedInventory !== null) nextTables.inventory = submittedInventory
      if (submittedQuests !== null) nextTables.quests = submittedQuests
      if (submittedCharacters !== null) nextTables.importantCharacters = submittedCharacters
      if (submittedBigSummary !== null) {
        const nextSummaryRow = {
          row_id: nextBigSummaryRowId(chronicle.bigSummaries),
          summary_text: submittedBigSummary,
        }
        nextTables.classicSummary = appendBigSummaryAdditions(tables.classicSummary, [nextSummaryRow])
        nextTables.classicState = createClassicState(
          hiddenRowsAfterBigSummary(chronicle.visibleRows, chronicle.hiddenRowIds),
        )
      }
      // 只给从空纪要起步的新局或重置后的线写初始化标记；已有旧纪要的局等真正补总结或转入新局后才算就绪。
      const initializeClassic = chronicle.initialized !== true && chronicle.rows.length === 0
      if (initializeClassic) nextTables.classicMode = createClassicModeState()
      const saveData = packTurnData(nextTables)
      const bytes = recordByteLength(saveData)
      if (bytes > MAX_TURN_RECORD_BYTES) {
        throw new Error('本次整理产生的按轮数据超过宿主单轮 64 KB 存储上限。')
      }

      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('save', '纪要已保存', {
        gameId,
        detail: {
          turn: anchor.turn,
          textVersion: anchor.textVersion,
          added: submittedRows.length,
          codes: data.rows.map(row => row.code_index),
          bytes,
          globalTime: submittedGlobalState?.cur_time ?? null,
          protagonistName: submittedProtagonist?.char_name ?? null,
          optionsCount: submittedOptions ? 4 : 0,
          skillsCount: submittedSkills ? submittedSkills.rows.length : 0,
          inventoryCount: submittedInventory ? submittedInventory.rows.length : 0,
          questsCount: submittedQuests ? submittedQuests.rows.length : 0,
          charactersCount: submittedCharacters ? submittedCharacters.rows.length : 0,
          bigSummaryAdded: submittedBigSummary !== null,
          classicInitialized: initializeClassic,
        },
      })
      return { ok: true, added: submittedRows.length, throughTurn: anchor.turn }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('summarize', '整理失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    } finally {
      if (running.get(gameId) === controller) running.delete(gameId)
    }
  }

  // 旧数据首次进入固定经典模式时，当前可见纪要超过窗口则按上游规则分块补大总结；
  // 只隐藏被补总结归纳的较早溢出纪要，最近窗口内的纪要仍保持可见。
  async function backfillClassicMemory(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (resetting.has(gameId) || running.has(gameId)) throw new Error('这一局正在整理或重置纪要，请稍候。')
    const controller = new AbortController()
    running.set(gameId, controller)
    try {
      await ensureHostAllowsRun()
      ensureCapabilities()
      if (typeof tavern.runTask !== 'function') throw new Error('当前宿主未开放后台任务接口，无法补全大总结。')
      const anchor = await getAnchor(gameId)
      if (anchor.generating || anchor.settling || anchor.busy) {
        throw new Error('当前对局正在生成或结算，请稍后再补全大总结。')
      }
      if (anchor.turn < 1) return { ok: true, generated: 0, hiddenRows: 0, batches: 0 }
      const chronicle = await loadChronicle(gameId, anchor)
      const prefsResult = await readClassicPrefs()
      if (!prefsResult.ok) throw new Error(prefsResult.reason)
      const classicPrefs = prefsResult.settings
      const plan = planClassicBackfill({
        rows: chronicle.visibleRows,
        recentChronicleRows: classicPrefs.recentChronicleRows,
      })
      if (!plan.needed) {
        return { ok: true, generated: 0, hiddenRows: 0, batches: 0 }
      }
      logger.info('classic', '开始分批补全大总结', {
        gameId,
        detail: {
          visibleRows: chronicle.visibleRows.length,
          overflowRows: plan.overflowRows.length,
          recentChronicleRows: classicPrefs.recentChronicleRows,
          batches: plan.batches.length,
        },
      })
      const summaries = []
      for (let index = 0; index < plan.batches.length; index += 1) {
        const prompt = buildClassicBackfillPrompt({
          batchRows: plan.batches[index],
          batchIndex: index,
          totalBatches: plan.batches.length,
        })
        const result = await tavern.runTask({
          gameId,
          prompt,
          taskName: 'classic-backfill',
          title: '补全大总结',
          turn: anchor.turn,
          signal: controller.signal,
        })
        const summaryText = parseClassicBigSummaryResponse(result?.text)
        if (!summaryText) throw new Error('模型返回空大总结内容。')
        summaries.push(summaryText)
      }
      const anchorHost = findHostRecord(chronicle.hostRecords, anchor.turn, anchor.textVersion)
      const tables = anchorHost ? unpackTurnData(anchorHost.data) : {}
      const firstRowId = nextBigSummaryRowId(chronicle.bigSummaries)
      const additions = summaries.map((summaryText, index) => ({
        row_id: firstRowId + index,
        summary_text: summaryText,
      }))
      const nextTables = {
        ...tables,
        classicSummary: appendBigSummaryAdditions(tables.classicSummary, additions),
        classicState: createClassicState(
          hiddenRowsAfterBigSummary(plan.overflowRows, chronicle.hiddenRowIds),
        ),
        classicMode: createClassicModeState(),
      }
      const saveData = packTurnData(nextTables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('补全后的大总结按轮数据超过宿主单轮 64 KB 存储上限，未写入。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('classic', '分批补全大总结完成', {
        gameId,
        detail: {
          generated: summaries.length,
          hiddenRows: plan.overflowRows.length,
          remainingVisible: plan.recentRows.length,
        },
      })
      return {
        ok: true,
        generated: summaries.length,
        hiddenRows: plan.overflowRows.length,
        batches: plan.batches.length,
      }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('classic', '补全大总结失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    } finally {
      if (running.get(gameId) === controller) running.delete(gameId)
    }
  }

  async function updateRow(gameId, codeIndex, patch) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有纪要。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const updated = applyRowEditToRecords(chronicleRecordsFromHost(hostRecords), codeIndex, patch)
      const hostRecord = findHostRecord(hostRecords, updated.record.turn, updated.record.textVersion)
      if (!hostRecord) throw new Error('未找到要保存的纪要记录。')
      const nextTables = { ...unpackTurnData(hostRecord.data), chronicle: updated.data }
      const saveData = packTurnData(nextTables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('修改后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({
          gameId,
          turn: updated.record.turn,
          textVersion: updated.record.textVersion,
          data: saveData,
        })
      } catch (error) {
        throw friendlyError(error)
      }
      const fields = patch && typeof patch === 'object' ? Object.keys(patch) : []
      logger.info('edit', '纪要已保存', { gameId, detail: { codeIndex, fields } })
      return { ok: true, code_index: codeIndex }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('edit', '编辑纪要失败', { gameId, detail: { codeIndex, error: errorDetail(friendly) } })
      throw friendly
    }
  }

  async function deleteRow(gameId, codeIndex) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再删除。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再删除。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有纪要。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const deleted = applyRowDeleteToRecords(chronicleRecordsFromHost(hostRecords), codeIndex)
      const hostRecord = findHostRecord(hostRecords, deleted.record.turn, deleted.record.textVersion)
      if (!hostRecord) throw new Error('未找到要保存的纪要记录。')
      const nextTables = { ...unpackTurnData(hostRecord.data), chronicle: deleted.data }
      const saveData = packTurnData(nextTables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('删除后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({
          gameId,
          turn: deleted.record.turn,
          textVersion: deleted.record.textVersion,
          data: saveData,
        })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('delete', '纪要已删除', {
        gameId,
        detail: {
          codeIndex,
          turn: deleted.record.turn,
          remainingRows: deleted.data.rows.length,
          nextCode: deleted.data.nextCode,
        },
      })
      return { ok: true, code_index: codeIndex }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('delete', '删除纪要失败', { gameId, detail: { codeIndex, error: errorDetail(friendly) } })
      throw friendly
    }
  }

  // 仅清空当前对局、当前剧情线的纪要并把整理进度归零；不碰聊天正文或其它对局/分支。
  // 宿主没有删除按轮数据的接口，逐个用空记录覆盖旧记录（throughTurn = 0，读取时自动忽略）。
  async function reset(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (running.has(gameId) || resetting.has(gameId)) throw new Error('这一局正在处理纪要，请稍候。')
    resetting.add(gameId)
    try {
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.generating || anchor.settling || anchor.busy) {
        throw new Error('当前对局正在生成或结算，请稍后再重置纪要。')
      }
      autoWake.delete(gameId)
      if (anchor.turn < 1) return { ok: true, cleared: 0, clearedRows: 0 }
      const chronicle = await loadChronicle(gameId, anchor)
      const activeRecords = chronicle.records.filter(record => record.data.throughTurn > 0)
      const activeKeys = new Set(activeRecords.map(record => `${record.turn}\u0000${record.textVersion}`))
      // 补总结或 v2 导入可能把经典状态写在最新轮而没有 chronicle 表；这些记录也必须重置。
      const classicOnlyTargets = []
      for (const raw of chronicle.hostRecords) {
        if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
        if (activeKeys.has(`${raw.turn}\u0000${raw.textVersion}`)) continue
        let tables
        try {
          tables = unpackTurnData(raw.data)
        } catch {
          continue
        }
        if (tables.classicSummary === undefined && tables.classicState === undefined) continue
        classicOnlyTargets.push({ raw, tables })
      }
      if (activeRecords.length === 0 && classicOnlyTargets.length === 0) {
        logger.info('reset', '没有可清空的纪要', { gameId })
        return { ok: true, cleared: 0, clearedRows: 0 }
      }
      logger.info('reset', '开始重置本局纪要', {
        gameId,
        detail: {
          turn: anchor.turn,
          textVersion: anchor.textVersion,
          records: activeRecords.length + classicOnlyTargets.length,
          rows: chronicle.rows.length,
          classicOnlyRecords: classicOnlyTargets.length,
        },
      })
      let cleared = 0
      let clearedRows = 0
      for (const record of activeRecords) {
        const hostRecord = findHostRecord(chronicle.hostRecords, record.turn, record.textVersion)
        const nextTables = {
          ...(hostRecord ? unpackTurnData(hostRecord.data) : {}),
          chronicle: createClearedRecord(),
          classicSummary: createClearedBigSummaryDelta(),
          classicState: createClassicState([]),
        }
        const saveData = packTurnData(nextTables)
        try {
          await tavern.saveTurnData({
            gameId,
            turn: record.turn,
            textVersion: record.textVersion,
            data: saveData,
          })
        } catch (error) {
          throw friendlyError(error)
        }
        cleared += 1
        clearedRows += record.data.rows.length
      }
      let clearedClassic = 0
      for (const { raw, tables } of classicOnlyTargets) {
        const nextTables = {
          ...tables,
          classicSummary: createClearedBigSummaryDelta(),
          classicState: createClassicState([]),
        }
        const saveData = packTurnData(nextTables)
        try {
          await tavern.saveTurnData({
            gameId,
            turn: raw.turn,
            textVersion: raw.textVersion,
            data: saveData,
          })
        } catch (error) {
          throw friendlyError(error)
        }
        clearedClassic += 1
      }
      logger.info('reset', '已清空本局纪要', {
        gameId,
        detail: { clearedRecords: cleared, clearedClassicRecords: clearedClassic, clearedRows, turn: anchor.turn },
      })
      return { ok: true, cleared, clearedRows }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('reset', '重置本局纪要失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    } finally {
      resetting.delete(gameId)
    }
  }

  async function resetDatabase(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (running.has(gameId) || resetting.has(gameId)) throw new Error('这一局正在处理纪要，请稍候。')
    resetting.add(gameId)
    try {
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.generating || anchor.settling || anchor.busy) {
        throw new Error('当前对局正在生成或结算，请稍后再重置数据库。')
      }
      autoWake.delete(gameId)
      if (anchor.turn < 1) return { ok: true, cleared: 0, clearedRows: 0 }
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const targets = []
      let clearedRows = 0
      for (const raw of hostRecords) {
        if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
        const tables = unpackTurnData(raw.data)
        const keys = Object.keys(tables).filter(key => tables[key] !== undefined && tables[key] !== null)
        if (keys.length === 0) continue
        let clearedClassic = true
        if (keys.includes('classicSummary')) {
          try {
            const delta = normalizeBigSummaryDelta(tables.classicSummary)
            if (delta.cleared !== true || delta.additions.length > 0) clearedClassic = false
          } catch { clearedClassic = false }
        }
        if (keys.includes('classicState')) {
          try {
            if (normalizeClassicState(tables.classicState).hiddenRowIds.length > 0) clearedClassic = false
          } catch { clearedClassic = false }
        }
        if (keys.every(key => ['chronicle', 'classicSummary', 'classicState'].includes(key))
          && isClearedChronicleTable(tables.chronicle) && clearedClassic) continue
        if (tables.chronicle && Array.isArray(tables.chronicle.rows)) clearedRows += tables.chronicle.rows.length
        targets.push(raw)
      }
      if (targets.length === 0) {
        logger.info('reset', '没有可重置的数据库数据', { gameId })
        return { ok: true, cleared: 0, clearedRows: 0 }
      }
      logger.info('reset', '开始重置本局数据库', {
        gameId,
        detail: { turn: anchor.turn, textVersion: anchor.textVersion, records: targets.length, rows: clearedRows },
      })
      let cleared = 0
      for (const target of targets) {
        const saveData = packTurnData({ chronicle: createClearedRecord() })
        try {
          await tavern.saveTurnData({ gameId, turn: target.turn, textVersion: target.textVersion, data: saveData })
        } catch (error) {
          throw friendlyError(error)
        }
        cleared += 1
      }
      logger.info('reset', '已重置本局数据库', { gameId, detail: { cleared, clearedRows, turn: anchor.turn } })
      return { ok: true, cleared, clearedRows }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('reset', '重置本局数据库失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    } finally {
      resetting.delete(gameId)
    }
  }

  async function updateGlobalState(gameId, patch) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑全局数据。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑全局数据。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('全局数据修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存全局数据的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const current = currentGlobalStateFromHost(hostRecords)
      if (isManagedGlobalState(current)) {
        for (const key of ['time_mode', 'baseline_time', 'cur_time', 'prev_scene_time']) {
          if (Object.prototype.hasOwnProperty.call(patch, key)) {
            throw new Error('代码计时模式下当前时间由上轮时间与经过时间计算，不能直接修改。')
          }
        }
        const normalized = buildManagedGlobalState({
          baseline_time: current.baseline_time,
          prev_scene_time: current.prev_scene_time,
          current_location: Object.prototype.hasOwnProperty.call(patch, 'current_location') ? patch.current_location : current.current_location,
          elapsed_time: Object.prototype.hasOwnProperty.call(patch, 'elapsed_time') ? patch.elapsed_time : current.elapsed_time,
        })
        const hostRecord = findHostRecord(hostRecords, current.turn, current.textVersion)
        if (!hostRecord) throw new Error('未找到当前计时记录。')
        const tables = { ...unpackTurnData(hostRecord.data), globalState: normalized }
        const saveData = packTurnData(tables)
        if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
          throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
        }
        try {
          await tavern.saveTurnData({ gameId, turn: current.turn, textVersion: current.textVersion, data: saveData })
        } catch (error) {
          throw friendlyError(error)
        }
        logger.info('global', '全局数据已保存', {
          gameId,
          detail: { turn: current.turn, current_location: normalized.current_location, cur_time: normalized.cur_time },
        })
        return { ok: true }
      }
      const base = current
        ? {
            current_location: current.current_location,
            cur_time: current.cur_time,
            prev_scene_time: current.prev_scene_time,
            elapsed_time: current.elapsed_time,
          }
        : {}
      const merged = { ...base }
      for (const key of ['current_location', 'cur_time', 'prev_scene_time', 'elapsed_time']) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key]
      }
      const normalized = normalizeGlobalState(merged)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), globalState: normalized }
        : { globalState: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('global', '全局数据已保存', {
        gameId,
        detail: {
          turn: anchor.turn,
          current_location: normalized.current_location,
          cur_time: normalized.cur_time,
        },
      })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('global', '保存全局数据失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateProtagonistState(gameId, patch) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑主角信息。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑主角信息。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('主角信息修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存主角信息的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const current = currentProtagonistFromHost(hostRecords)
      const base = current
        ? {
            char_name: current.char_name,
            gender_age: current.gender_age,
            appearance: current.appearance,
            occupation: current.occupation,
            past_experience: current.past_experience,
            personality: current.personality,
            ...(current.gender !== undefined ? { gender: current.gender } : {}),
            ...(current.age_anchor !== undefined ? { age_anchor: current.age_anchor } : {}),
          }
        : {}
      const merged = { ...base }
      for (const key of ['char_name', 'gender_age', 'gender', 'age_anchor', 'appearance', 'occupation', 'past_experience', 'personality']) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key]
      }
      const normalized = applyAgesToProtagonist(
        normalizeProtagonistInfo(merged),
        currentGlobalStateFromHost(hostRecords)?.cur_time ?? null,
      )
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), protagonist: normalized }
        : { protagonist: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('protagonist', '主角信息已保存', {
        gameId,
        detail: { turn: anchor.turn, char_name: normalized.char_name },
      })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('protagonist', '保存主角信息失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateOptionsState(gameId, patch) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑选项。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑选项。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('选项修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存选项的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const current = currentOptionsFromHost(hostRecords)
      const base = current
        ? { option_1: current.option_1, option_2: current.option_2, option_3: current.option_3, option_4: current.option_4 }
        : {}
      const merged = { ...base }
      for (const key of ['option_1', 'option_2', 'option_3', 'option_4']) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key]
      }
      const normalized = normalizeOptionsInfo(merged)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), options: normalized }
        : { options: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('options', '选项已保存', { gameId, detail: { turn: anchor.turn, option_1: normalized.option_1 } })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('options', '保存选项失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateSkillsState(gameId, rows) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑主角技能。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑主角技能。')
      if (!Array.isArray(rows)) throw new Error('主角技能修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存主角技能的轮次。')
      const normalized = normalizeProtagonistSkills(rows)
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), protagonistSkills: normalized }
        : { protagonistSkills: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('skills', '主角技能已保存', { gameId, detail: { turn: anchor.turn, count: normalized.rows.length } })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('skills', '保存主角技能失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateInventoryState(gameId, rows) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑背包物品。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑背包物品。')
      if (!Array.isArray(rows)) throw new Error('背包物品修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存背包物品的轮次。')
      const normalized = normalizeInventory(rows)
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), inventory: normalized }
        : { inventory: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('inventory', '背包物品已保存', { gameId, detail: { turn: anchor.turn, count: normalized.rows.length } })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('inventory', '保存背包物品失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateQuestsState(gameId, rows) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑任务与事件。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑任务与事件。')
      if (!Array.isArray(rows)) throw new Error('任务与事件修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存任务与事件的轮次。')
      const normalized = normalizeQuests(rows)
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), quests: normalized }
        : { quests: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('quests', '任务与事件已保存', { gameId, detail: { turn: anchor.turn, count: normalized.rows.length } })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('quests', '保存任务与事件失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function updateCharactersState(gameId, rows) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再编辑重要角色。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑重要角色。')
      if (!Array.isArray(rows)) throw new Error('重要角色修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存重要角色的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const normalized = applyAgesToImportantCharacters(
        normalizeImportantCharacters(mergeCharacterAgeMeta(rows, currentImportantCharactersFromHost(hostRecords))),
        currentGlobalStateFromHost(hostRecords)?.cur_time ?? null,
      )
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), importantCharacters: normalized }
        : { importantCharacters: normalized }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('characters', '重要角色已保存', { gameId, detail: { turn: anchor.turn, count: normalized.rows.length } })
      return { ok: true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('characters', '保存重要角色失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function calibrateTimeState(gameId, mode, time) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再校准时间。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再校准时间。')
      if (mode !== 'current' && mode !== 'baseline') throw new Error('校准方式只能是“当前时间”或“基线”。')
      const targetTime = normalizeStoryTime(time, '校准时间')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以校准的计时记录。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const entries = managedEntriesFromHost(hostRecords)
      if (entries.length === 0) throw new Error('当前对局还没有启用代码计时的记录，无法校准时间。')
      const plans = []
      let result
      if (mode === 'baseline') {
        const oldBaseline = entries[0].state.baseline_time
        for (const entry of entries) {
          if (entry.state.baseline_time !== oldBaseline) {
            throw new Error('当前时间线中的计时基线不一致，已停止校准。')
          }
        }
        const delta = minutesBetweenStoryTimes(oldBaseline, targetTime)
        let finalCur = targetTime
        for (const entry of entries) {
          const shiftedPrev = entry.state.prev_scene_time
            ? addMinutesToStoryTime(entry.state.prev_scene_time, delta)
            : null
          const nextState = buildManagedGlobalState({
            baseline_time: targetTime,
            prev_scene_time: shiftedPrev,
            current_location: entry.state.current_location,
            elapsed_time: entry.state.elapsed_time,
          })
          finalCur = nextState.cur_time
          if (JSON.stringify(nextState) !== JSON.stringify(entry.state)) {
            const data = packTurnData({ ...entry.tables, globalState: nextState })
            if (recordByteLength(data) > MAX_TURN_RECORD_BYTES) {
              throw new Error(`第 ${entry.raw.turn} 轮校准后的按轮数据超过宿主单轮 64 KB 存储上限。`)
            }
            plans.push({ raw: entry.raw, data })
          }
        }
        result = {
          ok: true,
          mode,
          baseline_time: targetTime,
          cur_time: finalCur,
          changed: plans.length,
          affectedTurns: plans.map(plan => plan.raw.turn),
        }
      } else {
        const latest = entries[entries.length - 1]
        if (targetTime !== latest.state.cur_time) {
          const elapsedMinutes = parseManagedElapsedMinutes(latest.state.elapsed_time)
          const newPrev = addMinutesToStoryTime(targetTime, -elapsedMinutes)
          if (minutesBetweenStoryTimes(latest.state.baseline_time, newPrev) < 0) {
            throw new Error('校准后的本轮开始时间早于基线，请改用基线校准。')
          }
          const nextState = buildManagedGlobalState({
            baseline_time: latest.state.baseline_time,
            prev_scene_time: newPrev,
            current_location: latest.state.current_location,
            elapsed_time: latest.state.elapsed_time,
          })
          const data = packTurnData({ ...latest.tables, globalState: nextState })
          if (recordByteLength(data) > MAX_TURN_RECORD_BYTES) {
            throw new Error(`第 ${latest.raw.turn} 轮校准后的按轮数据超过宿主单轮 64 KB 存储上限。`)
          }
          if (JSON.stringify(nextState) !== JSON.stringify(latest.state)) {
            plans.push({ raw: latest.raw, data })
          }
        }
        result = {
          ok: true,
          mode,
          baseline_time: latest.state.baseline_time,
          cur_time: targetTime,
          changed: plans.length,
          affectedTurns: plans.map(plan => plan.raw.turn),
        }
      }
      for (const plan of plans) {
        try {
          await tavern.saveTurnData({ gameId, turn: plan.raw.turn, textVersion: plan.raw.textVersion, data: plan.data })
        } catch (error) {
          throw friendlyError(error)
        }
      }
      logger.info('time', mode === 'baseline' ? '计时基线已校准' : '当前时间已校准', {
        gameId,
        detail: { mode, baseline_time: result.baseline_time, cur_time: result.cur_time, affected: result.affectedTurns },
      })
      return result
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('time', '校准时间失败', { gameId, detail: { mode, error: errorDetail(friendly) } })
      throw friendly
    }
  }

  async function updateElapsedState(gameId, entryTurn, elapsedTime) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再修改经过时间。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再修改经过时间。')
      if (!Number.isSafeInteger(entryTurn) || entryTurn < 1) throw new Error('要修改的轮次无效。')
      const newElapsed = normalizeManagedElapsed(elapsedTime)
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以修改的计时记录。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const entries = []
      for (const raw of hostRecords) {
        if (!isPlainObject(raw) || !Number.isSafeInteger(raw.turn) || raw.turn < 1) continue
        const tables = unpackTurnData(raw.data)
        if (tables.globalState === undefined) continue
        const state = normalizeGlobalState(tables.globalState)
        if (isManagedGlobalState(state)) entries.push({ raw, tables, state })
      }
      entries.sort((a, b) => a.raw.turn - b.raw.turn)
      const targetIndex = entries.findIndex(entry => entry.raw.turn === entryTurn)
      if (targetIndex < 0) throw new Error(`第 ${entryTurn} 轮没有可修改的代码计时记录。`)
      const baseline = entries[targetIndex].state.baseline_time
      const plans = []
      let finalCurTime = entries[targetIndex].state.cur_time
      let previousCurTime = null
      for (let i = targetIndex; i < entries.length; i += 1) {
        const entry = entries[i]
        const isTarget = i === targetIndex
        if (!isTarget && entry.state.baseline_time !== baseline) {
          throw new Error('当前时间线中的计时基线不一致，已停止重算。')
        }
        const nextState = buildManagedGlobalState({
          baseline_time: baseline,
          prev_scene_time: isTarget ? entry.state.prev_scene_time : previousCurTime,
          current_location: entry.state.current_location,
          elapsed_time: isTarget ? newElapsed : entry.state.elapsed_time,
        })
        previousCurTime = nextState.cur_time
        finalCurTime = nextState.cur_time
        if (JSON.stringify(nextState) !== JSON.stringify(entry.state)) {
          const data = packTurnData({ ...entry.tables, globalState: nextState })
          if (recordByteLength(data) > MAX_TURN_RECORD_BYTES) {
            throw new Error(`第 ${entry.raw.turn} 轮重算后的按轮数据超过宿主单轮 64 KB 存储上限。`)
          }
          plans.push({ raw: entry.raw, data })
        }
      }
      const affectedTurns = plans.map(plan => plan.raw.turn)
      for (const plan of plans) {
        try {
          await tavern.saveTurnData({ gameId, turn: plan.raw.turn, textVersion: plan.raw.textVersion, data: plan.data })
        } catch (error) {
          throw friendlyError(error)
        }
      }
      logger.info('time', '经过时间已修改', {
        gameId,
        detail: { entryTurn, elapsed_time: newElapsed, affected: affectedTurns, cur_time: finalCurTime },
      })
      return { ok: true, entryTurn, elapsed_time: newElapsed, changed: affectedTurns.length, affectedTurns, cur_time: finalCurTime }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('time', '修改经过时间失败', { gameId, detail: { entryTurn, error: errorDetail(friendly) } })
      throw friendly
    }
  }

  async function restoreTablesState(gameId, exported) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再导入表格。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再导入表格。')
      if (!exported || typeof exported !== 'object' || Array.isArray(exported)) throw new Error('导入数据无效。')
      const exportVersion = exported.version
      if (exported.schema !== 'shujuku-data-export' || (exportVersion !== 1 && exportVersion !== 2)) {
        throw new Error('导入数据格式不受支持。')
      }
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存表格的轮次。')
      const restored = {}
      if (exported.globalState != null) restored.globalState = normalizeGlobalState(exported.globalState)
      if (exported.protagonist != null) restored.protagonist = normalizeProtagonistInfo(exported.protagonist)
      if (exported.options != null) restored.options = normalizeOptionsInfo(exported.options)
      if (exported.protagonistSkills != null) restored.protagonistSkills = normalizeProtagonistSkills(exported.protagonistSkills)
      if (exported.inventory != null) restored.inventory = normalizeInventory(exported.inventory)
      if (exported.quests != null) restored.quests = normalizeQuests(exported.quests)
      if (exported.importantCharacters != null) restored.importantCharacters = normalizeImportantCharacters(exported.importantCharacters)
      const restoredKeys = Object.keys(restored)
      let classicTables = null
      if (exportVersion === 2) {
        if (!Array.isArray(exported.bigSummaries) || !Array.isArray(exported.hiddenRowIds)) {
          throw new Error('导入数据缺少大总结或隐藏纪要状态。')
        }
        const summaryRows = normalizeBigSummaryRows(exported.bigSummaries)
        const hiddenRowIds = normalizeHiddenRowIds(exported.hiddenRowIds)
        classicTables = {
          classicSummary: createBigSummaryDelta(summaryRows, { cleared: true }),
          classicState: createClassicState(hiddenRowIds),
          classicMode: createClassicModeState(),
        }
      }
      if (restoredKeys.length === 0 && classicTables === null) throw new Error('导入数据中没有可恢复的表格快照。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = {
        ...(hostRecord ? unpackTurnData(hostRecord.data) : {}),
        ...restored,
        ...(classicTables ?? {}),
      }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('import', '表格数据已恢复', {
        gameId,
        detail: {
          turn: anchor.turn,
          tables: restoredKeys,
          ...(classicTables ? { classicMemory: true } : {}),
        },
      })
      return {
        ok: true,
        restored: restoredKeys.length,
        ...(classicTables ? { classicRestored: true } : {}),
      }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('import', '恢复表格数据失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function readSettings(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (typeof tavern.readGameData !== 'function') return { autoSummarize: false }
    try {
      const data = await tavern.readGameData({ gameId })
      return { autoSummarize: data?.autoSummarize === true }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '读取设置失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setAutoSummarize(gameId, enabled) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (typeof enabled !== 'boolean') throw new Error('自动整理开关必须是布尔值。')
      if (typeof tavern.readGameData !== 'function' || typeof tavern.saveGameData !== 'function') {
        throw new Error('当前宿主未开放整局数据接口，无法保存自动整理设置。')
      }
      const current = await tavern.readGameData({ gameId })
      const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
      await tavern.saveGameData({ gameId, data: { ...base, autoSummarize: enabled } })
      if (!enabled) autoWake.delete(gameId)
      logger.info('settings', enabled ? '已开启自动整理' : '已关闭自动整理', { gameId })
      if (enabled) {
        // 开启时若当前剧情线已有写完的非开场白剧情且对局空闲，立即补整理当前未整理部分；
        // 只有开场白、或正在生成/结算时先不调用模型，等待下一次回合结束通知。
        try {
          const anchor = await getAnchor(gameId)
          if (anchor.turn >= 1 && !anchor.greeting && !anchor.generating && !anchor.settling && !anchor.busy) {
            logger.info('auto', '开启自动整理后补整理现有剧情', { gameId, detail: { turn: anchor.turn } })
            void triggerAutoSummary(gameId)
          }
        } catch (error) {
          logger.warn('auto', '开启后检查现有剧情失败，未立即补整理', { gameId, detail: errorDetail(error) })
        }
      }
      return { ok: true, autoSummarize: enabled }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存自动整理设置失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  function canResolveInjectionSettings() {
    return typeof tavern.getGameCardId === 'function' && typeof tavern.readPluginData === 'function'
  }

  function canSaveInjectionSettings() {
    return canResolveInjectionSettings()
      && (typeof tavern.updatePluginData === 'function' || typeof tavern.savePluginData === 'function')
  }

  async function readInjectionSettings(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (!canSaveInjectionSettings()) {
      return injectionSettingsView([], { available: false, reason: '当前环境不支持按人物卡保存设置，保持全部注入。' })
    }
    let cardId
    try {
      cardId = await tavern.getGameCardId({ gameId })
    } catch (error) {
      logger.warn('settings', '读取人物卡标识失败，保持全部注入', { gameId, detail: errorDetail(error) })
      return injectionSettingsView([], { available: false, reason: '无法读取人物卡信息，保持全部注入。' })
    }
    if (typeof cardId !== 'string' || !cardId) {
      return injectionSettingsView([], { available: false, reason: '当前对局未绑定人物卡，保持全部注入。' })
    }
    try {
      const root = await tavern.readPluginData()
      return injectionSettingsView(readDisabledTablesFromPluginData(root, cardId), { available: true })
    } catch (error) {
      logger.warn('settings', '读取数据注入设置失败，保持全部注入', { gameId, detail: errorDetail(error) })
      return injectionSettingsView([], { available: false, reason: '读取注入设置失败，保持全部注入。' })
    }
  }

  async function updateDisabledTablesForCard(cardId, update) {
    const mutate = current => {
      const previous = readDisabledTablesFromPluginData(current, cardId)
      const next = update(previous)
      return writeDisabledTablesToPluginData(current, cardId, next)
    }
    if (typeof tavern.updatePluginData === 'function') {
      await tavern.updatePluginData(mutate)
      return
    }
    const run = pluginDataQueue.then(async () => {
      const current = await tavern.readPluginData()
      const next = mutate(current)
      await tavern.savePluginData({ data: next })
    })
    pluginDataQueue = run.catch(() => {})
    await run
  }

  async function setInjectionEnabled(gameId, tableKey, enabled) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (typeof enabled !== 'boolean') throw new Error('注入开关必须是布尔值。')
      if (tableKey === 'chronicle') {
        if (enabled) return { ok: true, table: 'chronicle', inject: true }
        throw new Error('纪要表固定注入，不能关闭。')
      }
      if (!TOGGLEABLE_TABLE_KEYS.includes(tableKey)) throw new Error('要设置的数据表无效。')
      if (!canSaveInjectionSettings()) throw new Error('当前宿主不支持按人物卡保存注入设置。')
      let cardId
      try {
        cardId = await tavern.getGameCardId({ gameId })
      } catch (error) {
        throw friendlyError(error)
      }
      if (typeof cardId !== 'string' || !cardId) throw new Error('当前对局未绑定人物卡，无法保存注入设置。')
      await updateDisabledTablesForCard(cardId, previous => (
        enabled ? previous.filter(key => key !== tableKey) : [...previous, tableKey]
      ))
      logger.info('settings', '数据注入设置已保存', { gameId, detail: { table: tableKey, inject: enabled } })
      return { ok: true, table: tableKey, inject: enabled }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存数据注入设置失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function triggerAutoSummary(gameId) {
    if (disposed) return
    autoWake.add(gameId)
    let job = autoJobs.get(gameId)
    if (!job) {
      job = runAutoLoop(gameId)
        .catch(error => {
          logger.error('auto', '自动整理任务异常', { gameId, detail: errorDetail(error) })
        })
        .finally(() => {
          if (autoJobs.get(gameId) === job) {
            autoJobs.delete(gameId)
            if (!disposed && autoWake.has(gameId)) void triggerAutoSummary(gameId)
          }
        })
      autoJobs.set(gameId, job)
    }
    return job
  }

  // 每局同一时间只有一个自动整理任务；期间又结束的新回合只置位唤醒标记，
  // 当前这轮整理完后再按最新锚点整理新增部分，不丢后面的回合。
  async function runAutoLoop(gameId) {
    while (!disposed && autoWake.has(gameId)) {
      autoWake.delete(gameId)
      let enabled = false
      try {
        enabled = (await readSettings(gameId)).autoSummarize
      } catch (error) {
        logger.warn('auto', '读取自动整理设置失败，停止自动整理', { gameId, detail: errorDetail(error) })
        break
      }
      if (!enabled) break
      if (running.has(gameId) || resetting.has(gameId)) {
        autoWake.add(gameId)
        await sleep(retryDelay)
        continue
      }
      try {
        const result = await summarize(gameId)
        if (result?.added > 0) {
          logger.info('auto', '自动整理完成', {
            gameId,
            detail: { added: result.added, throughTurn: result.throughTurn },
          })
        }
      } catch (error) {
        logger.warn('auto', '自动整理未完成', { gameId, detail: errorDetail(error) })
        if (running.has(gameId) || resetting.has(gameId)) {
          autoWake.add(gameId)
          await sleep(retryDelay)
        }
      }
    }
  }

  async function handleTurnSettled(info) {
    if (disposed) return
    const gameId = info?.gameId
    if (typeof gameId !== 'string' || !gameId) return
    if (info?.greeting === true) return
    const hostStatus = await readHostStatus()
    if (!hostStatus.allowed) return
    let enabled = false
    try {
      enabled = (await readSettings(gameId)).autoSummarize
    } catch (error) {
      logger.warn('auto', '读取自动整理设置失败，跳过自动整理', { gameId, detail: errorDetail(error) })
      return
    }
    if (!enabled) return
    logger.info('auto', '回合已结束，安排自动整理', {
      gameId,
      detail: { turn: info?.turn ?? null, textVersion: info?.textVersion ?? null },
    })
    await triggerAutoSummary(gameId)
  }

  async function readDisabledTablesForInjection(gameId) {
    if (!canResolveInjectionSettings()) return []
    try {
      const cardId = await tavern.getGameCardId({ gameId })
      if (typeof cardId !== 'string' || !cardId) return []
      const root = await tavern.readPluginData()
      return readDisabledTablesFromPluginData(root, cardId)
    } catch (error) {
      logger.warn('inject', '读取数据注入设置失败，按全部注入处理', { gameId, detail: errorDetail(error) })
      return []
    }
  }

  // 关键词匹配文本：玩家本轮输入 + 最近两轮可见正文与输入。
  async function readRecentScanText(gameId, anchor, input) {
    const parts = []
    if (typeof input === 'string' && input) parts.push(input)
    if (typeof tavern.getHistory !== 'function' || !Number.isSafeInteger(anchor?.turn) || anchor.turn < 1) return parts.join('\n')
    try {
      const from = Math.max(1, anchor.turn - 1)
      const chunk = await tavern.getHistory({ gameId, from, to: anchor.turn })
      for (const item of Array.isArray(chunk) ? chunk : []) {
        if (!item || !Number.isSafeInteger(item.turn) || item.turn < from || item.turn > anchor.turn) continue
        if (typeof item.input === 'string' && item.input) parts.push(item.input)
        const text = String(item.text ?? item.rawText ?? '')
        if (text) parts.push(text)
      }
    } catch (error) {
      logger.warn('inject', '读取最近剧情用于关键词匹配失败，仅匹配本轮输入', { gameId, detail: errorDetail(error) })
    }
    return parts.join('\n')
  }

  async function buildPromptChunks(gameId, context = {}) {
    const anchor = await getAnchor(gameId)
    if (anchor.turn < 1) return []
    const chronicle = await loadChronicle(gameId, anchor)
    const disabled = await readDisabledTablesForInjection(gameId)
    const scanText = await readRecentScanText(gameId, anchor, context.input)
    const snapshot = {
      ...chronicle,
      chronicle: { rows: chronicle.visibleRows },
      hiddenRowIds: chronicle.hiddenRowIds,
      bigSummaries: chronicle.bigSummaries,
    }
    const chunks = buildInjectionChunks({ snapshot, disabled, scanText })
    if (chunks.length > 0) {
      logger.info('inject', '注入数据库内容', {
        gameId,
        detail: {
          turn: anchor.turn,
          rows: chronicle.rows.length,
          visibleRows: chronicle.visibleRows.length,
          hiddenRows: chronicle.hiddenRowIds.length,
          bigSummaries: chronicle.bigSummaries.length,
          characters: chronicle.importantCharacters?.rows.length ?? 0,
          disabled,
          chunks: chunks.length,
          chars: chunks.reduce((sum, chunk) => sum + chunk.length, 0),
        },
      })
    }
    return chunks
  }

  function promptPlanKey(gameId, context = {}) {
    try {
      return JSON.stringify([gameId, context.turn ?? null, context.storyTurn ?? null, typeof context.input === 'string' ? context.input : ''])
    } catch {
      return String(gameId)
    }
  }

  // 同一轮请求会并发调用多个分段回调：共用一次读取与渲染，避免重复分页读宿主数据。
  function getPromptPlanPromise(gameId, context) {
    const key = promptPlanKey(gameId, context)
    const existing = pendingPromptPlans.get(key)
    if (existing) return existing
    const promise = buildPromptChunks(gameId, context).finally(() => {
      if (pendingPromptPlans.get(key) === promise) pendingPromptPlans.delete(key)
    })
    pendingPromptPlans.set(key, promise)
    return promise
  }

  // 每轮准备正文请求时按段调用：读当前可见剧情线，按表级开关与关键词渲染注入段。
  async function renderPromptSection(gameId, context = {}) {
    const hostStatus = await readHostStatus()
    if (!hostStatus.allowed) return ''
    if (!supportsTurnDataPage() || typeof tavern.getTurnState !== 'function') return ''
    if (typeof gameId !== 'string' || !gameId) return ''
    const chunkIndex = Number.isSafeInteger(context.chunkIndex) && context.chunkIndex >= 0 ? context.chunkIndex : 0
    try {
      const chunks = await getPromptPlanPromise(gameId, context)
      return chunks[chunkIndex] ?? ''
    } catch (error) {
      // 注入失败不应影响正文生成；宿主会跳过空段落，这里留下日志便于排查。
      logger.warn('inject', '注入数据库内容失败，本轮不注入', { gameId, detail: errorDetail(error) })
      return ''
    }
  }

  // 宿主 historyWindow 的解析函数：返回插件全局保存的未压缩正文窗口轮数。
  // 运行门控不满足时返回 null（不限制），宿主按不限制兜底；此时插件其余功能也不会运行。
  async function resolveHistoryWindow(context = {}) {
    const hostStatus = await readHostStatus()
    if (!hostStatus.allowed) return null
    try {
      context?.signal?.throwIfAborted?.()
    } catch {
      return null
    }
    const prefs = await readClassicPrefs()
    return prefs.ok ? prefs.settings.historyRounds : null
  }

  function readLogs({ limit = 100 } = {}) {
    const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 100
    return { entries: logger.entries({ limit: safeLimit }) }
  }

  function dispose() {
    disposed = true
    autoWake.clear()
    for (const controller of running.values()) {
      try { controller.abort() } catch { /* ignore */ }
    }
    running.clear()
    resetting.clear()
  }

  return {
    readHostStatus,
    readView,
    summarize,
    backfillClassicMemory,
    updateRow,
    deleteRow,
    reset,
    resetDatabase,
    updateGlobalState,
    updateProtagonistState,
    updateOptionsState,
    updateSkillsState,
    updateInventoryState,
    updateQuestsState,
    updateCharactersState,
    calibrateTimeState,
    updateElapsedState,
    restoreTablesState,
    readSettings,
    setAutoSummarize,
    readClassicSettings,
    setClassicSettings,
    readInjectionSettings,
    setInjectionEnabled,
    handleTurnSettled,
    renderPromptSection,
    resolveHistoryWindow,
    readLogs,
    dispose,
    isBusy: gameId => running.has(gameId) || resetting.has(gameId),
  }
}

export { RECORD_VERSION }
