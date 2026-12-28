import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('client.js 注册纪要约面板，入口导出与宿主约束一致', async () => {
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  let loaded = null
  const fakeWindow = { __ModuleLoader__: { load(spec) { loaded = spec } } }
  new Function('window', source)(fakeWindow)
  assert.ok(loaded)
  assert.equal(loaded.id, 'shujuku')
  assert.equal(typeof loaded.factory, 'function')
  assert.ok(source.includes('重置本局纪要'))
  assert.ok(source.includes('background: var(--dsw-specific-sidebar-fill'))
  assert.ok(source.includes("call(ui, resetMode === 'database' ? 'reset-database' : 'reset', { gameId })"))
  assert.ok(source.includes('重置数据库'))
  assert.ok(source.includes('确认重置数据库'))
  assert.ok(source.includes('将清空本局当前剧情线的全部表格、大总结、隐藏状态与时间记录'))
  assert.ok(source.includes('确定删除这条纪要吗'))
  assert.ok(source.includes("call(ui, 'delete', { gameId, codeIndex })"))
  assert.ok(source.includes('自动整理：已开启') && source.includes('自动整理：已关闭'))
  assert.ok(source.includes("callRead('settings', { gameId })"))
  assert.ok(source.includes('TRANSIENT_READ_RETRY_DELAYS'))
  assert.ok(source.includes("call(ui, 'set-auto', { gameId, enabled: next })"))
  assert.ok(source.includes('全局数据表'))
  assert.ok(source.includes('globalState.current_location'))
  assert.ok(source.includes('globalState.elapsed_time'))
  assert.ok(source.includes("call(ui, 'update-global', { gameId, patch })"))
  assert.ok(source.includes("for (const column of templateColumnsFor('globalState'))"))
  assert.ok(source.includes("if (globalManaged && ['time_mode', 'baseline_time', 'cur_time', 'prev_scene_time'].includes(key)) continue"))
  assert.ok(source.includes("call(ui, 'update-elapsed', { gameId, entryTurn, elapsed_time: timeDraft })"))
  assert.ok(source.includes("call(ui, 'calibrate-time', { gameId, mode: calibrateMode, time })"))
  assert.ok(source.includes('校准时间'))
  assert.ok(source.includes('`当前第 ${currentFloor} 楼`'))
  assert.ok(source.includes('已整理至第 ${coveredFloor} 楼'))
  assert.ok(source.includes('`第 ${floorOf(entry.turn)} 楼`'))
  assert.ok(source.includes('`第 ${floorOf(entry.turn)} 楼的经过时间`'))
  assert.ok(source.includes('已修改第 ${entryFloor} 楼的经过时间'))
  assert.ok(source.includes('return floor > 0 ? `${base}（第 ${floor} 楼更新）` : base'))
  assert.ok(!source.includes('轮次编号'))
  assert.ok(source.includes('年龄锚点方式'))
  assert.ok(source.includes('按出生时刻自动'))
  assert.ok(source.includes('按基线年龄自动'))
  assert.ok(source.includes('时间记录'))
  assert.ok(source.includes('修改时间'))
  assert.ok(source.includes('编辑全局数据表'))
  assert.ok(source.includes('尚未生成全局数据'))
  assert.ok(source.includes('主角信息表'))
  assert.ok(source.includes("call(ui, 'update-protagonist', { gameId, patch: { ...protagonistDraft } })"))
  assert.ok(source.includes('尚未生成主角信息'))
  assert.ok(source.includes('选项表'))
  assert.ok(source.includes('尚未生成下一轮选项'))
  assert.ok(source.includes("templateColumnsFor('options')"))
  assert.ok(source.includes("call(ui, 'update-options', { gameId, patch: { ...optionsDraft } })"))
  assert.ok(source.includes('编辑选项表'))
  assert.ok(source.includes('主角技能表'))
  assert.ok(source.includes('尚未生成主角技能'))
  assert.ok(source.includes("templateColumnsFor('protagonistSkills')"))
  assert.ok(source.includes("call(ui, 'update-skills'"))
  assert.ok(source.includes('编辑主角技能表'))
  assert.ok(source.includes('添加技能'))
  assert.ok(source.includes('背包物品表'))
  assert.ok(source.includes('尚未生成背包物品'))
  assert.ok(source.includes("templateColumnsFor('inventory')"))
  assert.ok(source.includes("call(ui, 'update-inventory'"))
  assert.ok(source.includes('编辑背包物品表'))
  assert.ok(source.includes('添加物品'))
  assert.ok(source.includes('任务与事件表'))
  assert.ok(source.includes('尚未生成任务与事件'))
  assert.ok(source.includes("templateColumnsFor('quests')"))
  assert.ok(source.includes('重要角色表'))
  assert.ok(source.includes('尚未生成重要角色'))
  assert.ok(source.includes("templateColumnsFor('importantCharacters')"))
  assert.ok(source.includes("call(ui, 'update-quests'"))
  assert.ok(source.includes('编辑任务与事件表'))
  assert.ok(source.includes('添加任务'))
  assert.ok(source.includes("call(ui, 'update-characters'"))
  assert.ok(source.includes('编辑重要角色表'))
  assert.ok(source.includes('添加角色'))
  assert.ok(source.includes('shujuku-data-export'))
  assert.ok(source.includes('当前数据已复制。'))
  assert.ok(source.includes('复制数据'))
  assert.ok(source.includes('copyCharacterIndex'))
  assert.ok(source.includes('角色索引已复制。'))
  assert.ok(source.includes('复制角色索引'))
  assert.ok(source.includes('copyRow'))
  assert.ok(source.includes('已复制 ${row.code_index}。'))
  assert.ok(source.includes('downloadData'))
  assert.ok(source.includes('已开始下载当前数据。'))
  assert.ok(source.includes('下载数据'))
  assert.ok(source.includes('importTables'))
  assert.ok(source.includes("call(ui, 'restore-tables'"))
  assert.ok(source.includes('已取消导入。'))

  const React = {
    createElement() {},
    Fragment: Symbol('Fragment'),
    useState() {},
    useEffect() {},
    useCallback() {},
    useRef() {},
  }
  const plugin = loaded.factory(name => {
    assert.equal(name, 'react')
    return React
  })
  assert.equal(plugin.name, 'shujuku')
  assert.deepEqual(plugin.inject, ['tavernUi'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(typeof plugin.__test.makeDraft, 'function')
  assert.equal(typeof plugin.__test.formatLogEntry, 'function')
  const formatted = plugin.__test.formatLogEntry({
    at: '2026-12-23T02:00:00.000Z', level: 'warn', stage: 'tool', message: '未通过校验', detail: 'error=太短',
  })
  assert.ok(formatted.includes('[warn] tool: 未通过校验'))
  assert.ok(formatted.endsWith('\nerror=太短'))
  assert.deepEqual(plugin.__test.makeDraft({
    code_index: 'AM0001', time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30',
    location: '茶馆', summary: '概要', chronicle_text: '正文',
  }), { time_span: '2026-03-15 09:00 ~ 2026-03-15 09:30', location: '茶馆', summary: '概要', chronicle_text: '正文' })

  let panel = null
  plugin.apply({
    tavernUi: {
      apiVersion: 2,
      registerPanel(def) { panel = def },
    },
  })
  assert.ok(panel)
  assert.equal(panel.id, 'chronicle')
  assert.equal(panel.title, '数据库')
  assert.equal(typeof panel.render, 'function')

  // 宿主 API 版本不足时安全退出，不注册面板
  let registered = false
  assert.doesNotThrow(() => plugin.apply({
    tavernUi: { apiVersion: 1, registerPanel() { registered = true } },
  }))
  assert.equal(registered, false)
})
