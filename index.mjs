// shujuku（龙血玄黄·数据库 DSH Tavern 移植）宿主侧入口。
// 首版只做纪要表：手动整理、查看与编辑、按轮增量保存、下一轮正文注入。
import { HANDLER_PREFIX, createChronicleService } from './lib/service.mjs'

export const name = 'shujuku'
export const inject = ['tavern']

function warn(...args) {
  try { console.warn('[shujuku]', ...args) } catch { /* ignore */ }
}

export function apply(ctx) {
  const tavern = ctx?.tavern
  if (!tavern || typeof tavern !== 'object' || !(Number(tavern.apiVersion) >= 2)) return

  const service = createChronicleService(tavern)

  const registerHandle = (route, handler) => {
    if (typeof tavern.handle !== 'function') return
    try {
      tavern.handle(`${HANDLER_PREFIX}${route}`, handler)
    } catch (error) {
      warn('注册处理函数失败:', route, error?.message || error)
    }
  }

  registerHandle('read', async args => service.readView(args?.gameId))
  registerHandle('summarize', async args => service.summarize(args?.gameId))
  registerHandle('update', async args => service.updateRow(args?.gameId, args?.codeIndex, args?.patch))
  registerHandle('delete', async args => service.deleteRow(args?.gameId, args?.codeIndex))
  registerHandle('reset', async args => service.reset(args?.gameId))
  registerHandle('reset-database', async args => service.resetDatabase(args?.gameId))
  registerHandle('update-global', async args => service.updateGlobalState(args?.gameId, args?.patch))
  registerHandle('update-protagonist', async args => service.updateProtagonistState(args?.gameId, args?.patch))
  registerHandle('update-options', async args => service.updateOptionsState(args?.gameId, args?.patch))
  registerHandle('update-skills', async args => service.updateSkillsState(args?.gameId, args?.rows))
  registerHandle('update-inventory', async args => service.updateInventoryState(args?.gameId, args?.rows))
  registerHandle('update-quests', async args => service.updateQuestsState(args?.gameId, args?.rows))
  registerHandle('update-characters', async args => service.updateCharactersState(args?.gameId, args?.rows))
  registerHandle('update-elapsed', async args => service.updateElapsedState(args?.gameId, args?.entryTurn, args?.elapsed_time))
  registerHandle('calibrate-time', async args => service.calibrateTimeState(args?.gameId, args?.mode, args?.time))
  registerHandle('restore-tables', async args => service.restoreTablesState(args?.gameId, args?.exported))
  registerHandle('settings', async args => service.readSettings(args?.gameId))
  registerHandle('set-auto', async args => service.setAutoSummarize(args?.gameId, args?.enabled))
  registerHandle('logs', async args => service.readLogs({ limit: args?.limit }))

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
    try {
      tavern.turnSection({
        name: 'chronicle',
        text: async ({ gameId }) => service.renderPromptSection(gameId),
      })
    } catch (error) {
      warn('注册纪要注入失败:', error?.message || error)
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
