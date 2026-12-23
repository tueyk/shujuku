// shujuku 首版宿主侧服务：只做纪要表，手动整理、按轮增量保存、编辑与下一轮注入。
// 只调用 DSH Tavern 公开插件接口（ctx.tavern）；不读写宿主文件或数据目录。
import {
  RECORD_VERSION,
  MAX_TURN_RECORD_BYTES,
  SUMMARY_TOOL_NAME,
  applyRowEditToRecords,
  buildDeltaRecord,
  buildSummaryPrompt,
  buildSummaryToolSchema,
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

export function createChronicleService(tavern) {
  const running = new Map()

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
    const rawRecords = await readRecordsAtAnchor(gameId, anchor)
    return reconstructChronicle(rawRecords)
  }

  async function readView(gameId) {
    const anchor = await getAnchor(gameId)
    const busy = Boolean(anchor.generating || anchor.settling || anchor.busy)
    if (anchor.turn < 1) {
      return { gameId, turn: anchor.turn, textVersion: anchor.textVersion ?? null, rows: [], coveredThrough: 0, busy }
    }
    const chronicle = await loadChronicle(gameId, anchor)
    return {
      gameId,
      turn: anchor.turn,
      textVersion: anchor.textVersion,
      rows: chronicle.rows,
      coveredThrough: chronicle.coveredThrough,
      busy,
    }
  }

  async function readStoryTurns(gameId, fromTurn, toTurn) {
    if (typeof tavern.getHistory !== 'function') throw new Error('当前宿主未开放剧情读取接口。')
    const byTurn = new Map()
    for (let start = fromTurn; start <= toTurn; start += 50) {
      const end = Math.min(toTurn, start + 49)
      const chunk = await tavern.getHistory({ gameId, from: start, to: end })
      if (!Array.isArray(chunk)) continue
      for (const item of chunk) {
        if (!item || !Number.isSafeInteger(item.turn)) continue
        if (item.turn < fromTurn || item.turn > toTurn) continue
        byTurn.set(item.turn, item)
      }
    }
    const result = []
    for (let turn = fromTurn; turn <= toTurn; turn += 1) {
      const item = byTurn.get(turn)
      if (!item) throw new Error(`读取第 ${turn} 轮剧情失败，未写入任何纪要。`)
      const text = String(item.text ?? item.rawText ?? '').trim()
      if (!text) throw new Error(`第 ${turn} 轮正文为空，未写入任何纪要。`)
      result.push({ turn, input: String(item.input ?? ''), text })
    }
    return result
  }

  async function summarize(gameId) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (running.has(gameId)) throw new Error('这一局正在整理纪要，请稍候。')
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
        return { ok: true, added: 0, throughTurn: chronicle.coveredThrough, message: '没有新的剧情需要整理。' }
      }

      const storyTurns = await readStoryTurns(gameId, fromTurn, anchor.turn)
      const prompt = buildSummaryPrompt({
        rows: chronicle.rows,
        storyTurns,
        fromTurn,
        toTurn: anchor.turn,
      })

      let submitted = null
      let lastValidationError = ''
      const tool = {
        name: SUMMARY_TOOL_NAME,
        description: '提交本次整理出的纪要行。全部合法时返回 ok=true；校验失败时按错误修正后重新调用。',
        parameters: buildSummaryToolSchema(),
        async execute(args) {
          try {
            if (submitted) throw new Error('本次已经提交过纪要，不能重复提交。')
            submitted = normalizeNewRows(args?.rows)
            return { ok: true, count: submitted.length }
          } catch (error) {
            lastValidationError = String(error?.message || error)
            return { ok: false, error: lastValidationError }
          }
        },
      }

      await tavern.runTask({
        gameId,
        prompt,
        tools: [tool],
        taskName: 'chronicle-summary',
        title: '整理纪要',
        turn: anchor.turn,
        signal: controller.signal,
      })

      if (!submitted) {
        throw new Error(lastValidationError
          ? `模型提交的纪要未通过校验：${lastValidationError}`
          : '模型没有提交纪要，本次未写入。')
      }

      const data = buildDeltaRecord({
        existingRows: chronicle.rows,
        newRows: submitted,
        throughTurn: anchor.turn,
      })
      validateDeltaData(data)
      if (recordByteLength(data) > MAX_TURN_RECORD_BYTES) {
        throw new Error('本次整理产生的纪要记录超过宿主单轮 64 KB 存储上限。')
      }

      try {
        await tavern.saveTurnData({ gameId, turn: anchor.turn, textVersion: anchor.textVersion, data })
      } catch (error) {
        throw friendlyError(error)
      }
      return { ok: true, added: submitted.length, throughTurn: anchor.turn }
    } catch (error) {
      throw friendlyError(error)
    } finally {
      if (running.get(gameId) === controller) running.delete(gameId)
    }
  }

  async function updateRow(gameId, codeIndex, patch) {
    if (typeof gameId !== 'string' || !gameId) throw new Error('缺少对局标识。')
    if (running.has(gameId)) throw new Error('正在整理纪要，请稍后再编辑。')
    ensureCapabilities()
    const anchor = await getAnchor(gameId)
    if (anchor.turn < 1) throw new Error('当前对局还没有纪要。')
    const rawRecords = await readRecordsAtAnchor(gameId, anchor)
    const updated = applyRowEditToRecords(rawRecords, codeIndex, patch)
    try {
      await tavern.saveTurnData({
        gameId,
        turn: updated.record.turn,
        textVersion: updated.record.textVersion,
        data: updated.data,
      })
    } catch (error) {
      throw friendlyError(error)
    }
    return { ok: true, code_index: codeIndex }
  }

  // 每轮准备正文请求时调用：读当前剧情线的纪要表，渲染为最近窗口。
  async function renderPromptSection(gameId) {
    if (!supportsTurnDataPage() || typeof tavern.getTurnState !== 'function') return ''
    try {
      const anchor = await getAnchor(gameId)
      if (anchor.turn < 1) return ''
      const chronicle = await loadChronicle(gameId, anchor)
      return renderChronicleSection(chronicle.rows)
    } catch {
      // 注入失败不应影响正文生成；宿主会跳过空段落。
      return ''
    }
  }

  function dispose() {
    for (const controller of running.values()) {
      try { controller.abort() } catch { /* ignore */ }
    }
    running.clear()
  }

  return { readView, summarize, updateRow, renderPromptSection, dispose, isBusy: gameId => running.has(gameId) }
}

export { RECORD_VERSION }
