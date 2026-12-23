// shujuku 首版宿主侧服务：只做纪要表，手动整理、按轮增量保存、编辑与下一轮注入。
// 只调用 DSH Tavern 公开插件接口（ctx.tavern）；不读写宿主文件或数据目录。
import { createLogger } from './logger.mjs'
import { currentGlobalStateFromHost, normalizeGlobalState } from './global-state.mjs'
import { currentProtagonistFromHost, normalizeProtagonistInfo } from './protagonist.mjs'
import { currentOptionsFromHost, normalizeOptionsInfo } from './options.mjs'
import { currentProtagonistSkillsFromHost, normalizeProtagonistSkills } from './skills.mjs'
import { currentInventoryFromHost, normalizeInventory } from './inventory.mjs'
import { currentQuestsFromHost, normalizeQuests } from './quests.mjs'
import { currentImportantCharactersFromHost, normalizeImportantCharacters, renderImportantCharactersSection } from './characters.mjs'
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
  renderChronicleSection,
  validateDeltaData,
} from './chronicle.mjs'

export const HANDLER_PREFIX = 'shujuku/'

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
  let disposed = false
  const retryDelay = Number.isFinite(autoRetryDelayMs) && autoRetryDelayMs >= 0 ? autoRetryDelayMs : 800
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  function supportsTurnDataPage() {
    return tavern.capabilities?.turnDataPage === 1 && typeof tavern.listTurnData === 'function'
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
    return {
      ...chronicle,
      hostRecords,
      globalState: currentGlobalStateFromHost(hostRecords),
      protagonist: currentProtagonistFromHost(hostRecords),
      options: currentOptionsFromHost(hostRecords),
      protagonistSkills: currentProtagonistSkillsFromHost(hostRecords),
      inventory: currentInventoryFromHost(hostRecords),
      quests: currentQuestsFromHost(hostRecords),
      importantCharacters: currentImportantCharactersFromHost(hostRecords),
    }
  }

  async function readView(gameId) {
    try {
      const anchor = await getAnchor(gameId)
      const busy = Boolean(anchor.generating || anchor.settling || anchor.busy)
      if (anchor.turn < 1) {
        return { gameId, turn: anchor.turn, textVersion: anchor.textVersion ?? null, rows: [], coveredThrough: 0, busy, globalState: null, protagonist: null, options: null, protagonistSkills: null, inventory: null, quests: null, importantCharacters: null }
      }
      const chronicle = await loadChronicle(gameId, anchor)
      return {
        gameId,
        turn: anchor.turn,
        textVersion: anchor.textVersion,
        rows: chronicle.rows,
        coveredThrough: chronicle.coveredThrough,
        busy,
        globalState: chronicle.globalState,
        protagonist: chronicle.protagonist,
        options: chronicle.options,
        protagonistSkills: chronicle.protagonistSkills,
        inventory: chronicle.inventory,
        quests: chronicle.quests,
        importantCharacters: chronicle.importantCharacters,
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
      ensureCapabilities()
      if (typeof tavern.runTask !== 'function') throw new Error('当前宿主未开放后台任务接口，无法整理纪要。')
      const anchor = await getAnchor(gameId)
      if (anchor.generating || anchor.settling || anchor.busy) {
        throw new Error('当前对局正在生成或结算，请稍后再整理纪要。')
      }
      if (anchor.turn < 1) throw new Error('当前对局还没有可以整理的剧情。')

      const chronicle = await loadChronicle(gameId, anchor)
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
        rows: chronicle.rows,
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
            const candidateGlobalState = args?.global_state === undefined || args?.global_state === null
              ? null
              : normalizeGlobalState(args.global_state)
            const candidateProtagonist = args?.protagonist === undefined || args?.protagonist === null
              ? null
              : normalizeProtagonistInfo(args.protagonist)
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
              : normalizeImportantCharacters(args.important_characters)
            submittedRows = candidateRows
            submittedGlobalState = candidateGlobalState
            submittedProtagonist = candidateProtagonist
            submittedOptions = candidateOptions
            submittedSkills = candidateSkills
            submittedInventory = candidateInventory
            submittedQuests = candidateQuests
            submittedCharacters = candidateCharacters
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
        title: '整理纪要',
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
      if (activeRecords.length === 0) {
        logger.info('reset', '没有可清空的纪要', { gameId })
        return { ok: true, cleared: 0, clearedRows: 0 }
      }
      logger.info('reset', '开始重置本局纪要', {
        gameId,
        detail: {
          turn: anchor.turn,
          textVersion: anchor.textVersion,
          records: activeRecords.length,
          rows: chronicle.rows.length,
        },
      })
      let cleared = 0
      let clearedRows = 0
      for (const record of activeRecords) {
        const hostRecord = findHostRecord(chronicle.hostRecords, record.turn, record.textVersion)
        const nextTables = {
          ...(hostRecord ? unpackTurnData(hostRecord.data) : {}),
          chronicle: createClearedRecord(),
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
      logger.info('reset', '已清空本局纪要', {
        gameId,
        detail: { clearedRecords: cleared, clearedRows, turn: anchor.turn },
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
          }
        : {}
      const merged = { ...base }
      for (const key of ['char_name', 'gender_age', 'appearance', 'occupation', 'past_experience', 'personality']) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) merged[key] = patch[key]
      }
      const normalized = normalizeProtagonistInfo(merged)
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
      const normalized = normalizeImportantCharacters(rows)
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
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

  async function restoreTablesState(gameId, exported) {
    try {
      if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
      if (resetting.has(gameId)) throw new Error('正在重置纪要，请稍后再导入表格。')
      if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再导入表格。')
      if (!exported || typeof exported !== 'object' || Array.isArray(exported)) throw new Error('导入数据无效。')
      if (exported.schema !== 'shujuku-data-export' || exported.version !== 1) throw new Error('导入数据格式不受支持。')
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
      if (restoredKeys.length === 0) throw new Error('导入数据中没有可恢复的表格快照。')
      const hostRecords = await readRecordsAtAnchor(gameId, anchor)
      const hostRecord = findHostRecord(hostRecords, anchor.turn, anchor.textVersion)
      const tables = hostRecord
        ? { ...unpackTurnData(hostRecord.data), ...restored }
        : { ...restored }
      const saveData = packTurnData(tables)
      if (recordByteLength(saveData) > MAX_TURN_RECORD_BYTES) {
        throw new Error('保存后的按轮数据超过宿主单轮 64 KB 存储上限。')
      }
      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data: saveData })
      } catch (error) {
        throw friendlyError(error)
      }
      logger.info('import', '表格数据已恢复', { gameId, detail: { turn: anchor.turn, tables: restoredKeys } })
      return { ok: true, restored: restoredKeys.length }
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

  // 每轮准备正文请求时调用：读当前剧情线的纪要表，渲染为最近窗口。
  async function renderPromptSection(gameId) {
    if (!supportsTurnDataPage() || typeof tavern.getTurnState !== 'function') return ''
    try {
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) return ''
      const chronicle = await loadChronicle(gameId, anchor)
      // 重要角色表默认随正文注入（与纪要合并为同一个 turnSection，总长不超过宿主 8000 字上限）。
      const characterText = renderImportantCharactersSection(chronicle.importantCharacters?.rows)
      const remainingChars = 8000 - (characterText ? characterText.length + 2 : 0)
      const chronicleText = remainingChars > 0
        ? renderChronicleSection(chronicle.rows, { maxChars: remainingChars })
        : ''
      const text = [chronicleText, characterText].filter(Boolean).join('\n\n')
      if (text) {
        logger.info('inject', '注入纪要段落', {
          gameId,
          detail: {
            turn: anchor.turn,
            rows: chronicle.rows.length,
            characters: chronicle.importantCharacters?.rows.length ?? 0,
            chars: text.length,
          },
        })
      }
      return text
    } catch (error) {
      // 注入失败不应影响正文生成；宿主会跳过空段落，这里留下日志便于排查。
      logger.warn('inject', '读取纪要失败，本轮不注入', { gameId, detail: errorDetail(error) })
      return ''
    }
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
    readView,
    summarize,
    updateRow,
    deleteRow,
    reset,
    updateGlobalState,
    updateProtagonistState,
    updateOptionsState,
    updateSkillsState,
    updateInventoryState,
    updateQuestsState,
    updateCharactersState,
    restoreTablesState,
    readSettings,
    setAutoSummarize,
    handleTurnSettled,
    renderPromptSection,
    readLogs,
    dispose,
    isBusy: gameId => running.has(gameId) || resetting.has(gameId),
  }
}

export { RECORD_VERSION }
