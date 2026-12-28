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
import {
  COMPACTION_CONTROL_KEY,
  COMPACTION_ENABLED_KEY,
  defaultGameCompactionEnabled,
  disableMasterCompaction,
  effectiveGameCompactionEnabled,
  enableMasterCompaction,
  gameCompactionSetting,
  normalizeCompactionControl,
} from './compaction.mjs'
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
  injectionSettingsView,
  readDisabledTablesFromPluginData,
  writeDisabledTablesToPluginData,
} from './injection.mjs'
import { buildMemoryView } from './memory/view.mjs'
import {
  LLM_RECALL_DEFAULT_LIMIT,
  LLM_RECALL_TIMEOUT_MS,
  buildRecallPrompt,
  parseRecallResponse,
} from './memory/llm-recall.mjs'
import { normalizeMemoryStrategyId } from './memory/strategy.mjs'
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
import {
  BUILTIN_BY_KEY,
  BUILTIN_SHEETS,
  CUSTOM_TABLES_KEY,
  DEFAULT_TEMPLATE_NAME,
  ROW_ID_FIELD,
  UPDATE_META_KEY,
  applyLocksToTables,
  computeDueSheets,
  customSheets,
  defaultTemplate,
  globalTemplateFromLibrary,
  hasAnyLock,
  initialCustomTables,
  isBuiltinSheetActive,
  makeCustomRowId,
  migrateTablesForTemplate,
  normalizeCustomRows,
  normalizeLocks,
  normalizeManualSelection,
  normalizeSheetUpdate,
  normalizeTemplate,
  normalizeUpdateSettings,
  readTemplateLibraryFromPluginData,
  readTemplateSelection,
  resolveTemplateForGame,
  templateSheetColumns,
  validateUpdateSettingsPatch,
  writeTemplateLibraryToPluginData,
} from './templates.mjs'
import { collectExtraColumns, visibleColumnKeys } from './columns.mjs'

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

const GLOBAL_CANONICAL_KEYS = new Set(['time_mode', 'baseline_time', 'current_location', 'cur_time', 'prev_scene_time', 'elapsed_time'])

function builtinColumnsFor(template, sheetKey) {
  return templateSheetColumns(template, sheetKey)
}

// 模板未展示的系统字段由旧快照补齐，保持内部记录完整；新内容和模板列以外的字段不进入公开视图。
function prefillHiddenObject(raw, existing, sheetKey, columns) {
  if (!isPlainObject(raw)) return raw
  const visible = visibleColumnKeys(columns)
  if (!visible) return raw
  const out = { ...raw }
  for (const key of (BUILTIN_BY_KEY[sheetKey]?.fields || [])) {
    if (visible.has(key)) continue
    if (out[key] !== undefined && out[key] !== null && out[key] !== '') continue
    const old = existing?.[key]
    if (old !== undefined && old !== null) out[key] = typeof old === 'object' ? structuredClone(old) : old
  }
  return out
}

function prefillHiddenRows(raw, existingRows, sheetKey, columns) {
  const visible = visibleColumnKeys(columns)
  if (!visible) return raw
  const def = BUILTIN_BY_KEY[sheetKey]
  const list = Array.isArray(raw) ? raw : (isPlainObject(raw) && Array.isArray(raw.rows) ? raw.rows : null)
  if (!list) return raw
  const oldRows = Array.isArray(existingRows) ? existingRows : []
  const identityVisible = Boolean(def?.identity && visible.has(def.identity))
  const oldById = identityVisible ? new Map(oldRows.map(row => [row?.[def.identity], row])) : null
  const mapped = list.map((row, index) => {
    if (!isPlainObject(row)) return row
    const out = { ...row }
    const old = (oldById && oldById.get(row[def.identity])) || oldRows[index]
    for (const key of (def?.fields || [])) {
      if (visible.has(key)) continue
      if (out[key] !== undefined && out[key] !== null && out[key] !== '') continue
      if (old && old[key] !== undefined && old[key] !== null) out[key] = typeof old[key] === 'object' ? structuredClone(old[key]) : old[key]
    }
    return out
  })
  return Array.isArray(raw) ? mapped : { ...raw, rows: mapped }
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
  const memoryReceipts = new Map()
  const gameDataQueues = new Map()
  const strategyEpochs = new Map()
  const activeLlmRecalls = new Map()
  const MEMORY_RECEIPT_LIMIT = 50
  const MEMORY_RECEIPT_MAX_GAMES = 200
  let pluginDataQueue = Promise.resolve()
  let compactionControlCache = null
  let compactionControlLoading = null
  const gameCompactionExplicitCache = new Map()
  const gameCompactionExplicitLoading = new Map()
  const gameCreatedAtCache = new Map()
  let gameCatalogLoading = null
  const gameLookupCooldowns = new Map()
  const GAME_LOOKUP_COOLDOWN_MS = 2000
  const GAME_LOOKUP_RESOLVE_WAIT_MS = 250
  const monotonicNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now())
  let disposed = false
  let globalGateEpoch = 0
  const retryDelay = Number.isFinite(autoRetryDelayMs) && autoRetryDelayMs >= 0 ? autoRetryDelayMs : 800
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  function compactionStoppedError(subject) {
    const error = new Error(`本次${subject}已中止，结果未保存。`)
    error.code = 'SHUJUKU_COMPACTION_STOPPED'
    return error
  }

  function throwIfCompactionStopped(controller, subject) {
    if (controller.signal.aborted) throw compactionStoppedError(subject)
  }

  function abortRunningCompaction(gameId) {
    const controller = running.get(gameId)
    if (controller) {
      try { controller.abort() } catch { /* ignore */ }
    }
    autoWake.delete(gameId)
    // 关闭本局接管时，在途的 LLM 召回与旧的本轮注入计划同样作废。
    bumpStrategyEpoch(gameId)
  }

  function abortAllCompactions() {
    autoWake.clear()
    for (const controller of running.values()) {
      try { controller.abort() } catch { /* ignore */ }
    }
    // 总开关关闭时，有些本轮计划可能还在读取剧情、尚未注册召回控制器；全局代次让它们一并作废。
    globalGateEpoch += 1
    pendingPromptPlans.clear()
    for (const gameId of [...activeLlmRecalls.keys()]) bumpStrategyEpoch(gameId)
  }

  async function readGameDataRaw(gameId) {
    if (typeof tavern.readGameData !== 'function') return {}
    const data = await tavern.readGameData({ gameId })
    return isPlainObject(data) ? data : {}
  }

  function strategyEpochFor(gameId) {
    return strategyEpochs.get(gameId) ?? 0
  }

  function hasActiveLlmRecall(gameId) {
    return (activeLlmRecalls.get(gameId)?.size ?? 0) > 0
  }

  function registerLlmRecall(gameId, controller) {
    let set = activeLlmRecalls.get(gameId)
    if (!set) {
      set = new Set()
      activeLlmRecalls.set(gameId, set)
    }
    set.add(controller)
  }

  function unregisterLlmRecall(gameId, controller) {
    const set = activeLlmRecalls.get(gameId)
    if (!set) return
    set.delete(controller)
    if (set.size === 0) activeLlmRecalls.delete(gameId)
  }

  function abortLlmRecallsForGame(gameId, code = 'aborted') {
    const set = activeLlmRecalls.get(gameId)
    if (!set) return
    for (const controller of [...set]) {
      try {
        controller.abort(Object.assign(new Error('LLM 逻辑召回已取消'), { code }))
      } catch { /* ignore */ }
    }
  }

  function invalidatePromptPlans(gameId) {
    const prefix = `[${JSON.stringify(gameId)},`
    for (const key of [...pendingPromptPlans.keys()]) {
      if (key.startsWith(prefix)) pendingPromptPlans.delete(key)
    }
  }

  function bumpStrategyEpoch(gameId) {
    strategyEpochs.set(gameId, strategyEpochFor(gameId) + 1)
    invalidatePromptPlans(gameId)
    abortLlmRecallsForGame(gameId)
  }

  function enqueueGameDataWrite(gameId, task) {
    const previous = gameDataQueues.get(gameId) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(task)
    gameDataQueues.set(gameId, run)
    const cleanup = () => {
      if (gameDataQueues.get(gameId) === run) gameDataQueues.delete(gameId)
    }
    run.then(cleanup, cleanup)
    return run
  }

  async function saveGameDataMerged(gameId, patch) {
    if (typeof tavern.readGameData !== 'function' || typeof tavern.saveGameData !== 'function') {
      throw new Error('当前宿主未开放整局数据接口，无法保存对局设置。')
    }
    return enqueueGameDataWrite(gameId, async () => {
      const current = await readGameDataRaw(gameId)
      await tavern.saveGameData({ gameId, data: { ...current, ...patch } })
      return { ...current, ...patch }
    })
  }

  async function readPluginRoot() {
    if (typeof tavern.readPluginData !== 'function') throw new Error('当前宿主未开放全局插件数据读取。')
    const root = await tavern.readPluginData()
    return isPlainObject(root) ? root : {}
  }

  async function readUpdateSettings() {
    try {
      const root = await readPluginRoot()
      return normalizeUpdateSettings(root?.updateSettings)
    } catch {
      return normalizeUpdateSettings(null)
    }
  }

  async function resolveGameTemplate(gameId, gameData) {
    const root = await readPluginRoot()
    const library = readTemplateLibraryFromPluginData(root)
    const game = gameData ?? await readGameDataRaw(gameId)
    return resolveTemplateForGame(root, game, library)
  }

  async function currentTemplateFor(gameId) {
    try {
      return (await resolveGameTemplate(gameId)).template
    } catch {
      return defaultTemplate()
    }
  }

  function currentValueFromHost(hostRecords, key) {
    if (!Array.isArray(hostRecords)) return undefined
    for (let index = hostRecords.length - 1; index >= 0; index -= 1) {
      try {
        const tables = unpackTurnData(hostRecords[index]?.data)
        if (tables[key] !== undefined) return tables[key]
      } catch { /* ignore malformed records */ }
    }
    return undefined
  }

  function latestTablesFromHost(hostRecords) {
    const out = {}
    if (!Array.isArray(hostRecords)) return out
    for (const raw of hostRecords) {
      try {
        const tables = unpackTurnData(raw?.data)
        for (const [key, value] of Object.entries(tables)) {
          if (value !== undefined && value !== null) out[key] = value
        }
      } catch { /* ignore malformed records */ }
    }
    return out
  }

  async function readLocks(gameId) {
    const game = await readGameDataRaw(gameId)
    return normalizeLocks(game.locks)
  }

  async function guardManualLocks(gameId, hostRecordsOrTables, nextTables) {
    const oldTables = Array.isArray(hostRecordsOrTables) ? latestTablesFromHost(hostRecordsOrTables) : (isPlainObject(hostRecordsOrTables) ? hostRecordsOrTables : {})
    const game = await readGameDataRaw(gameId)
    const locks = normalizeLocks(game.locks)
    if (!hasAnyLock(locks)) return
    const resolved = await resolveGameTemplate(gameId, game)
    const checked = applyLocksToTables({ oldTables, candidateTables: nextTables, locks, template: resolved.template })
    if (checked.reverted.length > 0) {
      throw new Error(`目标内容已锁定，请先解锁后再修改：${checked.reverted.slice(0, 3).join('；')}。`)
    }
  }

  function hostSupportsCompactionPolicy() {
    return tavern.capabilities?.compactionPolicy === 1 && typeof tavern.compactionPolicy === 'function'
  }

  function hostSupportsHistoryWindow() {
    return tavern.capabilities?.historyWindow === 1 && typeof tavern.historyWindow === 'function'
  }

  async function readCompactionControl() {
    if (compactionControlCache) return compactionControlCache
    if (!compactionControlLoading) {
      compactionControlLoading = readPluginRoot()
        .then(root => {
          compactionControlCache = normalizeCompactionControl(root?.[COMPACTION_CONTROL_KEY])
          return compactionControlCache
        })
        .finally(() => { compactionControlLoading = null })
    }
    return compactionControlLoading
  }

  async function refreshGameCreatedAtCache() {
    if (typeof tavern.listGames !== 'function') return false
    if (gameCatalogLoading) return gameCatalogLoading
    gameCatalogLoading = (async () => {
      try {
        const rows = await tavern.listGames({})
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const id = row?.gameId
            if (typeof id !== 'string' || !id) continue
            const created = Number(row.createdAt)
            if (Number.isFinite(created) && created >= 0) {
              gameCreatedAtCache.set(id, created)
              gameLookupCooldowns.delete(id)
            }
          }
        }
        return true
      } catch (error) {
        logger.warn('settings', '读取对局列表失败，无法判断新老对局', { detail: errorDetail(error) })
        return false
      } finally {
        gameCatalogLoading = null
      }
    })()
    return gameCatalogLoading
  }

  async function getGameCreatedAt(gameId, { nonBlocking = false } = {}) {
    if (gameCreatedAtCache.has(gameId)) return gameCreatedAtCache.get(gameId)
    if ((gameLookupCooldowns.get(gameId) || 0) > monotonicNow()) return null
    const loading = gameCatalogLoading || refreshGameCreatedAtCache()
    if (!loading) return null
    let outcome
    if (nonBlocking) {
      let timer = null
      outcome = await Promise.race([
        loading.then(ok => ({ timedOut: false, ok })),
        new Promise(resolve => {
          timer = setTimeout(() => resolve({ timedOut: true }), GAME_LOOKUP_RESOLVE_WAIT_MS)
        }),
      ])
      if (timer) clearTimeout(timer)
      if (outcome.timedOut) {
        // resolve 最多等 250 毫秒就交还宿主策略；刷新在后台继续，期间同一局不重复触发列表读取。
        gameLookupCooldowns.set(gameId, monotonicNow() + GAME_LOOKUP_COOLDOWN_MS)
        return null
      }
    } else {
      outcome = { timedOut: false, ok: await loading }
    }
    if (gameCreatedAtCache.has(gameId)) {
      gameLookupCooldowns.delete(gameId)
      return gameCreatedAtCache.get(gameId)
    }
    if (outcome.ok === true) {
      // 列表读取成功但没有这局：短时间内不重复调用宿主列表，避免未知对局反复拖慢 resolve。
      gameLookupCooldowns.set(gameId, monotonicNow() + GAME_LOOKUP_COOLDOWN_MS)
    }
    return null
  }

  async function readGameExplicitCompaction(gameId) {
    if (gameCompactionExplicitCache.has(gameId)) return gameCompactionExplicitCache.get(gameId)
    let pending = gameCompactionExplicitLoading.get(gameId)
    if (!pending) {
      pending = readGameDataRaw(gameId)
        .then(game => {
          const value = typeof game?.[COMPACTION_ENABLED_KEY] === 'boolean' ? game[COMPACTION_ENABLED_KEY] : null
          if (!gameCompactionExplicitCache.has(gameId)) gameCompactionExplicitCache.set(gameId, value)
          return gameCompactionExplicitCache.get(gameId)
        })
        .finally(() => { gameCompactionExplicitLoading.delete(gameId) })
      gameCompactionExplicitLoading.set(gameId, pending)
    }
    return pending
  }

  async function describeGameCompaction(control, gameId) {
    const explicit = await readGameExplicitCompaction(gameId)
    const createdAt = await getGameCreatedAt(gameId)
    return {
      explicit,
      createdAt,
      defaultEnabled: defaultGameCompactionEnabled(control, createdAt),
      setting: gameCompactionSetting(control, { explicit, createdAt }),
      effective: effectiveGameCompactionEnabled(control, { explicit, createdAt }),
    }
  }

  // 新宿主压缩策略：宿主具备 compactionPolicy 能力，插件总开关开，且本局开关有效时才运行。
  async function readHostStatus(gameId) {
    if (!hostSupportsCompactionPolicy()) {
      return { allowed: false, reason: '当前宿主未提供上下文压缩策略接口，请更新 DSH Tavern；本插件不运行。', hostSupports: false, masterEnabled: false, gameEnabled: false }
    }
    if (!hostSupportsHistoryWindow()) {
      return { allowed: false, reason: '当前宿主未提供正文历史窗口接口，请更新 DSH Tavern；本插件不运行。', hostSupports: true, masterEnabled: false, gameEnabled: false }
    }
    let control
    try {
      control = await readCompactionControl()
    } catch (error) {
      logger.warn('gate', '无法读取插件开关设置，本插件暂不运行', { detail: errorDetail(error) })
      return { allowed: false, reason: '无法读取插件的开关设置，本插件暂不运行。', hostSupports: true, masterEnabled: false, gameEnabled: false }
    }
    if (!control.masterEnabled) {
      return { allowed: false, reason: '插件总开关未开启，本插件不运行。请在数据库面板打开总开关。', hostSupports: true, masterEnabled: false, gameEnabled: false }
    }
    if (typeof gameId !== 'string' || !gameId) {
      // 不带对局编号的调用只涉及全局设置或日志，按总开关放行；按局操作仍由各接口校验 gameId。
      return { allowed: true, reason: '', hostSupports: true, masterEnabled: true, gameEnabled: null }
    }
    let info
    try {
      info = await describeGameCompaction(control, gameId)
    } catch (error) {
      logger.warn('gate', '无法确定本局接管设置，本插件暂不运行', { gameId, detail: errorDetail(error) })
      return { allowed: false, reason: '无法确定本局的接管设置，本插件暂不运行。', hostSupports: true, masterEnabled: true, gameEnabled: false }
    }
    if (!info.effective) {
      return { allowed: false, reason: '本局尚未开启数据库接管，本插件不运行。请在数据库面板打开本局开关。', hostSupports: true, masterEnabled: true, gameEnabled: false, setting: info.setting, explicit: info.explicit }
    }
    return { allowed: true, reason: '', hostSupports: true, masterEnabled: true, gameEnabled: true, setting: info.setting, explicit: info.explicit }
  }

  async function ensureHostAllowsRun(gameId) {
    const status = await readHostStatus(gameId)
    if (!status.allowed) {
      const error = new Error(status.reason)
      error.code = 'SHUJUKU_HOST_GATE'
      throw error
    }
    return status
  }

  // 注册给宿主 compactionPolicy 的 resolve：只快速读缓存/按需读数据，不写任何状态。
  async function resolveCompactionPolicy(gameId) {
    try {
      if (typeof gameId !== 'string' || !gameId) return null
      const control = await readCompactionControl()
      if (!control.masterEnabled) return null
      const explicit = await readGameExplicitCompaction(gameId)
      const createdAt = explicit === null
        ? await getGameCreatedAt(gameId, { nonBlocking: true })
        : null
      if (!effectiveGameCompactionEnabled(control, { explicit, createdAt })) return null
      return { foreground: { mode: 'off' } }
    } catch (error) {
      logger.warn('compaction-policy', '读取本局接管设置失败，本次交还宿主策略', { gameId, detail: errorDetail(error) })
      return null
    }
  }

  async function readCompactionSettings(gameId) {
    try {
      const hostSupports = hostSupportsCompactionPolicy()
      const control = await readCompactionControl()
      const view = {
        ok: true,
        hostSupports,
        masterEnabled: control.masterEnabled,
        gameId: typeof gameId === 'string' && gameId ? gameId : null,
        gameSetting: null,
        gameEffective: false,
        explicit: null,
        defaultEnabled: null,
      }
      if (!view.gameId) return view
      const info = await describeGameCompaction(control, view.gameId)
      view.gameSetting = info.setting
      view.gameEffective = info.effective
      view.explicit = info.explicit
      view.defaultEnabled = info.defaultEnabled
      return view
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '读取压缩接管设置失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setCompactionMaster(enabled, gameId) {
    try {
      if (typeof enabled !== 'boolean') throw new Error('enabled 必须是布尔值。')
      const at = Date.now()
      const root = await updatePluginDataRoot(current => {
        const base = isPlainObject(current) ? current : {}
        const previous = normalizeCompactionControl(base[COMPACTION_CONTROL_KEY])
        const next = enabled ? enableMasterCompaction(previous, at) : disableMasterCompaction(previous, at)
        return { ...base, [COMPACTION_CONTROL_KEY]: next }
      })
      compactionControlCache = normalizeCompactionControl(root?.[COMPACTION_CONTROL_KEY])
      if (!enabled) abortAllCompactions()
      return await readCompactionSettings(gameId)
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存压缩接管总开关失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setGameCompactionEnabled(gameId, enabled) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局编号，无法设置本局开关。')
      if (typeof enabled !== 'boolean') throw new Error('enabled 必须是布尔值。')
      await saveGameDataMerged(gameId, { [COMPACTION_ENABLED_KEY]: enabled })
      gameCompactionExplicitCache.set(gameId, enabled)
      if (!enabled) abortRunningCompaction(gameId)
      return await readCompactionSettings(gameId)
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存本局接管开关失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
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

  async function readClassicSettings(gameId) {
    try {
      await ensureHostAllowsRun(gameId)
      const prefs = await readClassicPrefs()
      if (!prefs.ok) throw new Error(prefs.reason)
      return { ok: true, ...prefs.settings }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '读取经典记忆设置失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setClassicSettings(patch, gameId) {
    try {
      await ensureHostAllowsRun(gameId)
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
      customTables: isPlainObject(currentValueFromHost(hostRecords, CUSTOM_TABLES_KEY)) ? currentValueFromHost(hostRecords, CUSTOM_TABLES_KEY) : {},
      updateMeta: isPlainObject(currentValueFromHost(hostRecords, UPDATE_META_KEY)) ? currentValueFromHost(hostRecords, UPDATE_META_KEY) : {},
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
      const gameData = await readGameDataRaw(gameId).catch(() => ({}))
      const resolvedTemplate = await resolveGameTemplate(gameId, gameData).catch(() => ({ template: defaultTemplate(), source: 'inherit', mode: 'inherit', presetName: DEFAULT_TEMPLATE_NAME }))
      const updateSettings = await readUpdateSettings()
      const locks = normalizeLocks(gameData.locks)
      const manualSelectedTables = normalizeManualSelection(gameData.manualSelectedTables)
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
      const template = resolvedTemplate.template
      const active = key => isBuiltinSheetActive(template, key)
      return {
        gameId,
        turn: anchor.turn,
        textVersion: anchor.textVersion,
        rows: active('chronicle') ? chronicle.rows : [],
        coveredThrough: active('chronicle') ? chronicle.coveredThrough : 0,
        bigSummaries: chronicle.bigSummaries,
        hiddenRowIds: active('chronicle') ? chronicle.hiddenRowIds : [],
        classicMigration: active('chronicle') && classicPrefs && migrationPlan?.needed
          ? {
              needed: true,
              overflowRows: migrationPlan.overflowRows.length,
              batches: migrationPlan.batches.length,
              recentChronicleRows: classicPrefs.recentChronicleRows,
            }
          : null,
        busy,
        globalState: active('globalState') ? chronicle.globalState : null,
        protagonist: active('protagonist') ? chronicle.protagonist : null,
        options: active('options') ? chronicle.options : null,
        protagonistSkills: active('protagonistSkills') ? chronicle.protagonistSkills : null,
        inventory: active('inventory') ? chronicle.inventory : null,
        quests: active('quests') ? chronicle.quests : null,
        importantCharacters: active('importantCharacters') ? chronicle.importantCharacters : null,
        timeHistory: active('globalState') ? chronicle.timeHistory : [],
        floors,
        currentFloor: floorMap.get(anchor.turn) ?? 0,
        coveredFloor: active('chronicle') && chronicle.coveredThrough > 0 ? floorMap.get(chronicle.coveredThrough) ?? 0 : 0,
        template,
        templateInfo: {
          mode: resolvedTemplate.mode,
          presetName: resolvedTemplate.presetName,
          source: resolvedTemplate.source,
          selection: readTemplateSelection(gameData),
        },
        customTables: initialCustomTables(resolvedTemplate.template).constructor === Object
          ? { ...initialCustomTables(resolvedTemplate.template), ...(chronicle.customTables || {}) }
          : chronicle.customTables,
        locks,
        updateSettings,
        manualSelectedTables,
        updateMeta: chronicle.updateMeta || {},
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

  async function summarize(gameId, options = {}) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (resetting.has(gameId)) throw new Error('这一局正在重置纪要，请稍候。')
    if (running.has(gameId) || hasActiveLlmRecall(gameId)) {
      logger.warn('summarize', '这一局已有整理在进行，忽略重复请求', { gameId })
      throw new Error('这一局正在整理纪要，请稍候。')
    }
    const controller = new AbortController()
    running.set(gameId, controller)
    try {
      await ensureHostAllowsRun(gameId)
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
      const gameData = await readGameDataRaw(gameId).catch(() => ({}))
      const resolvedTemplate = await resolveGameTemplate(gameId, gameData).catch(() => ({ template: defaultTemplate(), source: 'inherit', mode: 'inherit', presetName: DEFAULT_TEMPLATE_NAME }))
      const template = resolvedTemplate.template
      const locks = normalizeLocks(gameData.locks)
      const updateSettings = await readUpdateSettings()
      const autoMode = options?.auto === true
      const anchorHost = findHostRecord(chronicle.hostRecords, anchor.turn, anchor.textVersion)
      const oldTables = latestTablesFromHost(chronicle.hostRecords)
      const customDefsEarly = customSheets(template)
      const oldUpdateMeta = isPlainObject(oldTables[UPDATE_META_KEY]) ? oldTables[UPDATE_META_KEY] : {}
      const manualSelectedEarly = normalizeManualSelection(gameData.manualSelectedTables)
      const defaultUpdates = normalizeUpdateSettings(null)
      const nonDefaultUpdateConfig = JSON.stringify(updateSettings) !== JSON.stringify(defaultUpdates)
        || (template.sheets || []).some(sheet => sheet.update && (sheet.update.auto === false || sheet.update.frequency !== 1 || sheet.update.skipFloors !== 0))
      const needsFloorMap = autoMode || customDefsEarly.length > 0 || manualSelectedEarly.length > 0
        || oldTables[UPDATE_META_KEY] !== undefined || nonDefaultUpdateConfig
      const floorMap = needsFloorMap ? await readVisibleFloorMap(gameId, anchor.turn) : new Map([[anchor.turn, anchor.turn]])
      const anchorFloor = floorMap.get(anchor.turn) ?? anchor.turn
      const oldFloors = isPlainObject(oldUpdateMeta.floors) ? oldUpdateMeta.floors : {}
      const manualSelected = normalizeManualSelection(gameData.manualSelectedTables)
      const plan = computeDueSheets({
        template,
        updateSettings,
        lastUpdatedFloors: oldFloors,
        currentFloor: anchorFloor,
        manualSelected: autoMode ? [] : manualSelected,
      })
      const dueKeys = autoMode ? plan.due : (manualSelected.length > 0
        ? plan.due
        : (template.sheets || []).map(sheet => sheet.key))
      const dueSet = new Set(dueKeys)
      if (dueKeys.length === 0) {
        logger.info('auto', autoMode ? '未达到更新条件，跳过自动整理' : '没有选中的表', {
          gameId,
          detail: { currentFloor: anchorFloor, updateSettings, manualSelected },
        })
        return { ok: true, skipped: true, reason: autoMode ? 'noDue' : 'noSelection', added: 0, throughTurn: chronicle.coveredThrough }
      }
      const customDefs = customDefsEarly
      const oldCustomRows = isPlainObject(chronicle.customTables) ? chronicle.customTables : {}
      const totalSheets = (template.sheets || []).length
      const partialDue = dueKeys.length < totalSheets ? dueKeys : null

      // 待整理楼层：从上次整理进度之后、当前可见的楼，按更新批大小切批。
      // 所有批次在一次整理调用内完成，最后统一写一条按轮记录（同一轮反复写会互相覆盖）。
      const floorEntries = [...floorMap.entries()]
        .filter(([turn]) => turn > chronicle.coveredThrough)
        .sort((a, b) => a[0] - b[0])
      const batches = []
      if (floorEntries.length > 0) {
        const size = autoMode ? Math.max(1, updateSettings.updateBatchSize) : floorEntries.length
        for (let start = 0; start < floorEntries.length; start += size) {
          const slice = floorEntries.slice(start, start + size)
          batches.push({
            fromTurn: start === 0 ? Math.max(1, chronicle.coveredThrough + 1) : slice[0][0],
            toTurn: slice[slice.length - 1][0],
            endFloor: slice[slice.length - 1][1],
          })
        }
      } else if (!dueSet.has('chronicle')) {
        // 只更新选中的表且没有新剧情：不带剧情，让模型按现有数据整理。
        batches.push({ fromTurn: chronicle.coveredThrough + 1, toTurn: chronicle.coveredThrough, endFloor: anchorFloor })
      }
      if (batches.length === 0) {
        logger.info('summarize', '没有新的剧情需要整理', {
          gameId,
          detail: { turn: anchor.turn, coveredThrough: chronicle.coveredThrough },
        })
        return { ok: true, added: 0, throughTurn: chronicle.coveredThrough, message: '没有新的剧情需要整理。' }
      }
      const lastToTurn = batches[batches.length - 1].toTurn
      const lastEndFloor = batches[batches.length - 1].endFloor
      const accumulated = {
        rows: [], globalState: null, protagonist: null, options: null, skills: null,
        inventory: null, quests: null, characters: null, bigSummary: null, customTables: null,
      }

      for (const batch of batches) {
      throwIfCompactionStopped(controller, '整理')
      const fromTurn = batch.fromTurn
      const toTurn = batch.toTurn
      const storyTurns = toTurn >= fromTurn && toTurn >= 1 ? await readStoryTurns(gameId, fromTurn, toTurn) : []
      const prompt = buildSummaryPrompt({
        rows: chronicle.visibleRows,
        bigSummaries: chronicle.bigSummaries,
        recentChronicleRows: classicPrefs.recentChronicleRows,
        storyTurns,
        fromTurn,
        toTurn: Math.max(toTurn, fromTurn),
        globalState: chronicle.globalState,
        protagonist: chronicle.protagonist,
        options: chronicle.options,
        protagonistSkills: chronicle.protagonistSkills,
        inventory: chronicle.inventory,
        quests: chronicle.quests,
        importantCharacters: chronicle.importantCharacters,
        customTables: customDefs,
        customRows: oldCustomRows,
        dueKeys: partialDue,
        template,
      })

      logger.info('summarize', '开始整理纪要', {
        gameId,
        detail: {
          turn: anchor.turn,
          textVersion: anchor.textVersion,
          fromTurn,
          toTurn,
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
      let submittedCustomTables = null
      let lastValidationError = ''
      let toolAttempts = 0
      const tool = {
        name: SUMMARY_TOOL_NAME,
        description: '提交本次整理出的纪要行与更新后的全局状态（global_state）。全部合法时返回 ok=true；校验失败时按错误修正后重新调用。',
        parameters: buildSummaryToolSchema(customDefs, partialDue, template),
        async execute(args) {
          if (controller.signal.aborted) return { ok: false, error: '本次整理已中止。' }
          toolAttempts += 1
          try {
            if (submittedRows) throw new Error('本次已经提交过纪要，不能重复提交。')
            const chronicleColumns = builtinColumnsFor(template, 'chronicle')
            const candidateRows = isBuiltinSheetActive(template, 'chronicle')
              ? normalizeNewRows(args?.rows, { columns: chronicleColumns })
              : []
            const existingGlobal = chronicle.globalState
            const rawGlobal = args?.global_state
            const missingTables = []
            if (dueSet.has('globalState') && existingGlobal === null && (rawGlobal === undefined || rawGlobal === null)) missingTables.push('global_state')
            if (dueSet.has('protagonist') && chronicle.protagonist === null && (args?.protagonist === undefined || args?.protagonist === null)) missingTables.push('protagonist')
            if (dueSet.has('options') && chronicle.options === null && (args?.options === undefined || args?.options === null)) missingTables.push('options')
            if (dueSet.has('protagonistSkills') && chronicle.protagonistSkills === null && (args?.protagonist_skills === undefined || args?.protagonist_skills === null)) missingTables.push('protagonist_skills')
            if (dueSet.has('inventory') && chronicle.inventory === null && (args?.inventory === undefined || args?.inventory === null)) missingTables.push('inventory')
            if (dueSet.has('quests') && chronicle.quests === null && (args?.quests === undefined || args?.quests === null)) missingTables.push('quests')
            if (dueSet.has('importantCharacters') && chronicle.importantCharacters === null && (args?.important_characters === undefined || args?.important_characters === null)) missingTables.push('important_characters')
            if (missingTables.length > 0) {
              throw new Error(`没有旧表快照时，首次整理必须一次显式提交全部八张表；缺少：${missingTables.join('、')}。没有内容的数组请提交空数组 []，对象字段按各表必填项填写。`)
            }
            const existingManaged = existingGlobal?.time_mode === 'managed'
            const globalColumns = builtinColumnsFor(template, 'globalState')
            const globalKeys = visibleColumnKeys(globalColumns) || new Set()
            const globalHas = key => globalKeys.has(key)
            let candidateGlobalState = null
            if (rawGlobal === undefined || rawGlobal === null) {
              if (existingManaged && (globalHas('current_location') || globalHas('elapsed_time'))) throw new Error('代码计时已启用，global_state 必须提交 current_location 与 elapsed_time。')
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
              if (globalHas('elapsed_time') && !Object.prototype.hasOwnProperty.call(rawGlobal, 'elapsed_time')) {
                throw new Error('经过的时间必须提交 elapsed_time（没有时间流逝写“0分”）。')
              }
              let baseline
              let prevTime
              if (existingManaged) {
                baseline = existingGlobal.baseline_time
                prevTime = existingGlobal.cur_time
                if (globalHas('baseline_time') && rawGlobal.baseline_time !== undefined && rawGlobal.baseline_time !== null
                  && normalizeStoryTime(rawGlobal.baseline_time, '基线时间') !== baseline) {
                  throw new Error('基线时间已固定，不能修改。')
                }
              } else if (existingGlobal) {
                baseline = existingGlobal.cur_time
                prevTime = existingGlobal.cur_time
                if (globalHas('baseline_time') && rawGlobal.baseline_time !== undefined && rawGlobal.baseline_time !== null
                  && normalizeStoryTime(rawGlobal.baseline_time, '基线时间') !== baseline) {
                  throw new Error('已有时间状态，基线时间以当前时间为准，不能修改。')
                }
              } else {
                if (globalHas('baseline_time')) {
                  if (rawGlobal.baseline_time === undefined || rawGlobal.baseline_time === null || rawGlobal.baseline_time === '') {
                    throw new Error('首次建立全局状态必须提交 baseline_time、current_location 与 elapsed_time。')
                  }
                  baseline = normalizeStoryTime(rawGlobal.baseline_time, '基线时间')
                } else {
                  baseline = '0001-01-01 00:00'
                }
                prevTime = null
              }
              const locationForState = globalHas('current_location')
                ? rawGlobal.current_location
                : (existingGlobal?.current_location || rawGlobal.current_location || '未命名')
              const elapsedForState = globalHas('elapsed_time')
                ? rawGlobal.elapsed_time
                : (existingManaged ? '0分' : (rawGlobal.elapsed_time ?? '0分'))
              candidateGlobalState = buildManagedGlobalState({
                baseline_time: baseline,
                prev_scene_time: prevTime,
                current_location: locationForState,
                elapsed_time: elapsedForState,
              })
              Object.assign(candidateGlobalState, collectExtraColumns(rawGlobal, GLOBAL_CANONICAL_KEYS, globalColumns))
            }
            const protagonistColumns = builtinColumnsFor(template, 'protagonist')
            let rawProtagonist = args?.protagonist === undefined || args?.protagonist === null ? null : args.protagonist
            if (isPlainObject(rawProtagonist)) {
              rawProtagonist = prefillHiddenObject(rawProtagonist, chronicle.protagonist, 'protagonist', protagonistColumns)
              rawProtagonist = mergeAgeMetaFromExisting(rawProtagonist, chronicle.protagonist)
            }
            const candidateProtagonistRaw = rawProtagonist === null ? null : normalizeProtagonistInfo(rawProtagonist, { columns: protagonistColumns })
            const optionsColumns = builtinColumnsFor(template, 'options')
            const candidateOptions = args?.options === undefined || args?.options === null
              ? null
              : normalizeOptionsInfo(prefillHiddenObject(args.options, chronicle.options, 'options', optionsColumns), { columns: optionsColumns })
            const skillsColumns = builtinColumnsFor(template, 'protagonistSkills')
            const candidateSkills = args?.protagonist_skills === undefined || args?.protagonist_skills === null
              ? null
              : normalizeProtagonistSkills(prefillHiddenRows(args.protagonist_skills, chronicle.protagonistSkills?.rows, 'protagonistSkills', skillsColumns), { columns: skillsColumns })
            const inventoryColumns = builtinColumnsFor(template, 'inventory')
            const candidateInventory = args?.inventory === undefined || args?.inventory === null
              ? null
              : normalizeInventory(prefillHiddenRows(args.inventory, chronicle.inventory?.rows, 'inventory', inventoryColumns), { columns: inventoryColumns })
            const questsColumns = builtinColumnsFor(template, 'quests')
            const candidateQuests = args?.quests === undefined || args?.quests === null
              ? null
              : normalizeQuests(prefillHiddenRows(args.quests, chronicle.quests?.rows, 'quests', questsColumns), { columns: questsColumns })
            const charactersColumns = builtinColumnsFor(template, 'importantCharacters')
            const candidateCharacters = args?.important_characters === undefined || args?.important_characters === null
              ? null
              : normalizeImportantCharacters(
                  mergeCharacterAgeMeta(prefillHiddenRows(args.important_characters, chronicle.importantCharacters?.rows, 'importantCharacters', charactersColumns), chronicle.importantCharacters),
                  { columns: charactersColumns },
                )
            const derivedNow = candidateGlobalState?.cur_time ?? existingGlobal?.cur_time ?? null
            const candidateProtagonist = candidateProtagonistRaw
              ? applyAgesToProtagonist(candidateProtagonistRaw, derivedNow)
              : null
            const candidateCharactersWithAges = candidateCharacters
              ? applyAgesToImportantCharacters(candidateCharacters, derivedNow)
              : null
            let candidateCustomTables = null
            if (customDefs.length > 0) {
              candidateCustomTables = {}
              const rawCustom = isPlainObject(args?.custom_tables) ? args.custom_tables : {}
              for (const def of customDefs) {
                const oldRows = Array.isArray(oldCustomRows?.[def.key]?.rows) ? oldCustomRows[def.key].rows : []
                const submitted = rawCustom?.[def.key]
                if (submitted === undefined || submitted === null) {
                  candidateCustomTables[def.key] = { rows: oldRows.length ? oldRows.map(row => ({ ...row })) : (def.initialRows || []).map(row => ({ ...row })) }
                  continue
                }
                if (!isPlainObject(submitted)) throw new Error(`自定义表「${def.name}」提交格式无效。`)
                const rows = normalizeCustomRows(def, submitted.rows)
                const used = []
                for (const row of rows) {
                  if (!row[ROW_ID_FIELD]) row[ROW_ID_FIELD] = makeCustomRowId([...oldRows, ...used])
                  used.push(row)
                }
                candidateCustomTables[def.key] = { rows }
              }
            }
            let candidateBigSummary = null
            const rawBigSummary = args?.big_summary
            if (rawBigSummary !== undefined && rawBigSummary !== null && dueSet.has('chronicle')) {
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
            submittedCustomTables = candidateCustomTables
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
      throwIfCompactionStopped(controller, '整理')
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
      for (const row of submittedRows) accumulated.rows.push(row)
      if (submittedGlobalState !== null) accumulated.globalState = submittedGlobalState
      if (submittedProtagonist !== null) accumulated.protagonist = submittedProtagonist
      if (submittedOptions !== null) accumulated.options = submittedOptions
      if (submittedSkills !== null) accumulated.skills = submittedSkills
      if (submittedInventory !== null) accumulated.inventory = submittedInventory
      if (submittedQuests !== null) accumulated.quests = submittedQuests
      if (submittedCharacters !== null) accumulated.characters = submittedCharacters
      if (submittedBigSummary !== null) accumulated.bigSummary = submittedBigSummary
      if (submittedCustomTables !== null) accumulated.customTables = submittedCustomTables
      }

      const submittedRows = accumulated.rows
      const submittedGlobalState = accumulated.globalState
      const submittedProtagonist = accumulated.protagonist
      const submittedOptions = accumulated.options
      const submittedSkills = accumulated.skills
      const submittedInventory = accumulated.inventory
      const submittedQuests = accumulated.quests
      const submittedCharacters = accumulated.characters
      const submittedBigSummary = accumulated.bigSummary
      const submittedCustomTables = accumulated.customTables
      const toTurn = lastToTurn

      let data = null
      if (dueSet.has('chronicle')) {
        data = buildDeltaRecord({
          existingRows: chronicle.rows,
          newRows: submittedRows,
          throughTurn: toTurn,
          nextCode: chronicle.nextCodeNumber,
          columns: builtinColumnsFor(template, 'chronicle'),
        })
        validateDeltaData(data)
      }
      // 同一轮若已有全局数据等其它表，保存时合并进信封并保留；只有纪要表时仍写旧格式。
      const tables = { ...(anchorHost ? unpackTurnData(anchorHost.data) : {}) }
      for (const key of [CUSTOM_TABLES_KEY, UPDATE_META_KEY]) {
        if (tables[key] === undefined && oldTables[key] !== undefined) tables[key] = oldTables[key]
      }
      let nextTables = { ...tables }
      if (data) nextTables.chronicle = data
      // 只有本次到期的表才写入模型提交；未到期的表一律沿用旧快照，避免顺带改写它们的节奏。
      if (dueSet.has('globalState') && submittedGlobalState) nextTables.globalState = submittedGlobalState
      if (dueSet.has('protagonist') && submittedProtagonist) nextTables.protagonist = submittedProtagonist
      if (dueSet.has('options') && submittedOptions) nextTables.options = submittedOptions
      if (dueSet.has('protagonistSkills') && submittedSkills !== null) nextTables.protagonistSkills = submittedSkills
      if (dueSet.has('inventory') && submittedInventory !== null) nextTables.inventory = submittedInventory
      if (dueSet.has('quests') && submittedQuests !== null) nextTables.quests = submittedQuests
      if (dueSet.has('importantCharacters') && submittedCharacters !== null) nextTables.importantCharacters = submittedCharacters
      if (dueSet.has('chronicle') && submittedCustomTables !== null) {
        const kept = isPlainObject(oldTables[CUSTOM_TABLES_KEY]) ? { ...oldTables[CUSTOM_TABLES_KEY] } : {}
        for (const def of customDefs) {
          if (dueSet.has(def.key)) kept[def.key] = submittedCustomTables[def.key]
        }
        nextTables[CUSTOM_TABLES_KEY] = kept
      } else if (submittedCustomTables !== null && isPlainObject(oldTables[CUSTOM_TABLES_KEY])) {
        const kept = { ...oldTables[CUSTOM_TABLES_KEY] }
        for (const def of customDefs) {
          if (dueSet.has(def.key) && submittedCustomTables[def.key]) kept[def.key] = submittedCustomTables[def.key]
        }
        nextTables[CUSTOM_TABLES_KEY] = kept
      }
      if (dueSet.has('chronicle') && submittedBigSummary !== null) {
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
      const initializeClassic = dueSet.has('chronicle') && chronicle.initialized !== true && chronicle.rows.length === 0
      if (initializeClassic) nextTables.classicMode = createClassicModeState()
      if (autoMode || customDefs.length > 0 || oldTables[UPDATE_META_KEY] !== undefined || nonDefaultUpdateConfig) {
        const nextFloors = { ...oldFloors }
        for (const key of dueKeys) nextFloors[key] = lastEndFloor
        nextTables[UPDATE_META_KEY] = { floors: nextFloors }
      }
      const lockedResult = applyLocksToTables({ oldTables, candidateTables: nextTables, locks, template })
      if (lockedResult.reverted.length > 0) {
        nextTables = lockedResult.tables
        logger.info('lock', '整理时恢复了锁定内容', { gameId, detail: { reverted: lockedResult.reverted } })
      } else {
        nextTables = lockedResult.tables
      }
      const saveData = packTurnData(nextTables)
      const bytes = recordByteLength(saveData)
      if (bytes > MAX_TURN_RECORD_BYTES) {
        throw new Error('本次整理产生的按轮数据超过宿主单轮 64 KB 存储上限。')
      }

      throwIfCompactionStopped(controller, '整理')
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
          codes: data ? data.rows.map(row => row.code_index) : [],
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
      const result = {
        ok: true,
        added: dueSet.has('chronicle') ? submittedRows.length : 0,
        throughTurn: dueSet.has('chronicle') ? toTurn : chronicle.coveredThrough,
        ...(autoMode ? { batchRemaining: toTurn < anchor.turn, updatedSheets: dueKeys } : {}),
        ...(lockedResult.reverted.length > 0 ? { lockedReverted: lockedResult.reverted } : {}),
      }
      return result
    } catch (error) {
      if (controller.signal.aborted) {
        const stopped = compactionStoppedError('整理')
        logger.info('summarize', '整理已中止，结果未保存', { gameId, detail: errorDetail(error) })
        throw stopped
      }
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
    if (resetting.has(gameId) || running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('这一局正在整理或重置纪要，请稍候。')
    const controller = new AbortController()
    running.set(gameId, controller)
    try {
      await ensureHostAllowsRun(gameId)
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
        throwIfCompactionStopped(controller, '补全大总结')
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
        throwIfCompactionStopped(controller, '补全大总结')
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
      throwIfCompactionStopped(controller, '补全大总结')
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
      if (controller.signal.aborted) {
        const stopped = compactionStoppedError('补全大总结')
        logger.info('classic', '补全大总结已中止，结果未保存', { gameId, detail: errorDetail(error) })
        throw stopped
      }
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有纪要。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const template = await currentTemplateFor(gameId)
      const updated = applyRowEditToRecords(chronicleRecordsFromHost(hostRecords), codeIndex, patch, { columns: builtinColumnsFor(template, 'chronicle') })
      const hostRecord = findHostRecord(hostRecords, updated.record.turn, updated.record.textVersion)
      if (!hostRecord) throw new Error('未找到要保存的纪要记录。')
      const nextTables = { ...unpackTurnData(hostRecord.data), chronicle: updated.data }
      await guardManualLocks(gameId, hostRecords, nextTables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再删除。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有纪要。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const deleted = applyRowDeleteToRecords(chronicleRecordsFromHost(hostRecords), codeIndex)
      const hostRecord = findHostRecord(hostRecords, deleted.record.turn, deleted.record.textVersion)
      if (!hostRecord) throw new Error('未找到要保存的纪要记录。')
      const nextTables = { ...unpackTurnData(hostRecord.data), chronicle: deleted.data }
      await guardManualLocks(gameId, hostRecords, nextTables)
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
    if (running.has(gameId) || hasActiveLlmRecall(gameId) || resetting.has(gameId)) throw new Error('这一局正在处理纪要，请稍候。')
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
    if (running.has(gameId) || hasActiveLlmRecall(gameId) || resetting.has(gameId)) throw new Error('这一局正在处理纪要，请稍候。')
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑全局数据。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('全局数据修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存全局数据的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const template = await currentTemplateFor(gameId)
      const globalColumns = builtinColumnsFor(template, 'globalState')
      const globalKeys = visibleColumnKeys(globalColumns) || new Set()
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
        Object.assign(normalized, collectExtraColumns({ ...current, ...patch }, GLOBAL_CANONICAL_KEYS, globalColumns))
        const hostRecord = findHostRecord(hostRecords, current.turn, current.textVersion)
        if (!hostRecord) throw new Error('未找到当前计时记录。')
        const tables = { ...unpackTurnData(hostRecord.data), globalState: normalized }
        await guardManualLocks(gameId, hostRecords, tables)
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
        ? { ...current }
        : {}
      const merged = { ...base }
      for (const key of ['current_location', 'cur_time', 'prev_scene_time', 'elapsed_time']) {
        if (globalKeys.has(key) && Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key]
      }
      for (const column of globalColumns) {
        if (!GLOBAL_CANONICAL_KEYS.has(column.key) && Object.prototype.hasOwnProperty.call(patch, column.key)) merged[column.key] = patch[column.key]
      }
      const normalized = normalizeGlobalState(merged)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), globalState: normalized }
        : { globalState: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑主角信息。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('主角信息修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存主角信息的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const template = await currentTemplateFor(gameId)
      const columns = builtinColumnsFor(template, 'protagonist')
      const visible = visibleColumnKeys(columns) || new Set()
      const current = currentProtagonistFromHost(hostRecords)
      const base = current ? { ...current } : {}
      const merged = { ...base }
      for (const column of columns) {
        if (visible.has(column.key) && Object.prototype.hasOwnProperty.call(patch, column.key)) merged[column.key] = patch[column.key]
      }
      const normalized = applyAgesToProtagonist(
        normalizeProtagonistInfo(merged, { columns }),
        currentGlobalStateFromHost(hostRecords)?.cur_time ?? null,
      )
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), protagonist: normalized }
        : { protagonist: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑选项。')
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('选项修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存选项的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const template = await currentTemplateFor(gameId)
      const columns = builtinColumnsFor(template, 'options')
      const visible = visibleColumnKeys(columns) || new Set()
      const current = currentOptionsFromHost(hostRecords)
      const base = current ? { ...current } : {}
      const merged = { ...base }
      for (const column of columns) {
        if (visible.has(column.key) && Object.prototype.hasOwnProperty.call(patch, column.key)) merged[column.key] = patch[column.key]
      }
      const normalized = normalizeOptionsInfo(merged, { columns })
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), options: normalized }
        : { options: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑主角技能。')
      if (!Array.isArray(rows)) throw new Error('主角技能修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存主角技能的轮次。')
      const template = await currentTemplateFor(gameId)
      const normalized = normalizeProtagonistSkills(rows, { columns: builtinColumnsFor(template, 'protagonistSkills') })
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), protagonistSkills: normalized }
        : { protagonistSkills: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑背包物品。')
      if (!Array.isArray(rows)) throw new Error('背包物品修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存背包物品的轮次。')
      const template = await currentTemplateFor(gameId)
      const normalized = normalizeInventory(rows, { columns: builtinColumnsFor(template, 'inventory') })
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), inventory: normalized }
        : { inventory: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑任务与事件。')
      if (!Array.isArray(rows)) throw new Error('任务与事件修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存任务与事件的轮次。')
      const template = await currentTemplateFor(gameId)
      const normalized = normalizeQuests(rows, { columns: builtinColumnsFor(template, 'quests') })
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), quests: normalized }
        : { quests: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再编辑重要角色。')
      if (!Array.isArray(rows)) throw new Error('重要角色修改内容无效。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存重要角色的轮次。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const template = await currentTemplateFor(gameId)
      const columns = builtinColumnsFor(template, 'importantCharacters')
      const normalized = applyAgesToImportantCharacters(
        normalizeImportantCharacters(mergeCharacterAgeMeta(rows, currentImportantCharactersFromHost(hostRecords)), { columns }),
        currentGlobalStateFromHost(hostRecords)?.cur_time ?? null,
      )
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), importantCharacters: normalized }
        : { importantCharacters: normalized }
      await guardManualLocks(gameId, hostRecords, tables)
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再校准时间。')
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再修改经过时间。')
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理纪要，请稍后再导入表格。')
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
      await guardManualLocks(gameId, hostRecords, tables)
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
    if (typeof tavern.readGameData !== 'function') return { autoSummarize: false, memoryStrategy: 'classic' }
    try {
      const data = await tavern.readGameData({ gameId })
      return {
        autoSummarize: data?.autoSummarize === true,
        memoryStrategy: normalizeMemoryStrategyId(data?.memoryStrategy),
      }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '读取设置失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function readMemoryStrategy(gameId) {
    try {
      if (typeof tavern.readGameData !== 'function') return { strategy: 'classic', readFailed: false }
      const data = await tavern.readGameData({ gameId })
      return { strategy: normalizeMemoryStrategyId(data?.memoryStrategy), readFailed: false }
    } catch (error) {
      logger.warn('inject', '读取本局记忆策略失败，本轮回退经典注入', { gameId, detail: errorDetail(error) })
      return { strategy: 'classic', readFailed: true }
    }
  }

  async function setMemoryStrategy(gameId, strategy) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (strategy !== 'classic' && strategy !== 'llm') throw new Error('记忆策略无效。')
      if (typeof tavern.readGameData !== 'function' || typeof tavern.saveGameData !== 'function') {
        throw new Error('当前宿主未开放整局数据接口，无法保存记忆策略。')
      }
      const result = await enqueueGameDataWrite(gameId, async () => {
        const current = await tavern.readGameData({ gameId })
        const base = current && typeof current === 'object' && !Array.isArray(current) ? current : {}
        const previous = normalizeMemoryStrategyId(base.memoryStrategy)
        if (previous === strategy) return { changed: false, memoryStrategy: strategy }
        await tavern.saveGameData({ gameId, data: { ...base, memoryStrategy: strategy } })
        return { changed: true, memoryStrategy: strategy }
      })
      if (result.changed) bumpStrategyEpoch(gameId)
      logger.info('settings', '记忆策略已保存', { gameId, detail: { strategy } })
      return { ok: true, memoryStrategy: result.memoryStrategy }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存记忆策略失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setAutoSummarize(gameId, enabled) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (typeof enabled !== 'boolean') throw new Error('自动整理开关必须是布尔值。')
      await saveGameDataMerged(gameId, { autoSummarize: enabled })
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
      if (running.has(gameId) || hasActiveLlmRecall(gameId) || resetting.has(gameId)) {
        autoWake.add(gameId)
        await sleep(retryDelay)
        continue
      }
      try {
        const result = await summarize(gameId, { auto: true })
        if (result?.batchRemaining) autoWake.add(gameId)
        if (result?.added > 0) {
          logger.info('auto', '自动整理完成', {
            gameId,
            detail: { added: result.added, throughTurn: result.throughTurn, updatedSheets: result.updatedSheets },
          })
        }
      } catch (error) {
        if (error?.code === 'SHUJUKU_COMPACTION_STOPPED') {
          logger.info('auto', '自动整理已中止，结果未保存', { gameId })
        } else {
          logger.warn('auto', '自动整理未完成', { gameId, detail: errorDetail(error) })
        }
        if (running.has(gameId) || hasActiveLlmRecall(gameId) || resetting.has(gameId)) {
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
    const hostStatus = await readHostStatus(gameId)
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

  async function runLlmRecall({ gameId, anchor, rows, input, signal }) {
    const built = buildRecallPrompt({ rows, input, limit: LLM_RECALL_DEFAULT_LIMIT })
    const publicBase = {
      candidateCount: built.candidateCount,
      catalogChars: built.catalogChars,
      selected: [],
      elapsedMs: 0,
    }
    if (built.candidateCount === 0) {
      return { ok: true, recall: { selected: [] }, public: { ...publicBase, status: 'ok', reason: 'empty_catalog' } }
    }
    if (disposed) {
      return { ok: false, recall: null, public: { ...publicBase, status: 'failed', reason: 'aborted' } }
    }
    if (typeof tavern.runTask !== 'function') {
      return { ok: false, recall: null, public: { ...publicBase, status: 'failed', reason: 'host_run_task_unavailable' } }
    }
    if (signal?.aborted) {
      return { ok: false, recall: null, public: { ...publicBase, status: 'failed', reason: 'aborted' } }
    }
    const startedAt = Date.now()
    const controller = new AbortController()
    let timeoutId = null
    let externalAbortHandler = null
    registerLlmRecall(gameId, controller)
    try {
      if (typeof signal?.addEventListener === 'function') {
        externalAbortHandler = () => controller.abort(Object.assign(new Error('LLM 召回已取消'), { code: 'aborted' }))
        if (signal.aborted) externalAbortHandler()
        else signal.addEventListener('abort', externalAbortHandler, { once: true })
      }
      const abortPromise = new Promise((_, reject) => {
        const rejectFromAbort = () => {
          const reason = controller.signal.reason
          reject(reason instanceof Error ? reason : Object.assign(new Error('LLM 召回已取消'), { code: 'aborted' }))
        }
        if (controller.signal.aborted) rejectFromAbort()
        else controller.signal.addEventListener('abort', rejectFromAbort, { once: true })
      })
      const taskPromise = Promise.resolve().then(() => tavern.runTask({
        gameId,
        prompt: built.prompt,
        taskName: 'memory-recall-llm',
        title: 'LLM 逻辑召回',
        turn: anchor.turn,
        signal: controller.signal,
      }))
      taskPromise.catch(() => {})
      timeoutId = setTimeout(() => {
        controller.abort(Object.assign(new Error('LLM 召回超时'), { code: 'timeout' }))
      }, LLM_RECALL_TIMEOUT_MS)
      const result = await Promise.race([taskPromise, abortPromise])
      const elapsedMs = Date.now() - startedAt
      if (disposed) {
        return { ok: false, recall: null, public: { ...publicBase, status: 'failed', reason: 'aborted', elapsedMs } }
      }
      const parsed = parseRecallResponse({ text: result?.text, rows, limit: LLM_RECALL_DEFAULT_LIMIT })
      if (!parsed.ok) {
        return {
          ok: false,
          recall: null,
          public: { ...publicBase, status: 'failed', reason: parsed.reason, elapsedMs },
        }
      }
      return {
        ok: true,
        recall: { selected: parsed.selected },
        public: { ...publicBase, status: 'ok', selected: parsed.selected, elapsedMs },
      }
    } catch (error) {
      const elapsedMs = Date.now() - startedAt
      const reason = error?.code === 'timeout'
        ? 'timeout'
        : (error?.code === 'aborted' || signal?.aborted || disposed ? 'aborted' : 'model_call_failed')
      logger.warn('inject', 'LLM 逻辑召回失败，回退经典注入', {
        gameId,
        detail: { reason, elapsedMs, error: errorDetail(error) },
      })
      return { ok: false, recall: null, public: { ...publicBase, status: 'failed', reason, elapsedMs } }
    } finally {
      if (timeoutId) clearTimeout(timeoutId)
      if (signal && externalAbortHandler) {
        try { signal.removeEventListener('abort', externalAbortHandler) } catch { /* ignore */ }
      }
      unregisterLlmRecall(gameId, controller)
    }
  }

  async function buildPromptChunks(gameId, context = {}) {
    const planEpoch = strategyEpochFor(gameId)
    const planGateEpoch = globalGateEpoch
    const planIsStale = () => disposed
      || strategyEpochFor(gameId) !== planEpoch
      || globalGateEpoch !== planGateEpoch
    const stalePlanError = () => Object.assign(new Error('记忆策略或接管开关已变化，丢弃旧的本轮计划。'), { code: 'stale_plan' })
    const anchor = await getAnchor(gameId)
    if (anchor.turn < 1) return []
    const chronicle = await loadChronicle(gameId, anchor)
    const strategyRead = await readMemoryStrategy(gameId)
    const memoryStrategy = strategyRead.strategy
    let templateReadFailed = false
    let resolvedTemplate
    try {
      resolvedTemplate = await resolveGameTemplate(gameId)
    } catch {
      templateReadFailed = true
      resolvedTemplate = { template: defaultTemplate() }
    }
    const disabled = await readDisabledTablesForInjection(gameId)
    const scanText = await readRecentScanText(gameId, anchor, context.input)
    // 读取剧情与本局设置期间策略或接管开关可能已变化：在触发模型调用前再检查一次，
    // 避免关闭总开关/本局开关后仍发出召回的默认模型请求。
    if (disposed) return []
    if (planIsStale()) throw stalePlanError()
    const snapshot = {
      ...chronicle,
      // 视图拿到全部纪要与归纳事实；经典策略自己跳过已归纳行，其他策略可以自行决定是否取用。
      chronicle: { rows: chronicle.rows },
      consolidatedRowIds: chronicle.consolidatedRowIds,
      hiddenRowIds: chronicle.hiddenRowIds,
      bigSummaries: chronicle.bigSummaries,
      template: resolvedTemplate.template,
      customTables: { ...initialCustomTables(resolvedTemplate.template), ...(chronicle.customTables || {}) },
    }
    let effectiveStrategy = 'classic'
    let recall = null
    let llmRecallInfo = null
    let fallback = null
    let requestedStrategy = memoryStrategy
    if (strategyRead.readFailed) {
      requestedStrategy = 'unknown'
      fallback = { from: 'memory-strategy', to: 'classic', reason: 'strategy_read_failed' }
    }
    if (memoryStrategy === 'llm') {
      if (templateReadFailed || !isBuiltinSheetActive(resolvedTemplate.template, 'chronicle')) {
        // 模板读取失败时无法确认纪要表是否启用，保守跳过召回；纪要表明确未启用时同样跳过。
        // 两种情况下都不调用默认模型，其它来源仍按 LLM 策略处理（不注入大总结）。
        effectiveStrategy = 'llm'
        recall = { selected: [] }
        llmRecallInfo = {
          status: 'ok',
          reason: templateReadFailed ? 'template_read_failed' : 'chronicle_disabled',
          candidateCount: 0,
          catalogChars: 0,
          selected: [],
          elapsedMs: 0,
        }
      } else {
        const recalled = await runLlmRecall({
          gameId,
          anchor,
          rows: chronicle.rows,
          input: context.input,
          signal: context.signal,
        })
        llmRecallInfo = recalled.public
        if (recalled.ok) {
          effectiveStrategy = 'llm'
          recall = recalled.recall
        } else {
          fallback = { from: 'llm', to: 'classic', reason: recalled.public.reason }
        }
      }
    }
    if (disposed) return []
    if (planIsStale()) throw stalePlanError()
    const view = buildMemoryView({ snapshot, disabled, scanText, strategy: effectiveStrategy, recall })
    const chunks = view.chunks
    const receipt = {
      ...view.receipt,
      ...(requestedStrategy !== 'classic' || fallback ? { requestedStrategy } : {}),
      ...(llmRecallInfo ? { llmRecall: llmRecallInfo } : {}),
      ...(fallback ? { fallback } : {}),
    }
    recordMemoryReceipt(gameId, context, anchor, receipt)
    if (chunks.length > 0) {
      logger.info('inject', '注入数据库内容', {
        gameId,
        detail: {
          turn: anchor.turn,
          strategy: view.strategy,
          ...(requestedStrategy !== 'classic' || fallback ? { requestedStrategy } : {}),
          ...(fallback ? { fallback: fallback.reason } : {}),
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

  // 本轮记忆账单：进程内按局保留最近 50 条（按 turn + storyTurn 覆盖同一条），最多保留 200 个有账单的对局。
  // 账单只是观测信息，任何记录或克隆失败都不能影响正文注入。
  function recordMemoryReceipt(gameId, context, anchor, receipt) {
    if (!receipt || disposed) return
    try {
      const turn = Number.isSafeInteger(context?.turn) ? context.turn : anchor.turn
      const storyTurn = Number.isSafeInteger(context?.storyTurn) ? context.storyTurn : null
      const entry = {
        ...structuredClone(receipt),
        gameId,
        turn,
        storyTurn,
        recordedAt: new Date().toISOString(),
      }
      const list = memoryReceipts.get(gameId) ?? []
      const index = list.findIndex(item => item.turn === turn && item.storyTurn === storyTurn)
      if (index >= 0) list[index] = entry
      else list.push(entry)
      if (list.length > MEMORY_RECEIPT_LIMIT) list.splice(0, list.length - MEMORY_RECEIPT_LIMIT)
      // 重新插入使最近有账单的对局排到 Map 末尾，超过对局上限时淘汰最久未用的。
      memoryReceipts.delete(gameId)
      memoryReceipts.set(gameId, list)
      if (memoryReceipts.size > MEMORY_RECEIPT_MAX_GAMES) {
        const oldest = memoryReceipts.keys().next().value
        if (oldest !== undefined && oldest !== gameId) memoryReceipts.delete(oldest)
      }
    } catch (error) {
      logger.warn('inject', '记录每轮记忆账单失败（不影响注入）', { gameId, detail: errorDetail(error) })
    }
  }

  function promptPlanKey(gameId, context = {}) {
    try {
      return JSON.stringify([gameId, strategyEpochFor(gameId), globalGateEpoch, context.turn ?? null, context.storyTurn ?? null, typeof context.input === 'string' ? context.input : ''])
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
    const gateEpochBefore = globalGateEpoch
    const strategyEpochBefore = strategyEpochFor(gameId)
    const hostStatus = await readHostStatus(gameId)
    if (!hostStatus.allowed) return ''
    // readHostStatus 内部可能等待宿主读取；若期间接管开关或策略已变化，这次回调用旧门控结果作废。
    if (globalGateEpoch !== gateEpochBefore || strategyEpochFor(gameId) !== strategyEpochBefore) return ''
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
    const hostStatus = await readHostStatus(context.gameId)
    if (!hostStatus.allowed) return null
    try {
      context?.signal?.throwIfAborted?.()
    } catch {
      return null
    }
    const prefs = await readClassicPrefs()
    return prefs.ok ? prefs.settings.historyRounds : null
  }

  // ── 模板、锁定与更新配置接口 ──

  async function readTemplates(gameId) {
    try {
      const root = await readPluginRoot()
      const library = readTemplateLibraryFromPluginData(root)
      const game = gameId ? await readGameDataRaw(gameId) : {}
      const resolved = resolveTemplateForGame(root, game, library)
      return {
        ok: true,
        activePreset: library.activePreset,
        presets: Object.entries(library.presets).map(([name, template]) => ({ name, template })),
        gameMode: resolved.mode,
        gamePresetName: resolved.presetName,
        template: resolved.template,
      }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function saveTemplatePreset({ name, template, activate = false } = {}) {
    try {
      const presetName = String(name || '').trim()
      if (!presetName || presetName.length > 40) throw new Error('模板名称须为 1–40 字。')
      if (presetName === DEFAULT_TEMPLATE_NAME) throw new Error('默认模板不能覆盖，请换一个名称。')
      const normalized = normalizeTemplate(template)
      await updatePluginDataRoot(current => {
        const library = readTemplateLibraryFromPluginData(current)
        library.presets[presetName] = normalized
        if (activate === true || !library.activePreset) library.activePreset = presetName
        if (library.activePreset !== DEFAULT_TEMPLATE_NAME && !library.presets[library.activePreset]) library.activePreset = presetName
        return writeTemplateLibraryToPluginData(current, library)
      })
      logger.info('template', '模板预设已保存', { detail: { name: presetName, sheets: normalized.sheets.length } })
      return { ok: true, name: presetName }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('template', '保存模板预设失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function deleteTemplatePreset(name) {
    try {
      const presetName = String(name || '').trim()
      if (!presetName) throw new Error('缺少模板名称。')
      if (presetName === DEFAULT_TEMPLATE_NAME) throw new Error('默认模板不能删除。')
      await updatePluginDataRoot(current => {
        const library = readTemplateLibraryFromPluginData(current)
        delete library.presets[presetName]
        if (library.activePreset === presetName) library.activePreset = DEFAULT_TEMPLATE_NAME
        return writeTemplateLibraryToPluginData(current, library)
      })
      return { ok: true, name: presetName }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function setActiveTemplatePreset(name) {
    try {
      const presetName = String(name || '').trim() || DEFAULT_TEMPLATE_NAME
      const root = await readPluginRoot()
      const library = readTemplateLibraryFromPluginData(root)
      if (presetName !== DEFAULT_TEMPLATE_NAME && !library.presets[presetName]) throw new Error(`模板预设不存在：${presetName}。`)
      library.activePreset = presetName
      await updatePluginDataRoot(current => writeTemplateLibraryToPluginData(current, { ...readTemplateLibraryFromPluginData(current), activePreset: presetName }))
      logger.info('template', '已设置全局默认模板', { detail: { name: presetName } })
      return { ok: true, activePreset: presetName }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function setGameTemplate(gameId, { mode = 'inherit', presetName = '', template, confirm = false } = {}) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (!['inherit', 'preset', 'override'].includes(mode)) throw new Error('模板作用域无效。')
      ensureCapabilities()
      const root = await readPluginRoot()
      const library = readTemplateLibraryFromPluginData(root)
      const game = await readGameDataRaw(gameId)
      const oldResolved = resolveTemplateForGame(root, game, library)
      const anchor = await getAnchor(gameId)
      let newTemplate
      let selection
      if (mode === 'override') {
        newTemplate = template ? normalizeTemplate(template) : oldResolved.template
        selection = { mode: 'override', snapshot: newTemplate }
      } else if (mode === 'preset') {
        const name = String(presetName || '').trim()
        const preset = library.presets[name]
        if (!preset) throw new Error(`模板预设不存在：${name || '（空）'}。`)
        newTemplate = normalizeTemplate(preset, { fallbackName: name })
        selection = { mode: 'preset', presetName: name }
      } else {
        newTemplate = globalTemplateFromLibrary(library, library.activePreset)
        selection = { mode: 'inherit' }
      }
      const migrated = migrateTablesForTemplate({ oldTables: {}, oldTemplate: oldResolved.template, newTemplate })
      void migrated
      let migration
      if (anchor.turn >= 1) {
        const hostRecords = await readRecordsAtAnchor(gameId, anchor)
        const anchorHost = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
        const oldTables = anchorHost ? unpackTurnData(anchorHost.data) : {}
        migration = migrateTablesForTemplate({ oldTables, oldTemplate: oldResolved.template, newTemplate })
        if (migration.dropped.length > 0 && confirm !== true) {
          const error = new Error(`切换模板会从当前视图移除以下自定义表：${migration.dropped.join('、')}。确认后再次切换。`)
          error.code = 'SHUJUKU_TEMPLATE_CONFIRM'
          throw error
        }
        if (anchor.generating || anchor.settling || anchor.busy) throw new Error('当前对局正在生成或结算，请稍后再切换模板。')
        const nextTables = { ...oldTables, [CUSTOM_TABLES_KEY]: migration.tables[CUSTOM_TABLES_KEY] }
        const saveData = packTurnData(nextTables)
        if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) throw new Error('切换模板后的按轮数据超过宿主单轮 64 KB 存储上限，未写入。')
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      }
      await saveGameDataMerged(gameId, { template: selection })
      logger.info('template', '对局模板已切换', {
        gameId,
        detail: { mode, presetName: selection.presetName || '', carried: migration?.carried ?? [], added: migration?.added ?? [], dropped: migration?.dropped ?? [] },
      })
      return { ok: true, mode, template: newTemplate, ...(migration ? { carried: migration.carried, added: migration.added, dropped: migration.dropped } : {}) }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function updateCustomTableState(gameId, tableKey, rows) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置数据，请稍后再编辑自定义表。')
      if (running.has(gameId) || hasActiveLlmRecall(gameId)) throw new Error('正在整理数据，请稍后再编辑自定义表。')
      ensureCapabilities()
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) throw new Error('当前对局还没有可以保存数据的轮次。')
      const resolved = await resolveGameTemplate(gameId)
      const def = customSheets(resolved.template).find(sheet => sheet.key === tableKey)
      if (!def) throw new Error('这张自定义表不在当前模板中。')
      const normalized = normalizeCustomRows(def, Array.isArray(rows) ? rows : [])
      const used = []
      for (const row of normalized) {
        if (!row[ROW_ID_FIELD]) row[ROW_ID_FIELD] = makeCustomRowId(used)
        used.push(row)
      }
      const chronicle = await loadChronicle(gameId, anchor)
      const oldTables = { [CUSTOM_TABLES_KEY]: chronicle.customTables || {} }
      const nextTables = { [CUSTOM_TABLES_KEY]: { ...oldTables[CUSTOM_TABLES_KEY], [tableKey]: { rows: normalized } } }
      await guardManualLocks(gameId, oldTables, nextTables)
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const merged = { ...(hostRecord ? unpackTurnData(hostRecord.data) : {}), [CUSTOM_TABLES_KEY]: nextTables[CUSTOM_TABLES_KEY] }
      const saveData = packTurnData(merged)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      logger.info('custom', '自定义表已保存', { gameId, detail: { table: def.name, rows: normalized.length } })
      return { ok: true, table: tableKey, rows: normalized.length }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('custom', '保存自定义表失败', { gameId, detail: { table: tableKey, error: errorDetail(friendly) } })
      throw friendly
    }
  }

  async function readUpdateConfig(gameId) {
    try {
      const root = await readPluginRoot()
      const settings = normalizeUpdateSettings(root?.updateSettings)
      const game = gameId ? await readGameDataRaw(gameId) : {}
      const resolved = gameId ? await resolveGameTemplate(gameId, game) : { template: globalTemplateFromLibrary(readTemplateLibraryFromPluginData(root), readTemplateLibraryFromPluginData(root).activePreset) }
      return {
        ok: true,
        settings,
        manualSelectedTables: normalizeManualSelection(game.manualSelectedTables),
        sheets: (resolved.template.sheets || []).map(sheet => ({ key: sheet.key, name: sheet.name, builtin: sheet.builtin, update: normalizeSheetUpdate(sheet.update) })),
        locks: normalizeLocks(game.locks),
      }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function setUpdateSettings(patch) {
    try {
      const validated = validateUpdateSettingsPatch(patch)
      const root = await readPluginRoot()
      const next = { ...normalizeUpdateSettings(root?.updateSettings), ...validated }
      await updatePluginDataRoot(current => ({ ...(isPlainObject(current) ? current : {}), updateSettings: next }))
      logger.info('settings', '更新配置已保存', { detail: next })
      return { ok: true, ...next }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('settings', '保存更新配置失败', { detail: errorDetail(friendly) })
      throw friendly
    }
  }

  async function setManualSelectedTables(gameId, sheetKeys) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (!Array.isArray(sheetKeys)) throw new Error('手动整理选表必须是表标识数组。')
      const resolved = await resolveGameTemplate(gameId)
      const valid = new Set((resolved.template.sheets || []).flatMap(sheet => [sheet.key, sheet.name]))
      const selected = normalizeManualSelection(sheetKeys)
      const unknown = selected.filter(key => !valid.has(key))
      if (unknown.length > 0) throw new Error(`模板中没有这些表：${unknown.join('、')}。`)
      const canonical = selected.map(key => (resolved.template.sheets || []).find(sheet => sheet.key === key || sheet.name === key)?.key || key)
      await saveGameDataMerged(gameId, { manualSelectedTables: [...new Set(canonical)] })
      logger.info('settings', '手动整理选表已保存', { gameId, detail: { selected: canonical } })
      return { ok: true, manualSelectedTables: [...new Set(canonical)] }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function readGameLocks(gameId) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      return { ok: true, locks: await readLocks(gameId) }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function setGameLocks(gameId, rawLocks) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (!isPlainObject(rawLocks)) throw new Error('锁定数据必须是对象。')
      const resolved = await resolveGameTemplate(gameId)
      const valid = new Set((resolved.template.sheets || []).map(sheet => sheet.key))
      const normalized = normalizeLocks(rawLocks)
      for (const sheetKey of Object.keys(normalized)) {
        if (!valid.has(sheetKey)) throw new Error(`当前模板中没有表 ${sheetKey}。`)
      }
      await saveGameDataMerged(gameId, { locks: normalized })
      logger.info('lock', '表格锁定已保存', { gameId, detail: { sheets: Object.keys(normalized) } })
      return { ok: true, locks: normalized }
    } catch (error) {
      throw friendlyError(error)
    }
  }

  async function setGameLock(gameId, { sheetKey, scope, rowId = '', col = '', locked } = {}) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (!['row', 'col', 'cell'].includes(scope)) throw new Error('锁定范围无效。')
      if (typeof locked !== 'boolean') throw new Error('锁定状态必须是布尔值。')
      const resolved = await resolveGameTemplate(gameId)
      const sheet = (resolved.template.sheets || []).find(item => item.key === sheetKey)
      if (!sheet) throw new Error('这张表不在当前模板中。')
      const locks = await readLocks(gameId)
      const bucket = locks[sheetKey] ? { ...locks[sheetKey], rows: [...locks[sheetKey].rows], cols: [...locks[sheetKey].cols], cells: locks[sheetKey].cells.map(pair => [...pair]) } : { rows: [], cols: [], cells: [] }
      const rid = String(rowId || '').trim()
      const column = String(col || '').trim()
      const add = (list, value) => (list.includes(value) ? list : [...list, value])
      const remove = (list, value) => list.filter(item => item !== value)
      if (scope === 'row') {
        if (!rid) throw new Error('行锁定缺少行标识。')
        bucket.rows = locked ? add(bucket.rows, rid) : remove(bucket.rows, rid)
      } else if (scope === 'col') {
        if (!column) throw new Error('列锁定缺少列标识。')
        bucket.cols = locked ? add(bucket.cols, column) : remove(bucket.cols, column)
      } else {
        if (!rid || !column) throw new Error('单元格锁定缺少行或列标识。')
        const has = bucket.cells.some(pair => pair[0] === rid && pair[1] === column)
        bucket.cells = locked ? (has ? bucket.cells : [...bucket.cells, [rid, column]]) : bucket.cells.filter(pair => !(pair[0] === rid && pair[1] === column))
      }
      const next = { ...locks }
      if (bucket.rows.length || bucket.cols.length || bucket.cells.length) next[sheetKey] = bucket
      else delete next[sheetKey]
      await saveGameDataMerged(gameId, { locks: next })
      logger.info('lock', locked ? '已锁定表格内容' : '已解除表格锁定', { gameId, detail: { sheet: sheet.name, scope, rowId: rid, col: column } })
      return { ok: true, locks: next }
    } catch (error) {
      const friendly = friendlyError(error)
      logger.error('lock', '保存表格锁定失败', { gameId, detail: errorDetail(friendly) })
      throw friendly
    }
  }

  function readLogs({ limit = 100 } = {}) {
    const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 100
    return { entries: logger.entries({ limit: safeLimit }) }
  }

  function readMemoryReceipts({ gameId, limit = 50 } = {}) {
    if (typeof gameId !== 'string' || !gameId) return { entries: [] }
    const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50
    const list = memoryReceipts.get(gameId) || []
    return { entries: structuredClone(list.slice(-safeLimit)) }
  }

  function dispose() {
    disposed = true
    autoWake.clear()
    for (const controller of running.values()) {
      try { controller.abort() } catch { /* ignore */ }
    }
    running.clear()
    for (const gameId of [...activeLlmRecalls.keys()]) abortLlmRecallsForGame(gameId)
    activeLlmRecalls.clear()
    resetting.clear()
    pendingPromptPlans.clear()
    memoryReceipts.clear()
    strategyEpochs.clear()
  }

  return {
    readHostStatus,
    resolveCompactionPolicy,
    readCompactionSettings,
    setCompactionMaster,
    setGameCompactionEnabled,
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
    setMemoryStrategy,
    readClassicSettings,
    setClassicSettings,
    readInjectionSettings,
    setInjectionEnabled,
    handleTurnSettled,
    renderPromptSection,
    resolveHistoryWindow,
    readTemplates,
    saveTemplatePreset,
    deleteTemplatePreset,
    setActiveTemplatePreset,
    setGameTemplate,
    updateCustomTableState,
    readUpdateConfig,
    setUpdateSettings,
    setManualSelectedTables,
    readGameLocks,
    setGameLock,
    setGameLocks,
    readLogs,
    readMemoryReceipts,
    dispose,
    isBusy: gameId => running.has(gameId) || hasActiveLlmRecall(gameId) || resetting.has(gameId),
  }
}

export { RECORD_VERSION }
