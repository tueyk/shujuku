// shujuku（龙血玄黄·数据库 DSH Tavern 移植）宿主侧入口。
// 八张表的整理、编辑与查看，固定经典大总结记忆、正文历史窗口接入与按人物卡的注入开关。
import { HANDLER_PREFIX, createChronicleService } from './lib/service.mjs'
import { MAX_INJECTION_SECTIONS } from './lib/injection.mjs'

export const name = 'shujuku'
export const inject = ['tavern']

function warn(...args) {
  try { console.warn('[shujuku]', ...args) } catch { /* ignore */ }
}

export function apply(ctx) {
  const tavern = ctx?.tavern
  if (!tavern || typeof tavern !== 'object' || !(Number(tavern.apiVersion) >= 2)) return

  const service = createChronicleService(tavern)

  if (tavern.capabilities?.compactionPolicy === 1 && typeof tavern.compactionPolicy === 'function') {
    try {
      tavern.compactionPolicy({ resolve: args => service.resolveCompactionPolicy(args?.gameId) })
    } catch (error) {
      warn('注册上下文压缩策略失败:', error?.message || error)
    }
  }

  const registerHandle = (route, handler) => {
    if (typeof tavern.handle !== 'function') return
    try {
      tavern.handle(`${HANDLER_PREFIX}${route}`, handler)
    } catch (error) {
      warn('注册处理函数失败:', route, error?.message || error)
    }
  }

  const registerGatedHandle = (route, handler) => registerHandle(route, async args => {
    const status = await service.readHostStatus(args?.gameId)
    if (!status.allowed) {
      const error = new Error(status.reason)
      error.code = 'SHUJUKU_HOST_GATE'
      throw error
    }
    return handler(args)
  })

  // 门控状态本身不加门控，面板据此决定是否显示被阻塞提示。
  registerHandle('host-status', async args => service.readHostStatus(args?.gameId))
  // 总开关与单局开关是设置项：未运行/总开关关闭时仍要能读取与修改，因此不加运行门控。
  registerHandle('compaction-settings', async args => service.readCompactionSettings(args?.gameId))
  registerHandle('set-compaction-master', async args => service.setCompactionMaster(args?.enabled, args?.gameId))
  registerHandle('set-game-compaction', async args => service.setGameCompactionEnabled(args?.gameId, args?.enabled))
  registerGatedHandle('read', async args => service.readView(args?.gameId))
  registerGatedHandle('summarize', async args => service.summarize(args?.gameId))
  registerGatedHandle('classic-backfill', async args => service.backfillClassicMemory(args?.gameId))
  registerGatedHandle('update', async args => service.updateRow(args?.gameId, args?.codeIndex, args?.patch))
  registerGatedHandle('delete', async args => service.deleteRow(args?.gameId, args?.codeIndex))
  registerGatedHandle('reset', async args => service.reset(args?.gameId))
  registerGatedHandle('reset-database', async args => service.resetDatabase(args?.gameId))
  registerGatedHandle('update-global', async args => service.updateGlobalState(args?.gameId, args?.patch))
  registerGatedHandle('update-protagonist', async args => service.updateProtagonistState(args?.gameId, args?.patch))
  registerGatedHandle('update-options', async args => service.updateOptionsState(args?.gameId, args?.patch))
  registerGatedHandle('update-skills', async args => service.updateSkillsState(args?.gameId, args?.rows))
  registerGatedHandle('update-inventory', async args => service.updateInventoryState(args?.gameId, args?.rows))
  registerGatedHandle('update-quests', async args => service.updateQuestsState(args?.gameId, args?.rows))
  registerGatedHandle('update-characters', async args => service.updateCharactersState(args?.gameId, args?.rows))
  registerGatedHandle('update-elapsed', async args => service.updateElapsedState(args?.gameId, args?.entryTurn, args?.elapsed_time))
  registerGatedHandle('calibrate-time', async args => service.calibrateTimeState(args?.gameId, args?.mode, args?.time))
  registerGatedHandle('restore-tables', async args => service.restoreTablesState(args?.gameId, args?.exported))
  registerGatedHandle('settings', async args => service.readSettings(args?.gameId))
  registerGatedHandle('set-auto', async args => service.setAutoSummarize(args?.gameId, args?.enabled))
  registerGatedHandle('classic-settings', async args => service.readClassicSettings(args?.gameId))
  registerGatedHandle('set-classic-settings', async args => service.setClassicSettings(args?.patch, args?.gameId))
  registerGatedHandle('injection-settings', async args => service.readInjectionSettings(args?.gameId))
  registerGatedHandle('set-injection', async args => service.setInjectionEnabled(args?.gameId, args?.table, args?.enabled))
  registerGatedHandle('templates', async args => service.readTemplates(args?.gameId))
  registerGatedHandle('save-template-preset', async args => service.saveTemplatePreset(args))
  registerGatedHandle('delete-template-preset', async args => service.deleteTemplatePreset(args?.name))
  registerGatedHandle('set-active-template', async args => service.setActiveTemplatePreset(args?.name))
  registerGatedHandle('set-game-template', async args => service.setGameTemplate(args?.gameId, args))
  registerGatedHandle('update-custom-table', async args => service.updateCustomTableState(args?.gameId, args?.tableKey, args?.rows))
  registerGatedHandle('update-config', async args => service.readUpdateConfig(args?.gameId))
  registerGatedHandle('set-update-settings', async args => service.setUpdateSettings(args?.patch))
  registerGatedHandle('set-manual-tables', async args => service.setManualSelectedTables(args?.gameId, args?.sheetKeys))
  registerGatedHandle('set-memory-strategy', async args => service.setMemoryStrategy(args?.gameId, args?.strategy))
  registerGatedHandle('locks', async args => service.readGameLocks(args?.gameId))
  registerGatedHandle('set-lock', async args => service.setGameLock(args?.gameId, args))
  registerGatedHandle('save-locks', async args => service.setGameLocks(args?.gameId, args?.locks))
  registerGatedHandle('logs', async args => service.readLogs({ limit: args?.limit }))
  registerGatedHandle('memory-receipts', async args => service.readMemoryReceipts({ gameId: args?.gameId, limit: args?.limit }))

  if (typeof tavern.onTurnSettled === 'function') {
    try {
      tavern.onTurnSettled(async info => {
        try {
          await service.handleTurnSettled(info)
        } catch (error) {
          warn('回合结束自动整理失败:', error?.message || error)
        }
      })
    } catch (error) {
      warn('注册回合结束监听失败:', error?.message || error)
    }
  }

  if (typeof tavern.turnSection === 'function') {
    for (let chunkIndex = 0; chunkIndex < MAX_INJECTION_SECTIONS; chunkIndex += 1) {
      try {
        tavern.turnSection({
          name: chunkIndex === 0 ? 'chronicle' : `chronicle-${String(chunkIndex).padStart(2, '0')}`,
          writingReference: true,
          text: async args => service.renderPromptSection(args?.gameId, {
            chunkIndex,
            input: args?.input,
            turn: args?.turn,
            storyTurn: args?.storyTurn,
            signal: args?.signal,
          }),
        })
      } catch (error) {
        warn('注册数据注入失败:', error?.message || error)
        break
      }
    }
  }

  if (tavern.capabilities?.historyWindow === 1 && typeof tavern.historyWindow === 'function') {
    try {
      tavern.historyWindow({
        name: 'classic-story-history',
        resolve: args => service.resolveHistoryWindow(args),
      })
    } catch (error) {
      warn('注册正文历史窗口失败:', error?.message || error)
    }
  }

  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => service.dispose(), 'shujuku: stop running chronicle work')
    } catch (error) {
      warn('注册清理回调失败:', error?.message || error)
    }
  }
}
