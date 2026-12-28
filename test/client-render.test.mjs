import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 轻量 React hooks 测试壳：只用于在 Node 中真实执行 Panel 渲染与简单点击，验证完整客户端没有运行时错误。
function createHarness() {
  const states = []
  const refs = []
  const effects = []
  const callbacks = []
  let index = 0
  let scheduled = []
  const changed = (prev, deps) => !prev || !deps || deps.some((value, i) => !Object.is(value, prev[i]))
  const React = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return {
        type,
        props: props || {},
        children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false && child !== true),
      }
    },
    useRef(initial) {
      const i = index++
      if (!(i in refs)) refs[i] = { current: initial }
      return refs[i]
    },
    useState(initial) {
      const i = index++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
    useEffect(fn, deps) {
      const i = index++
      if (changed(effects[i]?.deps, deps)) {
        const previous = effects[i]?.cleanup
        if (typeof previous === 'function') previous()
        effects[i] = { deps, fn, cleanup: null }
        scheduled.push({ index: i, fn })
      }
    },
    useCallback(fn, deps) {
      const i = index++
      if (callbacks[i] && !changed(callbacks[i].deps, deps)) return callbacks[i].fn
      callbacks[i] = { fn, deps }
      return fn
    },
    useMemo(fn, deps) {
      const i = index++
      return fn()
    },
  }
  return {
    React,
    render(component) {
      index = 0
      scheduled = []
      const tree = component()
      for (const item of scheduled) {
        const result = item.fn()
        if (typeof result === 'function') effects[item.index].cleanup = result
      }
      return tree
    },
    unmount() {
      for (const effect of effects) {
        if (typeof effect?.cleanup === 'function') {
          effect.cleanup()
          effect.cleanup = null
        }
      }
    },
  }
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children || []).map(textOf).join('')
}

function elementsOf(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) elementsOf(child, out)
    return out
  }
  out.push(node)
  for (const child of node.children || []) elementsOf(child, out)
  return out
}

function fullView() {
  const base = { turn: 4, textVersion: 'v1' }
  return {
    gameId: 'g1', ...base, busy: false, coveredThrough: 4,
    rows: [{
      code_index: 'AM0001', time_span: '0407-10-20 09:00 ~ 0407-10-20 10:30', location: '旧城区·茶馆',
      summary: '茶馆会面', chronicle_text: '主角在茶馆与老周会面，接下核查仓库失窃案的委托。'.repeat(12),
    }],
    globalState: { ...base, current_location: '城东·诊所', cur_time: '0407-10-20 10:30', prev_scene_time: '0407-10-20 09:00', elapsed_time: '1小时30分' },
    protagonist: { ...base, char_name: '沈砚', gender_age: '男，27岁', appearance: '瘦高，左手有旧伤', occupation: '调查员', past_experience: '曾在旧档案室任职', personality: '谨慎，寡言' },
    options: { ...base, option_1: '主角先去城东诊所', option_2: '主角留在茶馆观察', option_3: '主角安抚同行者', option_4: '主角低声试探掌柜' },
    protagonistSkills: { ...base, rows: [{ skill_name: '野外急救', skill_type: '主动', skill_level: '熟练', effect_desc: '处理外伤' }] },
    inventory: { ...base, rows: [{ item_name: '铜钥匙', quantity: 1, description: '旧档案室侧门钥匙', category: '关键物品' }] },
    quests: { ...base, rows: [{ quest_name: '核查仓库失窃案', quest_type: '主线任务', issuer: '老周', detail_desc: '查明去向', current_progress: '刚接手', time_limit: '3天', reward: '', penalty: '' }] },
    importantCharacters: { ...base, rows: [{ name: '林默', gender_age: '男/32', brief_intro: '城东诊所医师', appearance: '短发戴眼镜', key_items: '旧药箱', is_absent: '否', past_experience: '长期行医' }] },
    floors: { 1: 1, 2: 2, 3: 3, 4: 4 }, currentFloor: 4, coveredFloor: 4,
  }
}

test('client.js Panel 真实渲染：八张表卡片全部渲染，编辑全局数据卡片可打开与取消', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  new Function('window', source)(fakeWindow)
  assert.equal(moduleDef.id, 'shujuku')
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const calls = []
  let panel = null
  const ui = {
    apiVersion: 2,
    registerPanel(definition) { panel = definition },
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push(route)
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  mod.apply({ tavernUi: ui })
  assert.equal(panel.id, 'chronicle')
  assert.equal(panel.title, '数据库')

  let tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
  }
  let text = textOf(tree)
  for (const expected of ['旧城区·茶馆', '茶馆会面', '全局数据表', '城东·诊所', '主角信息表', '沈砚', '选项表', '主角先去城东诊所', '主角技能表', '野外急救', '背包物品表', '铜钥匙', '任务与事件表', '核查仓库失窃案', '重要角色表', '林默']) {
    assert.ok(text.includes(expected), `面板应渲染 ${expected}`)
  }
  assert.ok(!text.includes('读取中…'))
  assert.ok(calls.includes('shujuku/read'))
  assert.ok(calls.includes('shujuku/settings'))

  // 复制当前数据：导出 schema、轮次进度与八张表当前可见快照
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copied = ''
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true,
    value: { clipboard: { async writeText(text) { copied = text } } },
  })
  try {
    await buttonByLabel(tree, '复制数据').props.onClick()
    tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
    assert.ok(textOf(tree).includes('当前数据已复制。'))
    const exported = JSON.parse(copied)
    assert.equal(exported.schema, 'shujuku-data-export')
    assert.equal(exported.version, 2)
    assert.equal(exported.gameId, 'g1')
    assert.equal(exported.turn, 4)
    assert.equal(exported.coveredThrough, 4)
    assert.deepEqual(exported.rows.map(row => row.code_index), ['AM0001'])
    assert.equal(exported.rows[0].summary, '茶馆会面')
    assert.equal(exported.globalState.current_location, '城东·诊所')
    assert.equal(exported.protagonist.char_name, '沈砚')
    assert.equal(exported.options.option_1, '主角先去城东诊所')
    assert.equal(exported.protagonistSkills.rows[0].skill_name, '野外急救')
    assert.equal(exported.inventory.rows[0].item_name, '铜钥匙')
    assert.equal(exported.quests.rows[0].quest_name, '核查仓库失窃案')
    assert.equal(exported.importantCharacters.rows[0].name, '林默')

    // 复制角色索引：姓名为普通文本，离场角色带标注，简介缺失给出占位
    await buttonByLabel(tree, '复制角色索引').props.onClick()
    tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
    assert.equal(copied, '- 林默：城东诊所医师')
    assert.ok(textOf(tree).includes('角色索引已复制。'))

    // 复制单条纪要：固定格式包含编码、时间、地点、概览与正文
    await buttonByLabel(tree, '复制').props.onClick()
    tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
    assert.ok(copied.startsWith('[AM0001] 0407-10-20 09:00 ~ 0407-10-20 10:30｜旧城区·茶馆\n概览：茶馆会面\n正文：主角在茶馆'))
    assert.ok(textOf(tree).includes('已复制 AM0001。'))
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
  }

  // 下载当前数据：生成 JSON Blob 并触发 a[download]，文件名含 gameId 与当前轮次
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  let downloadedBlob = null
  let anchor = null
  let revoked = 0
  URL.createObjectURL = blob => { downloadedBlob = blob; return 'blob:test-export' }
  URL.revokeObjectURL = () => { revoked += 1 }
  Object.defineProperty(globalThis, 'document', {
    configurable: true, writable: true,
    value: { createElement(tag) { anchor = { tag, clicked: false, click() { this.clicked = true } }; return anchor } },
  })
  try {
    buttonByLabel(tree, '下载数据').props.onClick()
    tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
    assert.ok(textOf(tree).includes('已开始下载当前数据。'))
    assert.equal(anchor.tag, 'a')
    assert.equal(anchor.href, 'blob:test-export')
    assert.equal(anchor.download, 'shujuku-g1-t4.json')
    assert.equal(anchor.clicked, true)
    const downloaded = JSON.parse(await downloadedBlob.text())
    assert.equal(downloaded.schema, 'shujuku-data-export')
    assert.equal(downloaded.gameId, 'g1')
    assert.equal(downloaded.turn, 4)
    assert.equal(downloaded.coveredThrough, 4)
    assert.equal(downloaded.protagonist.char_name, '沈砚')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.ok(revoked >= 1)
  } finally {
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else delete globalThis.document
  }

  const editButton = elementsOf(tree).find(el => el.type === 'button' && textOf(el) === '编辑')
  assert.ok(editButton, '应存在全局数据卡的编辑按钮')
  editButton.props.onClick()
  tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
  text = textOf(tree)
  assert.ok(text.includes('编辑全局数据表'))
  assert.ok(text.includes('当前地点'))
  assert.ok(text.includes('城东诊所') || text.includes('城东·诊所'))
  assert.ok(elementsOf(tree).filter(el => el.type === 'input').length >= 4)

  const cancelButton = elementsOf(tree).find(el => el.type === 'button' && textOf(el) === '取消')
  assert.ok(cancelButton, '应存在取消按钮')
  cancelButton.props.onClick()
  tree = harness.render(() => Panel({ ui, gameId: 'g1' }))
  text = textOf(tree)
  assert.ok(!text.includes('编辑全局数据表'))
  assert.ok(text.includes('全局数据表（第 4 楼更新）'))
})

function cardButton(tree, title, label) {
  const card = elementsOf(tree).find(el => el.props?.className === 'sj-global' && textOf(el).includes(title))
  assert.ok(card, `应存在卡片 ${title}`)
  const button = elementsOf(card).find(el => el.type === 'button' && textOf(el) === label)
  assert.ok(button, `卡片 ${title} 应有按钮 ${label}`)
  return button
}

test('client.js Panel：七张非纪要表的手工编辑保存分别调用正确接口与载荷', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const { Panel } = moduleDef.factory(() => harness.React).__test
  const updates = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route.startsWith('shujuku/update')) {
        updates.push({ route, args: structuredClone(args) })
        return { ok: true }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const configs = [
    { title: '全局数据表（第 4 楼更新）', editTitle: '编辑全局数据表', route: 'shujuku/update-global', check: args => args.patch.current_location === '城东·诊所' && args.patch.elapsed_time === '1小时30分' },
    { title: '主角信息表（第 4 楼更新）', editTitle: '编辑主角信息表', route: 'shujuku/update-protagonist', check: args => args.patch.char_name === '沈砚' && args.patch.past_experience === '曾在旧档案室任职' },
    { title: '选项表（第 4 楼更新）', editTitle: '编辑选项表', route: 'shujuku/update-options', check: args => args.patch.option_1 === '主角先去城东诊所' && args.patch.option_4 === '主角低声试探掌柜' },
    { title: '主角技能表（第 4 楼更新）', editTitle: '编辑主角技能表', route: 'shujuku/update-skills', check: args => Array.isArray(args.rows) && args.rows.length === 1 && args.rows[0].skill_name === '野外急救' && args.rows[0].skill_type === '主动' },
    { title: '背包物品表（第 4 楼更新）', editTitle: '编辑背包物品表', route: 'shujuku/update-inventory', check: args => Array.isArray(args.rows) && args.rows.length === 1 && args.rows[0].item_name === '铜钥匙' && args.rows[0].quantity === '1' },
    { title: '任务与事件表（第 4 楼更新）', editTitle: '编辑任务与事件表', route: 'shujuku/update-quests', check: args => Array.isArray(args.rows) && args.rows.length === 1 && args.rows[0].quest_name === '核查仓库失窃案' && args.rows[0].quest_type === '主线任务' && args.rows[0].current_progress === '刚接手' },
    { title: '重要角色表（第 4 楼更新）', editTitle: '编辑重要角色表', route: 'shujuku/update-characters', check: args => Array.isArray(args.rows) && args.rows.length === 1 && args.rows[0].name === '林默' && args.rows[0].is_absent === '否' && args.rows[0].key_items === '旧药箱' },
  ]
  const notices = ['全局数据已保存。', '主角信息已保存。', '选项已保存。', '主角技能已保存。', '背包物品已保存。', '任务与事件已保存。', '重要角色已保存。']
  for (let i = 0; i < configs.length; i += 1) {
    const config = configs[i]
    cardButton(tree, config.title, '编辑').props.onClick()
    tree = harness.render(render)
    assert.ok(textOf(tree).includes(config.editTitle), `应打开 ${config.editTitle}`)
    const saveButton = cardButton(tree, config.editTitle, '保存')
    await saveButton.props.onClick()
    tree = harness.render(render)
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
    const last = updates.at(-1)
    assert.equal(last.route, config.route)
    assert.equal(last.args.gameId, 'g1')
    assert.ok(config.check(last.args), `${config.route} 应提交当前表单值`)
    assert.ok(textOf(tree).includes(notices[i]), `保存后应提示 ${notices[i]}`)
    assert.ok(textOf(tree).includes(config.title))
  }
  assert.equal(updates.length, 7)
})

function buttonByLabel(tree, label) {
  const button = elementsOf(tree).find(el => el.type === 'button' && textOf(el) === label)
  assert.ok(button, `应有按钮 ${label}`)
  return button
}

test('client.js Panel：整理、刷新、自动开关、删除确认与重置确认的实际调用', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const { Panel } = moduleDef.factory(() => harness.React).__test
  let currentView = fullView()
  let auto = false
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(currentView)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: auto }
      if (route === 'shujuku/summarize') return { ok: true, added: 1, throughTurn: 4 }
      if (route === 'shujuku/set-auto') { auto = args.enabled === true; return { ok: true, autoSummarize: auto } }
      if (route === 'shujuku/delete') {
        currentView = { ...currentView, rows: currentView.rows.filter(row => row.code_index !== args.codeIndex) }
        return { ok: true, code_index: args.codeIndex }
      }
      if (route === 'shujuku/reset') {
        currentView = { ...currentView, rows: [], coveredThrough: 0 }
        return { ok: true, cleared: 1, clearedRows: 1 }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }

  // 手动整理
  await buttonByLabel(tree, '整理数据').props.onClick()
  await settle()
  assert.ok(calls.some(call => call.route === 'shujuku/summarize' && call.args.gameId === 'g1'))
  assert.ok(textOf(tree).includes('已新增 1 条纪要。'))

  // 刷新重读视图与日志
  const beforeRefresh = calls.filter(call => call.route === 'shujuku/read').length
  buttonByLabel(tree, '刷新').props.onClick()
  await settle()
  assert.ok(calls.filter(call => call.route === 'shujuku/read').length > beforeRefresh)
  assert.ok(calls.some(call => call.route === 'shujuku/logs'))

  // 自动整理关闭时节奏档位置灰不可调；开关位于更新配置顶部、节奏之前。
  const cadenceOf = () => elementsOf(tree).find(el => el.props?.['data-cadence'] === '1')
  const cadenceText = () => textOf(cadenceOf())
  const updatePanelNode = elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'update')
  const updateNodes = elementsOf(updatePanelNode)
  assert.ok(updateNodes.findIndex(el => el.props?.['data-auto-summarize'] === '1') < updateNodes.findIndex(el => el.props?.['data-cadence'] === '1'))
  assert.ok(cadenceOf().props.className.includes('sj-cadence-off'))
  assert.ok(elementsOf(tree).filter(el => el.props?.['data-update-preset']).every(el => el.props.disabled === true))
  assert.ok(cadenceText().includes('当前对局的自动整理已关闭，节奏暂不生效'))

  // 自动整理开关：调用 setAuto 并更新文案，开启后节奏档位恢复可用
  const checkbox = elementsOf(tree).find(el => el.type === 'input' && el.props?.type === 'checkbox')
  assert.ok(checkbox, '应有自动整理复选框')
  await checkbox.props.onChange()
  await settle()
  assert.ok(calls.some(call => call.route === 'shujuku/set-auto' && call.args.gameId === 'g1' && call.args.enabled === true))
  let text = textOf(tree)
  assert.ok(text.includes('自动整理：已开启'))
  assert.ok(text.includes('已开启自动整理'))
  assert.ok(!cadenceOf().props.className.includes('sj-cadence-off'))
  assert.ok(elementsOf(tree).filter(el => el.props?.['data-update-preset']).every(el => el.props.disabled === false))
  assert.ok(cadenceText().includes('每新增 1 楼触发自动整理，每次最多交给模型 2 楼。'))

  // 删除纪要：先确认按钮再调用 delete，成功后重新读取并提示
  buttonByLabel(tree, '删除').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('确定删除这条纪要吗？'))
  await buttonByLabel(tree, '确认删除').props.onClick()
  await settle()
  assert.ok(calls.some(call => call.route === 'shujuku/delete' && call.args.gameId === 'g1' && call.args.codeIndex === 'AM0001'))
  text = textOf(tree)
  assert.ok(text.includes('已删除 AM0001。'))
  assert.ok(!text.includes('茶馆会面'))

  // 重置纪要：二次确认后调用 reset，成功提示并恢复空态
  buttonByLabel(tree, '重置本局纪要').props.onClick()
  tree = harness.render(render)
    assert.ok(textOf(tree).includes('将清空本局当前剧情线的全部纪要、大总结、隐藏状态和整理进度'))
  await buttonByLabel(tree, '确认重置').props.onClick()
  await settle()
  assert.ok(calls.some(call => call.route === 'shujuku/reset' && call.args.gameId === 'g1'))
  text = textOf(tree)
  assert.ok(text.includes('已完成重置，清空 1 条纪要，可重新整理。'))
  assert.ok(!text.includes('AM0001'))
  harness.unmount()
})

function loadPanelModule() {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const { Panel } = moduleDef.factory(() => harness.React).__test
  return { harness, Panel, window: fakeWindow }
}

test('client.js Panel：读取失败展示错误并自动切到调试日志页签，不崩溃', async () => {
  const { harness, Panel } = loadPanelModule()
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') throw new Error('读取失败：模拟错误')
      if (route === 'shujuku/logs') return { entries: [{ seq: 1, at: '2026-12-23T06:00:00.000Z', level: 'error', stage: 'read', message: '模拟日志错误' }] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  assert.ok(text.includes('读取失败：模拟错误'))
  assert.ok(text.includes('调试日志（1）'))
  assert.ok(text.includes('模拟日志错误'))
  assert.ok(!text.includes('读取中…'))
  const tabs = elementsOf(tree).filter(el => el.props?.role === 'tab')
  assert.equal(tabs.find(el => el.props['data-tab'] === 'logs').props['aria-selected'], 'true')
  const logsPanel = elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'logs')
  assert.equal(logsPanel.props.style.display, 'flex')
})

test('client.js Panel：整理失败、保存失败与删除失败时展示错误且保留原数据与可重试状态', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push(route)
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/summarize') throw new Error('模型调用失败：模拟超时')
      if (route === 'shujuku/update-global') throw new Error('地点不能为空。')
      if (route === 'shujuku/delete') throw new Error('删除失败：模拟错误')
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }

  // 整理失败：提示错误、不进入“正在整理…”且纪要仍在
  await buttonByLabel(tree, '整理数据').props.onClick()
  await settle()
  let text = textOf(tree)
  assert.ok(text.includes('模型调用失败：模拟超时'))
  assert.ok(elementsOf(tree).some(el => el.type === 'button' && textOf(el) === '整理数据' && !el.props.disabled))
  assert.ok(text.includes('茶馆会面'))

  // 保存失败：提示错误、不显示成功提示、保留编辑界面并可取消
  cardButton(tree, '全局数据表（第 4 楼更新）', '编辑').props.onClick()
  tree = harness.render(render)
  await cardButton(tree, '编辑全局数据表', '保存').props.onClick()
  await settle()
  text = textOf(tree)
  assert.ok(text.includes('地点不能为空。'))
  assert.ok(!text.includes('全局数据已保存。'))
  assert.ok(text.includes('编辑全局数据表'))
  cardButton(tree, '编辑全局数据表', '取消').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('全局数据表（第 4 楼更新）'))
  assert.ok(textOf(tree).includes('当前第 4 楼'))
  assert.ok(textOf(tree).includes('已整理至第 4 楼'))
  assert.ok(!textOf(tree).includes('轮次编号'))

  // 删除失败：提示错误，原条目仍显示且可再次操作
  buttonByLabel(tree, '删除').props.onClick()
  tree = harness.render(render)
  await buttonByLabel(tree, '确认删除').props.onClick()
  await settle()
  text = textOf(tree)
  assert.ok(text.includes('删除失败：模拟错误'))
  assert.ok(text.includes('茶馆会面'))
  assert.ok(elementsOf(tree).some(el => el.type === 'button' && textOf(el) === '确认删除' && !el.props.disabled))
  assert.ok(calls.includes('shujuku/summarize'))
  assert.ok(calls.includes('shujuku/update-global'))
  assert.ok(calls.includes('shujuku/delete'))
})

test('client.js Panel：角色索引离场/空简介格式，以及剪贴板不可用时三个复制入口的失败提示', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  view.importantCharacters.rows = [
    { ...view.importantCharacters.rows[0], name: '老周', is_absent: '是', brief_intro: '' },
    { ...view.importantCharacters.rows[0], name: '林默', is_absent: '否', brief_intro: '城东诊所医师' },
  ]
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copied = ''
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true, writable: true,
      value: { clipboard: { async writeText(text) { copied = text } } },
    })
    await buttonByLabel(tree, '复制角色索引').props.onClick()
    tree = harness.render(render)
    assert.equal(copied, '- 老周（已离场）：（暂无介绍）\n- 林默：城东诊所医师')
    assert.ok(textOf(tree).includes('角色索引已复制。'))

    // 复制数据、复制角色索引、复制单条纪要：剪贴板不可用时均提示手动选择，不抛异常
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: {} })
    for (const click of [
      async () => buttonByLabel(tree, '复制数据').props.onClick(),
      async () => buttonByLabel(tree, '复制角色索引').props.onClick(),
      async () => buttonByLabel(tree, '复制').props.onClick(),
    ]) {
      await click()
      tree = harness.render(render)
      assert.ok(textOf(tree).includes('复制失败，请在面板中手动选择内容。'))
    }
    assert.ok(textOf(tree).includes('茶馆会面'))
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
  }
})

test('client.js Panel：从剪贴板导入表格需确认，取消不调用，确认后提交并提示；异局数据拒绝', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const view = fullView()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/restore-tables') return { ok: true, restored: 7 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const exported = {
    schema: 'shujuku-data-export', version: 1, gameId: 'g1',
    globalState: view.globalState, protagonist: view.protagonist, options: view.options,
    protagonistSkills: view.protagonistSkills, inventory: view.inventory, quests: view.quests,
    importantCharacters: view.importantCharacters,
  }
  let clipboardText = JSON.stringify(exported)
  let confirmAnswer = false
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  moduleWindow.confirm = () => confirmAnswer
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true,
    value: { clipboard: { async readText() { return clipboardText } } },
  })
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }
  try {
    // 取消确认：不调用 restoreTables，提示已取消
    await buttonByLabel(tree, '导入表格').props.onClick()
    tree = harness.render(render)
    assert.ok(textOf(tree).includes('已取消导入。'))
    assert.equal(calls.filter(call => call.route === 'shujuku/restore-tables').length, 0)

    // 确认导入：提交完整导出对象与 gameId，提示恢复张数
    confirmAnswer = true
    await buttonByLabel(tree, '导入表格').props.onClick()
    await settle()
    let restores = calls.filter(call => call.route === 'shujuku/restore-tables')
    assert.equal(restores.length, 1)
    assert.equal(restores[0].args.gameId, 'g1')
    assert.equal(restores[0].args.exported.schema, 'shujuku-data-export')
    assert.equal(restores[0].args.exported.protagonist.char_name, '沈砚')
    assert.ok(textOf(tree).includes('已恢复 7 张表（未改纪要）。'))

    // 异局导出数据：拒绝且不调用宿主
    clipboardText = JSON.stringify({ ...exported, gameId: 'other-game' })
    await buttonByLabel(tree, '导入表格').props.onClick()
    await settle()
    restores = calls.filter(call => call.route === 'shujuku/restore-tables')
    assert.equal(restores.length, 1)
    assert.ok(textOf(tree).includes('导出数据属于其它对局，不能导入当前对局。'))
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
  }
})

test('client.js Panel：导入表格的剪贴板不可用、JSON 无效、格式不符与无表格快照均提示错误且不调用宿主', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const view = fullView()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/restore-tables') return { ok: true, restored: 7 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  moduleWindow.confirm = () => true
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const setClipboard = clipboard => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, writable: true, value: { clipboard } })
  }
  try {
    const cases = [
      [{}, '当前环境无法读取剪贴板。'],
      [{ async readText() { return 'not-json' } }, '剪贴板内容不是有效的导出数据。'],
      [{ async readText() { return JSON.stringify({ schema: 'other', version: 1 }) } }, '剪贴板内容不是本插件的导出数据。'],
      [{ async readText() { return JSON.stringify({ schema: 'shujuku-data-export', version: 1, gameId: 'g1', globalState: null, protagonist: null, options: null, protagonistSkills: null, inventory: null, quests: null, importantCharacters: null }) } }, '导出数据中没有可恢复的表格快照。'],
    ]
    for (const [clipboard, expected] of cases) {
      setClipboard(clipboard)
      await buttonByLabel(tree, '导入表格').props.onClick()
      for (let i = 0; i < 2; i += 1) {
        await new Promise(resolve => setTimeout(resolve, 0))
        tree = harness.render(render)
      }
      const text = textOf(tree)
      assert.ok(text.includes(expected), `应提示 ${expected}`)
      assert.equal(calls.filter(call => call.route === 'shujuku/restore-tables').length, 0)
      assert.ok(text.includes('茶馆会面'))
    }
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
  }
})

test('client.js Panel：代码计时全局表只保存地点与经过时间，历史时间记录可修改并提示重算条数', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  view.protagonist = {
    ...view.protagonist,
    gender_age: '男·0天',
    gender: '男',
    age_anchor: { kind: 'birth', time: '0407-10-20 15:45' },
  }
  view.globalState = {
    turn: 3, textVersion: 'v1', time_mode: 'managed', baseline_time: '0407-10-20 15:40',
    current_location: '格雷拉特家宅邸', cur_time: '0407-10-23 16:00',
    prev_scene_time: '0407-10-20 16:00', elapsed_time: '3天',
  }
  view.timeHistory = [
    { turn: 2, textVersion: 'v1', baseline_time: '0407-10-20 15:40', current_location: '农家', cur_time: '0407-10-20 16:00', prev_scene_time: null, elapsed_time: '20分' },
    { turn: 3, textVersion: 'v1', baseline_time: '0407-10-20 15:40', current_location: '格雷拉特家宅邸', cur_time: '0407-10-23 16:00', prev_scene_time: '0407-10-20 16:00', elapsed_time: '3天' },
  ]
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/update-global') return { ok: true }
      if (route === 'shujuku/update-elapsed') return { ok: true, entryTurn: args.entryTurn, elapsed_time: args.elapsed_time, changed: 2, affectedTurns: [2, 3], cur_time: '0407-10-24 16:00' }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }
  let text = textOf(tree)
  assert.ok(text.includes('计时基线'))
  assert.ok(text.includes('0407-10-20 15:40'))
  assert.ok(text.includes('时间记录'))
  assert.ok(text.includes('第 2 楼'))
  assert.ok(!text.includes('轮次编号'))
  assert.ok(text.includes('男·0天'))

  // 编辑全局：当前时间与上轮时间只读，只提交地点与经过时间
  cardButton(tree, '全局数据表（第 3 楼更新）', '编辑').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('编辑全局数据表'))
  const labels = elementsOf(tree).filter(el => el.type === 'label' && textOf(el).includes('（代码计算，只读）'))
  assert.equal(labels.length, 2)
  for (const label of labels) {
    const input = elementsOf(label).find(el => el.type === 'input')
    assert.equal(input.props.disabled, true)
  }
  const locationLabel = elementsOf(tree).find(el => el.type === 'label' && textOf(el).startsWith('当前地点'))
  elementsOf(locationLabel).find(el => el.type === 'input').props.onChange({ target: { value: '格雷拉特家宅邸·庭院' } })
  tree = harness.render(render)
  const elapsedLabel = elementsOf(tree).find(el => el.type === 'label' && textOf(el).startsWith('本轮经过的时间'))
  elementsOf(elapsedLabel).find(el => el.type === 'input').props.onChange({ target: { value: '4天' } })
  tree = harness.render(render)
  await cardButton(tree, '编辑全局数据表', '保存').props.onClick()
  await settle()
  const globalCall = calls.find(call => call.route === 'shujuku/update-global')
  assert.deepEqual(globalCall.args, { gameId: 'g1', patch: { current_location: '格雷拉特家宅邸·庭院', elapsed_time: '4天' } })
  assert.ok(textOf(tree).includes('全局数据已保存。'))

  // 修改第 2 轮历史经过时间：保存并提示共更新多少条时间记录
  await buttonByLabel(tree, '修改时间').props.onClick()
  tree = harness.render(render)
  const timeInput = elementsOf(tree).find(el => el.type === 'input' && el.props['aria-label'] === '第 2 楼的经过时间')
  assert.ok(timeInput)
  timeInput.props.onChange({ target: { value: '1天' } })
  tree = harness.render(render)
  await buttonByLabel(tree, '保存').props.onClick()
  await settle()
  const elapsedCall = calls.find(call => call.route === 'shujuku/update-elapsed')
  assert.deepEqual(elapsedCall.args, { gameId: 'g1', entryTurn: 2, elapsed_time: '1天' })
  assert.ok(textOf(tree).includes('已修改第 2 楼的经过时间，共更新 2 条时间记录。'))
  assert.ok(!textOf(tree).includes('轮次编号'))
  harness.unmount()
})

test('client.js Panel：代码计时可校准当前时间或整体平移基线，取消确认不调用', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const view = fullView()
  view.globalState = {
    turn: 3, textVersion: 'v1', time_mode: 'managed', baseline_time: '0407-10-20 15:40',
    current_location: '格雷拉特家宅邸', cur_time: '0407-10-23 16:00',
    prev_scene_time: '0407-10-20 16:00', elapsed_time: '3天',
  }
  view.timeHistory = [
    { turn: 2, textVersion: 'v1', baseline_time: '0407-10-20 15:40', current_location: '农家', cur_time: '0407-10-20 16:00', prev_scene_time: null, elapsed_time: '20分' },
    { turn: 3, textVersion: 'v1', baseline_time: '0407-10-20 15:40', current_location: '格雷拉特家宅邸', cur_time: '0407-10-23 16:00', prev_scene_time: '0407-10-20 16:00', elapsed_time: '3天' },
  ]
  const calls = []
  const confirmations = []
  let allowConfirm = false
  moduleWindow.confirm = message => {
    confirmations.push(message)
    return allowConfirm
  }
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/calibrate-time') {
        return args.mode === 'baseline'
          ? { ok: true, mode: 'baseline', baseline_time: args.time, cur_time: '0407-10-24 19:00', changed: 2, affectedTurns: [2, 3] }
          : { ok: true, mode: 'current', baseline_time: '0407-10-20 15:40', cur_time: args.time, changed: 1, affectedTurns: [3] }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }
  cardButton(tree, '全局数据表（第 3 楼更新）', '校准时间').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('校准基线（整体平移）'))
  const timeInput = elementsOf(tree).find(el => el.type === 'input' && el.props['aria-label'] === '校准时间')
  assert.equal(timeInput.props.value, '0407-10-23 16:00')
  timeInput.props.onChange({ target: { value: '0407-10-23 18:00' } })
  tree = harness.render(render)

  allowConfirm = false
  await buttonByLabel(tree, '确认校准').props.onClick()
  await settle()
  assert.equal(confirmations.length, 1)
  assert.equal(calls.some(call => call.route === 'shujuku/calibrate-time'), false)
  assert.ok(textOf(tree).includes('已取消校准。'))

  allowConfirm = true
  await buttonByLabel(tree, '确认校准').props.onClick()
  await settle()
  let calibrateCalls = calls.filter(call => call.route === 'shujuku/calibrate-time')
  assert.equal(calibrateCalls.length, 1)
  assert.deepEqual(calibrateCalls[0].args, { gameId: 'g1', mode: 'current', time: '0407-10-23 18:00' })
  assert.ok(confirmations[1].includes('只改最新记录'))
  assert.ok(textOf(tree).includes('当前时间已校准为 0407-10-23 18:00，共更新 1 条时间记录。'))

  cardButton(tree, '全局数据表（第 3 楼更新）', '校准时间').props.onClick()
  tree = harness.render(render)
  elementsOf(tree).find(el => el.type === 'select' && el.props['aria-label'] === '校准方式').props.onChange({ target: { value: 'baseline' } })
  tree = harness.render(render)
  const baselineInput = elementsOf(tree).find(el => el.type === 'input' && el.props['aria-label'] === '校准时间')
  assert.equal(baselineInput.props.value, '0407-10-20 15:40')
  baselineInput.props.onChange({ target: { value: '0407-10-20 16:40' } })
  tree = harness.render(render)
  await buttonByLabel(tree, '确认校准').props.onClick()
  await settle()
  calibrateCalls = calls.filter(call => call.route === 'shujuku/calibrate-time')
  assert.equal(calibrateCalls.length, 2)
  assert.deepEqual(calibrateCalls[1].args, { gameId: 'g1', mode: 'baseline', time: '0407-10-20 16:40' })
  assert.ok(confirmations[2].includes('整体平移'))
  assert.ok(textOf(tree).includes('计时基线已校准为 0407-10-20 16:40，共更新 2 条时间记录。'))
  harness.unmount()
})

test('client.js Panel：主角与重要角色可切换/编辑年龄锚点，清除锚点后可手动填写年龄', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  view.protagonist = {
    ...view.protagonist, gender_age: '男·0天', gender: '男',
    age_anchor: { kind: 'birth', time: '0407-10-20 15:45' },
  }
  view.importantCharacters = {
    ...view.importantCharacters,
    rows: [{
      ...view.importantCharacters.rows[0], gender_age: '男·约2个月', gender: '男',
      age_anchor: { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true },
    }],
  }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/update-protagonist' || route === 'shujuku/update-characters') return { ok: true }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }

  cardButton(tree, '主角信息表（第 4 楼更新）', '编辑').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('按出生时刻自动'))
  let anchorSelect = elementsOf(tree).find(el => el.type === 'select' && el.props['aria-label'] === '年龄锚点方式')
  assert.equal(anchorSelect.props.value, 'birth')
  anchorSelect.props.onChange({ target: { value: 'age' } })
  tree = harness.render(render)
  anchorSelect = elementsOf(tree).find(el => el.type === 'select' && el.props['aria-label'] === '年龄锚点方式')
  assert.equal(anchorSelect.props.value, 'age')
  const anchorTime = elementsOf(tree).find(el => el.type === 'input' && el.props['aria-label'] === '年龄对应时刻')
  anchorTime.props.onChange({ target: { value: '0407-10-20 16:00' } })
  const anchorValue = elementsOf(tree).find(el => el.type === 'input' && el.props['aria-label'] === '该时刻年龄')
  anchorValue.props.onChange({ target: { value: '5' } })
  const anchorUnit = elementsOf(tree).find(el => el.type === 'select' && el.props['aria-label'] === '年龄单位')
  anchorUnit.props.onChange({ target: { value: '个月' } })
  const protagonistCard = elementsOf(tree).find(el => el.props?.className === 'sj-global' && textOf(el).includes('编辑主角信息表'))
  const anchorChecks = elementsOf(protagonistCard).filter(el => el.type === 'input' && el.props.type === 'checkbox')
  assert.equal(anchorChecks.length, 1)
  assert.equal(anchorChecks[0].props.checked, true)
  anchorChecks[0].props.onChange({ target: { checked: false } })
  tree = harness.render(render)
  const protagonistGenderAge = elementsOf(tree).find(el => el.type === 'input' && el.props.placeholder === '由年龄锚点自动计算')
  assert.equal(protagonistGenderAge.props.disabled, true)
  await cardButton(tree, '编辑主角信息表', '保存').props.onClick()
  await settle()
  const protagonistCall = calls.find(call => call.route === 'shujuku/update-protagonist')
  assert.deepEqual(protagonistCall.args.patch.age_anchor, { kind: 'age', time: '0407-10-20 16:00', value: 5, unit: '个月', approximate: false })
  assert.equal(protagonistCall.args.patch.gender, '男')

  cardButton(tree, '重要角色表（第 4 楼更新）', '编辑').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('编辑重要角色表'))
  anchorSelect = elementsOf(tree).find(el => el.type === 'select' && el.props['aria-label'] === '年龄锚点方式')
  assert.equal(anchorSelect.props.value, 'age')
  let characterGenderAge = elementsOf(tree).find(el => el.type === 'input' && el.props.placeholder === '性别/年龄（由年龄锚点自动计算）')
  assert.equal(characterGenderAge.props.disabled, true)
  anchorSelect.props.onChange({ target: { value: '' } })
  tree = harness.render(render)
  characterGenderAge = elementsOf(tree).find(el => el.type === 'input' && el.props.placeholder === '性别/年龄')
  assert.equal(characterGenderAge.props.disabled, false)
  characterGenderAge.props.onChange({ target: { value: '男·青年' } })
  tree = harness.render(render)
  await cardButton(tree, '编辑重要角色表', '保存').props.onClick()
  await settle()
  const characterCall = calls.find(call => call.route === 'shujuku/update-characters')
  assert.equal(characterCall.args.rows[0].age_anchor, null)
  assert.equal(characterCall.args.rows[0].gender_age, '男·青年')
  assert.equal(characterCall.args.rows[0].name, '林默')
  harness.unmount()
})

test('client.js Panel：自动整理开启后定时刷新后台结果，编辑期间暂停，取消后恢复', async () => {
  const { harness, Panel } = loadPanelModule()
  let snapshot = fullView()
  let reads = 0
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') {
        reads += 1
        return structuredClone(snapshot)
      }
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: true }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const longTimers = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 5000) {
      const id = longTimers.length + 1
      longTimers.push({ id, fn, cancelled: false })
      return id
    }
    return originalSetTimeout(fn, ms, ...args)
  }
  globalThis.clearTimeout = id => {
    const entry = typeof id === 'number' ? longTimers.find(item => item.id === id) : null
    if (entry) {
      entry.cancelled = true
      return
    }
    return originalClearTimeout(id)
  }
  try {
    const render = () => Panel({ ui, gameId: 'g1' })
    let tree = harness.render(render)
    for (let i = 0; i < 8; i += 1) {
      await new Promise(resolve => originalSetTimeout(resolve, 0))
      tree = harness.render(render)
    }
    const settle = async () => {
      for (let i = 0; i < 4; i += 1) {
        await new Promise(resolve => originalSetTimeout(resolve, 0))
        tree = harness.render(render)
      }
    }
    assert.equal(reads, 1)
    assert.equal(longTimers.length, 1)
    assert.equal(longTimers[0].cancelled, false)
    assert.ok(!textOf(tree).includes('后台整理新增'))

    snapshot.rows = [...snapshot.rows, {
      code_index: 'AM0002', time_span: '0407-10-20 10:30 ~ 0407-10-20 11:00', location: '旧城区·茶馆',
      summary: '后台整理新增', chronicle_text: '后台自动整理刚完成的一条纪要。',
    }]
    await longTimers[0].fn()
    await settle()
    assert.equal(reads, 2)
    assert.ok(textOf(tree).includes('后台整理新增'))
    assert.equal(longTimers.length, 2)
    assert.equal(longTimers[1].cancelled, false)

    cardButton(tree, '全局数据表（第 4 楼更新）', '编辑').props.onClick()
    tree = harness.render(render)
    assert.ok(textOf(tree).includes('编辑全局数据表'))
    assert.equal(longTimers[1].cancelled, true)
    await new Promise(resolve => originalSetTimeout(resolve, 0))
    assert.equal(longTimers.length, 2)

    cardButton(tree, '编辑全局数据表', '取消').props.onClick()
    tree = harness.render(render)
    await new Promise(resolve => originalSetTimeout(resolve, 0))
    assert.equal(longTimers.length, 3)
    assert.equal(longTimers[2].cancelled, false)
    harness.unmount()
    assert.equal(longTimers[2].cancelled, true)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('client.js Panel：重置数据库需二次确认，确认调用 reset-database，取消不调用', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      calls.push({ route, args: structuredClone(args) })
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/reset-database') return { ok: true, cleared: 3, clearedRows: 1 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const settle = async () => {
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }
  const resetButton = buttonByLabel(tree, '重置数据库')
  assert.equal(resetButton.props.disabled, false)
  resetButton.props.onClick()
  tree = harness.render(render)
  let text = textOf(tree)
  const allNodes = elementsOf(tree)
  const confirmIndex = allNodes.findIndex(el => el.props?.className === 'sj-box sj-confirm')
  const firstCardIndex = allNodes.findIndex(el => el.props?.className === 'sj-global')
  const autoIndex = allNodes.findIndex(el => el.props?.className === 'sj-auto')
  assert.ok(confirmIndex >= 0 && confirmIndex < firstCardIndex && confirmIndex < autoIndex, '重置二次确认应紧跟顶部操作区，位于卡片与自动整理设置之前')
    assert.ok(text.includes('将清空本局当前剧情线的全部表格、大总结、隐藏状态与时间记录（包括代码计时基线、时间记录和年龄锚点）'))
  assert.ok(text.includes('聊天正文、其它对局、其它分支、自动整理设置与经典窗口设置不受影响'))
  await buttonByLabel(tree, '确认重置数据库').props.onClick()
  await settle()
  assert.deepEqual(calls.filter(call => call.route === 'shujuku/reset-database').map(call => call.args), [{ gameId: 'g1' }])
  assert.ok(textOf(tree).includes('已完成数据库重置，清空 3 条记录、1 条纪要，可重新整理。'))

  buttonByLabel(tree, '重置数据库').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(tree).includes('确认重置数据库'))
  buttonByLabel(tree, '取消').props.onClick()
  tree = harness.render(render)
  assert.ok(!textOf(tree).includes('确认重置数据库'))
  assert.equal(calls.filter(call => call.route === 'shujuku/reset-database').length, 1)
  harness.unmount()
})

test('client.js Panel：设置页不再显示随正文附带的数据，也不调用已移除的按人物卡注入接口', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push(route)
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') return { ok: true, hostSupports: false }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: null }
      if (route === 'shujuku/injection-settings' || route === 'shujuku/set-injection') throw new Error(`已移除的接口不应调用：${route}`)
      throw new Error(`意外的宿主调用：${route} ${args === undefined ? '' : JSON.stringify(args)}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  assert.ok(!text.includes('随正文附带的数据'))
  assert.ok(!text.includes('取消勾选后，该项不再随正文附带'))
  assert.equal(elementsOf(tree).filter(el => el.type === 'input' && el.props?.['data-table']).length, 0)
  assert.ok(text.includes('经典记忆窗口'))
  assert.ok(text.includes('备份与迁移') && text.includes('整理与清理'))
  assert.ok(!calls.includes('shujuku/injection-settings') && !calls.includes('shujuku/set-injection'))
  harness.unmount()
})

test('client.js Panel：运行门控不通过时只显示阻塞提示与开关，不读取业务数据', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const reason = '插件总开关未开启，本插件不运行。请在数据库面板打开总开关。'
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      calls.push(route)
      if (route === 'shujuku/host-status') return { allowed: false, reason }
      if (route === 'shujuku/compaction-settings') {
        return { ok: true, hostSupports: true, masterEnabled: false, gameSetting: false, gameEffective: false, explicit: null }
      }
      throw new Error(`门控未通过不应调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  assert.ok(text.includes('数据库'))
  assert.ok(text.includes(reason))
  assert.ok(text.includes('总开关'))
  assert.ok(text.includes('本局由数据库接管'))
  assert.equal(elementsOf(tree).filter(el => el.props?.role === 'switch').length, 2)
  assert.ok(text.includes('请勿使用酒馆自带的压缩上下文入口'))
  assert.ok(!text.includes('读取中…'))
  assert.deepEqual(calls, ['shujuku/host-status', 'shujuku/compaction-settings'])
  harness.unmount()
})

test('client.js Panel：经典窗口可保存，大总结只读展示，已归纳纪要标记，补总结需确认后调用', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const view = fullView()
  view.rows.push({
    code_index: 'AM0002', time_span: '0407-10-20 10:30 ~ 0407-10-20 11:00', location: '城东·诊所',
    summary: '诊所探访', chronicle_text: '主角前往城东诊所见到林默并询问旧案。'.repeat(14),
  })
  view.bigSummaries = [{ row_id: 1, summary_text: '旧阶段总结：茶馆与诊所线索。' }]
  view.hiddenRowIds = ['AM0001']
  view.classicMigration = { needed: true, overflowRows: 3, batches: 2, recentChronicleRows: 2 }
  view.coveredThrough = 2
  const calls = []
  let classic = { recentChronicleRows: 2, historyRounds: 5 }
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args === undefined ? undefined : structuredClone(args) })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') {
        return { ok: true, hostSupports: true, masterEnabled: true, gameSetting: true, gameEffective: true, explicit: null }
      }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, ...classic }
      if (route === 'shujuku/set-classic-settings') {
        classic = { ...classic, ...args.patch }
        return { ok: true, ...classic }
      }
      if (route === 'shujuku/classic-backfill') return { ok: true, generated: 2, hiddenRows: 3, batches: 2 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  let text = textOf(tree)
  assert.ok(text.includes('经典记忆窗口'))
  assert.ok(text.includes('当前生效：可见纪要窗口 2 条，保留最近正文 5 轮。'))
  assert.ok(text.includes('大总结（只读，1 条）'))
  assert.ok(text.includes('旧阶段总结：茶馆与诊所线索。'))
  assert.ok(text.includes('已归纳'))
  assert.ok(text.includes('确认补全大总结（2 批）'))
  assert.ok(text.includes('首次使用固定经典模式需分 2 批调用后台模型补全大总结'))
  const inputs = elementsOf(tree).filter(el => el.type === 'input' && el.props?.['data-classic-setting'])
  assert.equal(inputs.length, 2)
  const recentInput = inputs.find(el => el.props['data-classic-setting'] === 'recentChronicleRows')
  const roundsInput = inputs.find(el => el.props['data-classic-setting'] === 'historyRounds')
  assert.equal(recentInput.props.value, '2')
  assert.equal(roundsInput.props.value, '5')
  recentInput.props.onChange({ target: { value: '8' } })
  roundsInput.props.onChange({ target: { value: '0' } })
  tree = harness.render(render)
  await buttonByLabel(tree, '保存经典设置').props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const saveCall = calls.find(call => call.route === 'shujuku/set-classic-settings')
  assert.deepEqual(saveCall.args, { gameId: 'g1', patch: { recentChronicleRows: 8, historyRounds: 0 } })
  text = textOf(tree)
  assert.ok(text.includes('经典记忆窗口已保存'))
  assert.ok(text.includes('当前生效：可见纪要窗口 8 条，保留最近正文 0 轮。'))

  // 输入非法时不调用宿主
  const savesBefore = calls.filter(call => call.route === 'shujuku/set-classic-settings').length
  tree = harness.render(render)
  const recentAgain = elementsOf(tree).find(el => el.type === 'input' && el.props?.['data-classic-setting'] === 'recentChronicleRows')
  recentAgain.props.onChange({ target: { value: '0' } })
  tree = harness.render(render)
  await buttonByLabel(tree, '保存经典设置').props.onClick()
  for (let i = 0; i < 2; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  assert.ok(textOf(tree).includes('可见纪要窗口必须是 1–200 的整数。'))
  assert.equal(calls.filter(call => call.route === 'shujuku/set-classic-settings').length, savesBefore)

  moduleWindow.confirm = () => true
  tree = harness.render(render)
  await buttonByLabel(tree, '确认补全大总结（2 批）').props.onClick()
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const backfillCall = calls.find(call => call.route === 'shujuku/classic-backfill')
  assert.deepEqual(backfillCall.args, { gameId: 'g1' })
  assert.ok(textOf(tree).includes('已补全 2 条大总结，隐藏 3 条已归纳纪要。'))
  harness.unmount()
})

test('client.js Panel：导出 JSON v2 带大总结与隐藏状态，导入 v2 可传回并提示恢复经典记忆', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const view = fullView()
  view.bigSummaries = [{ row_id: 1, summary_text: '只读总结内容。' }]
  view.hiddenRowIds = ['AM0001']
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args === undefined ? undefined : structuredClone(args) })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/restore-tables') return { ok: true, restored: 1, classicRestored: true }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  moduleWindow.confirm = () => true
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copied = ''
  let clipboardText = ''
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true,
    value: {
      clipboard: {
        async writeText(value) { copied = value },
        async readText() { return clipboardText },
      },
    },
  })
  try {
    await buttonByLabel(tree, '复制数据').props.onClick()
    tree = harness.render(render)
    const exported = JSON.parse(copied)
    assert.equal(exported.version, 2)
    assert.deepEqual(exported.bigSummaries, [{ row_id: 1, summary_text: '只读总结内容。' }])
    assert.deepEqual(exported.hiddenRowIds, ['AM0001'])
    assert.deepEqual(exported.rows.map(row => row.code_index), ['AM0001'])

    clipboardText = JSON.stringify({
      schema: 'shujuku-data-export', version: 2, gameId: 'g1',
      globalState: structuredClone(view.globalState),
      bigSummaries: [{ row_id: 7, summary_text: '导入总结。' }],
      hiddenRowIds: ['AM0001'],
    })
    await buttonByLabel(tree, '导入表格').props.onClick()
    for (let i = 0; i < 4; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
    const restore = calls.find(call => call.route === 'shujuku/restore-tables')
    assert.ok(restore)
    assert.equal(restore.args.exported.version, 2)
    assert.deepEqual(restore.args.exported.bigSummaries, [{ row_id: 7, summary_text: '导入总结。' }])
    assert.deepEqual(restore.args.exported.hiddenRowIds, ['AM0001'])
    assert.ok(textOf(tree).includes('已恢复 1 张表及大总结与隐藏状态（未改纪要）。'))

    // v2 缺少经典字段时拒绝且不调用宿主
    clipboardText = JSON.stringify({
      schema: 'shujuku-data-export', version: 2, gameId: 'g1',
      globalState: structuredClone(view.globalState),
    })
    await buttonByLabel(tree, '导入表格').props.onClick()
    for (let i = 0; i < 2; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
    assert.ok(textOf(tree).includes('导出数据缺少大总结或隐藏纪要状态。'))
    assert.equal(calls.filter(call => call.route === 'shujuku/restore-tables').length, 1)
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
    harness.unmount()
  }
})

test('client.js Panel：宿主压缩模式在打开期间变化，刷新后切到阻塞视图，恢复后重新检查可重新加载', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  const gateReason = 'DSH Tavern 的剧情前台压缩模式不是「关闭」，本插件不运行。请先把前台压缩设为关闭。'
  let allowed = true
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args })
      if (route === 'shujuku/host-status') return allowed ? { allowed: true, reason: '' } : { allowed: false, reason: gateReason }
      if (!allowed) throw new Error(gateReason)
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  const settle = async count => {
    for (let i = 0; i < count; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
  }
  let tree = harness.render(render)
  await settle(8)
  assert.ok(textOf(tree).includes('茶馆会面'))
  assert.ok(!textOf(tree).includes(gateReason))

  allowed = false
  await buttonByLabel(tree, '刷新').props.onClick()
  await settle(6)
  assert.ok(textOf(tree).includes(gateReason))
  assert.ok(textOf(tree).includes('重新检查'))
  assert.ok(!textOf(tree).includes('茶馆会面'))

  allowed = true
  await buttonByLabel(tree, '重新检查').props.onClick()
  await settle(8)
  assert.ok(textOf(tree).includes('茶馆会面'))
  assert.ok(textOf(tree).includes('全局数据表'))
  assert.ok(!textOf(tree).includes(gateReason))
  assert.ok(calls.filter(call => call.route === 'shujuku/read').length >= 2)
  harness.unmount()
})

test('client.js Panel：打开时宿主重启或处理函数尚未挂载导致 Failed to fetch/没有名为，自动重试后完整加载，不显示半截错误', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  const attempts = { status: 0, read: 0, logs: 0, settings: 0, classic: 0 }
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') {
        attempts.status += 1
        if (attempts.status === 1) throw new Error('没有名为 shujuku/host-status 的插件处理函数（插件未加载，或宿主侧没有调用 tavern.handle 注册）')
        if (attempts.status === 2) return { allowed: false, reason: '当前宿主未提供正文历史窗口接口，请更新 DSH Tavern；本插件不运行。' }
        return { allowed: true, reason: '' }
      }
      if (route === 'shujuku/read') {
        attempts.read += 1
        if (attempts.read === 1) throw new Error('没有名为 shujuku/read 的插件处理函数（插件未加载）')
        if (attempts.read === 2) throw new TypeError('Failed to fetch')
        return structuredClone(view)
      }
      if (route === 'shujuku/logs') {
        attempts.logs += 1
        if (attempts.logs === 1) throw new TypeError('Failed to fetch')
        return { entries: [] }
      }
      if (route === 'shujuku/settings') {
        attempts.settings += 1
        if (attempts.settings === 1) throw new TypeError('Failed to fetch')
        return { autoSummarize: false }
      }
      if (route === 'shujuku/classic-settings') {
        attempts.classic += 1
        if (attempts.classic === 1) throw new TypeError('Failed to fetch')
        return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 40))
    tree = harness.render(render)
    const current = textOf(tree)
    if (current.includes('茶馆会面')
      && current.includes('当前生效：可见纪要窗口 15 条，保留最近正文 5 轮。')
      && !current.includes('尚未读取到')) break
  }
  const text = textOf(tree)
  assert.ok(attempts.status >= 3)
  assert.ok(attempts.read >= 3)
  assert.ok(text.includes('茶馆会面'))
  assert.ok(text.includes('当前生效：可见纪要窗口 15 条，保留最近正文 5 轮。'))
  assert.ok(!text.includes('Failed to fetch'))
  assert.ok(!text.includes('尚未读取到当前经典设置'))
  assert.ok(!text.includes('尚未读取到设置'))
  assert.ok(!text.includes('重新检查'))
  harness.unmount()
})

test('client.js Panel：运行门控查询持续失败时不按旧版兜底放行，只显示未确认阻塞页且不读取业务数据', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      calls.push(route)
      if (route === 'shujuku/host-status') throw new Error('未知桥接错误')
      throw new Error(`门控未确认不应调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  assert.ok(text.includes('无法确认酒馆运行条件，请点击「重新检查」。'))
  assert.ok(text.includes('重新检查'))
  assert.deepEqual(calls, ['shujuku/host-status', 'shujuku/compaction-settings'])
  harness.unmount()
})

test('client.js Panel：总开关与单局开关可在阻塞状态操作，开启生效后加载数据，关闭总开关保留单局设置', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  let master = false
  let gameOn = false
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args === undefined ? undefined : structuredClone(args) })
      if (route === 'shujuku/host-status') {
        if (!master) return { allowed: false, reason: '插件总开关未开启，本插件不运行。请在数据库面板打开总开关。', masterEnabled: false, gameEnabled: false, hostSupports: true }
        if (!gameOn) return { allowed: false, reason: '本局尚未开启数据库接管，本插件不运行。请在数据库面板打开本局开关。', masterEnabled: true, gameEnabled: false, hostSupports: true }
        return { allowed: true, reason: '', masterEnabled: true, gameEnabled: true, hostSupports: true }
      }
      if (route === 'shujuku/compaction-settings') {
        return { ok: true, hostSupports: true, masterEnabled: master, gameId: 'g1', gameSetting: gameOn, gameEffective: master && gameOn, explicit: gameOn ? true : null, defaultEnabled: false }
      }
      if (route === 'shujuku/set-compaction-master') {
        assert.equal(args.gameId, 'g1')
        master = args.enabled === true
        return await ui.callHost('shujuku/compaction-settings', { gameId: 'g1' })
      }
      if (route === 'shujuku/set-game-compaction') {
        assert.equal(args.gameId, 'g1')
        gameOn = args.enabled === true
        return await ui.callHost('shujuku/compaction-settings', { gameId: 'g1' })
      }
      if (!(master && gameOn)) throw new Error(`阻塞时不应调用业务接口：${route}`)
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, template: { sheets: [] }, presets: [], activePreset: '默认模板' }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  const flush = async (tree) => {
    for (let i = 0; i < 8; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
    return tree
  }
  const switchByData = (tree, key) => elementsOf(tree).find(el => el.type === 'button' && el.props?.role === 'switch' && el.props?.['data-compaction-' + key] === '1')
  const checkedOf = (tree, key) => switchByData(tree, key).props['aria-checked']
  const masterOnHint = '总开关已开启。新创建的对局默认开启本局接管；已有对局沿用各自的本局开关。'
  const masterOffHint = '总开关已关闭。本插件所有功能暂停；关闭期间新建的对局默认关闭，单局设置会保留。'
  let tree = await flush(harness.render(render))
  let text = textOf(tree)
  assert.ok(text.includes('插件总开关未开启'))
  assert.ok(text.includes('请勿使用酒馆自带的压缩上下文入口'))
  assert.ok(text.includes('已有') || text.includes('已有的压缩摘要也无法由本插件排除'))
  assert.ok(!calls.some(call => call.route === 'shujuku/read'))
  assert.equal(checkedOf(tree, 'master'), 'false')
  assert.equal(checkedOf(tree, 'game'), 'false')
  // 两个开关是右侧的独立开关按钮，说明固定放在各自行下方，不依赖点击文字标签展开热区。
  assert.ok(text.includes(masterOffHint))
  assert.ok(!text.includes(masterOnHint))
  for (const key of ['master', 'game']) {
    const control = switchByData(tree, key)
    assert.ok(control.props.className.includes('sj-switch'))
    assert.equal(control.props.disabled, false)
  }
  const switchRows = () => elementsOf(tree).filter(el => el.props?.className === 'sj-switch-row')
  assert.equal(switchRows().length, 2)
  assert.ok(textOf(switchRows()[0]).includes(masterOffHint))
  assert.ok(textOf(switchRows()[1]).includes('本局由数据库接管'))
  assert.ok(textOf(switchRows()[1]).includes('关闭后本局不整理、不注入'))

  await switchByData(tree, 'master').props.onClick()
  tree = await flush(harness.render(render))
  text = textOf(tree)
  assert.ok(calls.some(call => call.route === 'shujuku/set-compaction-master' && call.args.enabled === true && call.args.gameId === 'g1'))
  assert.ok(text.includes('本局尚未开启数据库接管'))
  assert.ok(text.includes(masterOnHint))
  assert.ok(!text.includes(masterOffHint))
  assert.equal(text.split(masterOnHint).length - 1, 1)
  assert.ok(text.includes('本局接管未开启，插件在本局不运行'))
  assert.equal(checkedOf(tree, 'master'), 'true')
  assert.equal(checkedOf(tree, 'game'), 'false')
  assert.equal(switchByData(tree, 'master').props.className.includes('sj-switch-on'), true)
  assert.ok(!calls.some(call => call.route === 'shujuku/read'))

  await switchByData(tree, 'game').props.onClick()
  tree = await flush(harness.render(render))
  text = textOf(tree)
  assert.ok(calls.some(call => call.route === 'shujuku/set-game-compaction' && call.args.enabled === true && call.args.gameId === 'g1'))
  assert.ok(calls.some(call => call.route === 'shujuku/read'))
  assert.ok(text.includes('茶馆会面'))
  assert.equal(checkedOf(tree, 'master'), 'true')
  assert.equal(checkedOf(tree, 'game'), 'true')
  // 本局开关与接管状态只保留按钮本身的一句，不再在下方重复。
  assert.ok(!text.includes('本局已由数据库接管'))
  assert.ok(!text.includes('本局接管未开启，插件在本局不运行'))
  assert.equal(text.split(masterOnHint).length - 1, 1)

  // 运行中关闭总开关：硬闸生效切到阻塞视图，单局设置保留
  await switchByData(tree, 'master').props.onClick()
  tree = await flush(harness.render(render))
  text = textOf(tree)
  assert.ok(calls.some(call => call.route === 'shujuku/set-compaction-master' && call.args.enabled === false))
  assert.ok(text.includes('插件总开关未开启'))
  assert.equal(checkedOf(tree, 'master'), 'false')
  assert.equal(checkedOf(tree, 'game'), 'true')
  assert.ok(text.includes('单局开关仅作预配置'))
  assert.ok(text.includes(masterOffHint))
  assert.ok(!text.includes(masterOnHint))
  harness.unmount()
})

test('client.js Panel：轮询发现门控关闭后刷新开关状态，不在陈旧勾选上做反操作', async () => {
  const { harness, Panel } = loadPanelModule()
  let master = true
  let gameOn = true
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      if (route === 'shujuku/host-status') {
        if (!master) return { allowed: false, reason: '插件总开关未开启，本插件不运行。请在数据库面板打开总开关。', masterEnabled: false, gameEnabled: false, hostSupports: true }
        if (!gameOn) return { allowed: false, reason: '本局尚未开启数据库接管，本插件不运行。请在数据库面板打开本局开关。', masterEnabled: true, gameEnabled: false, hostSupports: true }
        return { allowed: true, reason: '', masterEnabled: true, gameEnabled: true, hostSupports: true }
      }
      if (route === 'shujuku/compaction-settings') {
        return {
          ok: true, hostSupports: true, masterEnabled: master, gameId: args?.gameId || null,
          gameSetting: gameOn, gameEffective: master && gameOn, explicit: gameOn ? true : null, defaultEnabled: false,
        }
      }
      if (route === 'shujuku/set-compaction-master') {
        master = args.enabled === true
        return await ui.callHost('shujuku/compaction-settings', args)
      }
      if (route === 'shujuku/set-game-compaction') {
        gameOn = args.enabled === true
        return await ui.callHost('shujuku/compaction-settings', args)
      }
      if (route === 'shujuku/read') {
        if (!(master && gameOn)) {
          throw Object.assign(new Error('插件总开关未开启，本插件不运行。请在数据库面板打开总开关。'), { code: 'SHUJUKU_HOST_GATE' })
        }
        return structuredClone(fullView())
      }
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: true }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, template: { sheets: [] }, presets: [], activePreset: '默认模板' }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const longTimers = []
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 5000) {
      const id = longTimers.length + 1
      longTimers.push({ id, fn, cancelled: false })
      return id
    }
    return originalSetTimeout(fn, ms, ...args)
  }
  globalThis.clearTimeout = id => {
    const entry = typeof id === 'number' ? longTimers.find(item => item.id === id) : null
    if (entry) {
      entry.cancelled = true
      return
    }
    return originalClearTimeout(id)
  }
  try {
    const render = () => Panel({ ui, gameId: 'g1' })
    const switchByData = (tree, key) => elementsOf(tree).find(el => el.type === 'button' && el.props?.role === 'switch' && el.props?.['data-compaction-' + key] === '1')
    const settle = async () => {
      let tree = harness.render(render)
      for (let i = 0; i < 8; i += 1) {
        await new Promise(resolve => originalSetTimeout(resolve, 0))
        tree = harness.render(render)
      }
      return tree
    }
    let tree = await settle()
    assert.ok(textOf(tree).includes('茶馆会面'))
    assert.equal(switchByData(tree, 'master').props['aria-checked'], 'true')
    assert.equal(longTimers.length, 1)

    // 面板外的改动使总开关关闭；下一次轮询读业务数据失败后应切到阻塞视图并刷新为真实开关状态
    master = false
    await longTimers[0].fn()
    tree = await settle()
    const text = textOf(tree)
    assert.ok(text.includes('插件总开关未开启'))
    assert.equal(switchByData(tree, 'master').props['aria-checked'], 'false')
    assert.equal(switchByData(tree, 'game').props['aria-checked'], 'true')
    assert.ok(text.includes('单局开关仅作预配置'))
    assert.ok(!text.includes('本局已由数据库接管'))

    // 此时点击总开关应重新开启，而不是按陈旧状态再次发送关闭
    await switchByData(tree, 'master').props.onClick()
    tree = await settle()
    assert.equal(master, true)
    assert.equal(switchByData(tree, 'master').props['aria-checked'], 'true')
    assert.ok(textOf(tree).includes('茶馆会面'))
    harness.unmount()
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('client.js Panel 页签：默认显示纪要页签，点击页签只显示对应面板', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      calls.push(route)
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const tabsOf = () => elementsOf(tree).filter(el => el.props?.role === 'tab')
  const tabIds = ['notes', 'receipts', 'tables', 'custom', 'template', 'update', 'locks', 'settings', 'logs']
  assert.deepEqual(tabsOf().map(textOf), ['纪要', '记忆账单', '数据表', '自定义表', '模板', '更新配置', '表格锁定', '设置', '调试日志'])
  const panelsOf = id => elementsOf(tree).filter(el => el.props?.['data-tab-panel'] === id)
  // 每个页签面板都存在，但同一时间只有当前页签的面板 display:flex，其余 display:none
  for (const id of tabIds) assert.ok(panelsOf(id).length > 0, `应存在面板 ${id}`)
  const assertOnlyVisible = activeId => {
    for (const id of tabIds) {
      for (const node of panelsOf(id)) {
        assert.equal(node.props.style.display, id === activeId ? 'flex' : 'none', `页签 ${activeId} 时面板 ${id} 的显示状态`)
      }
    }
  }
  assertOnlyVisible('notes')
  assert.equal(tabsOf().find(el => el.props['data-tab'] === 'notes').props['aria-selected'], 'true')
  assert.equal(tabsOf().find(el => el.props['data-tab'] === 'tables').props['aria-selected'], 'false')

  // 切到「数据表」：原页签隐藏，新页签显示并标记为选中
  tabsOf().find(el => el.props['data-tab'] === 'tables').props.onClick()
  tree = harness.render(render)
  assertOnlyVisible('tables')
  assert.equal(tabsOf().find(el => el.props['data-tab'] === 'tables').props['aria-selected'], 'true')
  assert.equal(tabsOf().find(el => el.props['data-tab'] === 'notes').props['aria-selected'], 'false')
  assert.ok(tabsOf().find(el => el.props['data-tab'] === 'tables').props.className.includes('sj-tab-active'))

  // 逐个切到其余页签，确认各自面板可见
  for (const id of ['custom', 'template', 'update', 'locks', 'settings', 'receipts', 'logs', 'notes']) {
    tabsOf().find(el => el.props['data-tab'] === id).props.onClick()
    tree = harness.render(render)
    for (let i = 0; i < 3; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      tree = harness.render(render)
    }
    assertOnlyVisible(id)
    assert.equal(tabsOf().find(el => el.props['data-tab'] === id).props['aria-selected'], 'true')
    if (id === 'logs') assert.ok(calls.includes('shujuku/logs'), '切到调试日志页签时应读取日志')
  }
  harness.unmount()
})

test('client.js Panel 布局：顶栏只保留刷新，数据操作集中在设置页签，调试日志为独立页签', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      calls.push(route)
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [{ seq: 1, at: '2026-12-28T06:00:00.000Z', level: 'info', stage: 'settings', message: '测试日志' }] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const tabsOf = () => elementsOf(tree).filter(el => el.props?.role === 'tab')
  const panelOf = id => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === id)
  const head = elementsOf(tree).find(el => el.props?.className === 'sj-head-actions')
  assert.ok(head, '应存在顶栏操作区')
  assert.deepEqual(elementsOf(head).filter(el => el.type === 'button').map(textOf), ['刷新'])
  assert.equal(textOf(tabsOf().find(el => el.props['data-tab'] === 'settings')), '设置')
  assert.equal(textOf(tabsOf().find(el => el.props['data-tab'] === 'logs')), '调试日志')
  assert.ok(!textOf(tree).includes('偏好设置'))
  assert.ok(!textOf(tree).includes('收起调试日志'))
  assert.ok(!textOf(tree).includes('展开调试日志'))

  // 设置页签默认不显示，但操作都在其中；重置二次确认紧跟这些按钮。
  assert.equal(panelOf('settings').props.style.display, 'none')
  assert.equal(panelOf('logs').props.style.display, 'none')
  tabsOf().find(el => el.props['data-tab'] === 'settings').props.onClick()
  tree = harness.render(render)
  assert.equal(panelOf('settings').props.style.display, 'flex')
  assert.equal(panelOf('logs').props.style.display, 'none')
  const settingsPanel = panelOf('settings')
  const settingsButtons = elementsOf(settingsPanel).filter(el => el.type === 'button').map(textOf)
  for (const label of ['复制数据', '下载数据', '导入表格', '重置本局纪要', '重置数据库', '整理数据']) {
    assert.ok(settingsButtons.includes(label), `设置页签应包含按钮 ${label}`)
  }
  assert.ok(!settingsButtons.includes('刷新'))
  const backupGroup = elementsOf(settingsPanel).find(el => el.props?.['data-settings-actions'] === 'backup')
  const maintenanceGroup = elementsOf(settingsPanel).find(el => el.props?.['data-settings-actions'] === 'maintenance')
  assert.ok(backupGroup, '应有备份与迁移分组')
  assert.ok(maintenanceGroup, '应有整理与清理分组')
  assert.deepEqual(elementsOf(backupGroup).filter(el => el.type === 'button').map(textOf), ['复制数据', '下载数据', '导入表格'])
  assert.deepEqual(elementsOf(maintenanceGroup).filter(el => el.type === 'button').map(textOf), ['整理数据', '重置本局纪要', '重置数据库'])
  assert.ok(textOf(backupGroup).includes('复制或下载当前数据'))
  assert.ok(textOf(maintenanceGroup).includes('重置后无法恢复'))
  assert.ok(maintenanceGroup.props.className.includes('sj-danger-zone'))
  buttonByLabel(settingsPanel, '重置数据库').props.onClick()
  tree = harness.render(render)
  assert.ok(textOf(panelOf('settings')).includes('确认重置数据库'))
  buttonByLabel(panelOf('settings'), '取消').props.onClick()
  tree = harness.render(render)
  assert.ok(!textOf(panelOf('settings')).includes('确认重置数据库'))

  // 调试日志页签：点开后才显示日志列表，并主动读取一次日志。
  const beforeLogs = calls.filter(route => route === 'shujuku/logs').length
  tabsOf().find(el => el.props['data-tab'] === 'logs').props.onClick()
  tree = harness.render(render)
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  assert.equal(panelOf('logs').props.style.display, 'flex')
  assert.equal(panelOf('settings').props.style.display, 'none')
  assert.ok(calls.filter(route => route === 'shujuku/logs').length > beforeLogs)
  const logsText = textOf(panelOf('logs'))
  assert.ok(logsText.includes('调试日志（1）'))
  assert.ok(logsText.includes('测试日志'))
  harness.unmount()
})

test('client.js Panel 调试日志：关键词与级别筛选、显示条数、复制筛选结果', async () => {
  const { harness, Panel } = loadPanelModule()
  const entries = [
    { seq: 1, at: '2026-12-28T06:00:00.000Z', level: 'info', stage: 'read', message: '读取当前视图' },
    { seq: 2, at: '2026-12-28T06:01:00.000Z', level: 'warn', stage: 'save', message: '保存较慢', detail: '耗时 3 秒' },
    { seq: 3, at: '2026-12-28T06:02:00.000Z', level: 'error', stage: 'summarize', message: '模型调用失败', detail: '请求超时 30 秒' },
    { seq: 4, at: '2026-12-28T06:03:00.000Z', level: 'info', stage: 'read', message: '另一条信息' },
  ]
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') return { ok: true, hostSupports: false }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: structuredClone(entries) }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: null }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const panel = () => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'logs')
  const countText = () => textOf(elementsOf(panel()).find(el => el.props?.['data-log-count'] === '1'))
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'logs').props.onClick()
  tree = harness.render(render)
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  assert.ok(textOf(panel()).includes('调试日志（4）'))
  assert.equal(countText(), '显示 4 / 4 条')
  assert.ok(textOf(panel()).includes('模型调用失败'))

  // 关键词同时匹配正文与展开详情，不区分大小写。
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '搜索日志内容').props.onChange({ target: { value: '超时' } })
  tree = harness.render(render)
  assert.equal(countText(), '显示 1 / 4 条')
  assert.ok(textOf(panel()).includes('模型调用失败'))
  assert.ok(!textOf(panel()).includes('读取当前视图'))
  assert.ok(!textOf(panel()).includes('保存较慢'))

  // 清空搜索后按级别筛选，只保留警告。
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '搜索日志内容').props.onChange({ target: { value: '' } })
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '日志级别').props.onChange({ target: { value: 'warn' } })
  tree = harness.render(render)
  assert.equal(countText(), '显示 1 / 4 条')
  assert.ok(textOf(panel()).includes('保存较慢'))
  assert.ok(!textOf(panel()).includes('模型调用失败'))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '日志级别').props.value, 'warn')

  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let copied = ''
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, writable: true,
    value: { clipboard: { async writeText(text) { copied = text } } },
  })
  try {
    await buttonByLabel(panel(), '复制筛选结果').props.onClick()
    tree = harness.render(render)
    assert.ok(copied.includes('[warn] save: 保存较慢'))
    assert.ok(copied.includes('耗时 3 秒'))
    assert.ok(!copied.includes('模型调用失败'))
    assert.ok(textOf(tree).includes('调试日志已复制。'))
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else delete globalThis.navigator
  }

  // 无匹配结果时显示空态并禁用复制。
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '日志级别').props.onChange({ target: { value: 'all' } })
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '搜索日志内容').props.onChange({ target: { value: '不存在的内容' } })
  tree = harness.render(render)
  assert.equal(countText(), '显示 0 / 4 条')
  assert.ok(textOf(panel()).includes('没有匹配的日志。'))
  assert.equal(buttonByLabel(panel(), '复制筛选结果').props.disabled, true)
  harness.unmount()
})

test('client.js Panel 未保存状态：页签与顶部提示同步，离开前注册 beforeunload 并在还原后移除', async () => {
  const { harness, Panel, window: moduleWindow } = loadPanelModule()
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') return { ok: true, hostSupports: false }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: null }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const listeners = { beforeunload: [] }
  moduleWindow.addEventListener = (type, fn) => {
    if (type === 'beforeunload') listeners.beforeunload.push(fn)
  }
  moduleWindow.removeEventListener = (type, fn) => {
    if (type !== 'beforeunload') return
    const index = listeners.beforeunload.indexOf(fn)
    if (index >= 0) listeners.beforeunload.splice(index, 1)
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const tabOf = id => elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === id)
  const bannerOf = () => elementsOf(tree).find(el => el.props?.['data-unsaved-banner'] === '1')
  const classicInput = key => elementsOf(tree).find(el => el.type === 'input' && el.props?.['data-classic-setting'] === key)
  assert.equal(listeners.beforeunload.length, 0)
  assert.ok(!textOf(tabOf('settings')).includes('未保存'))
  assert.equal(bannerOf(), undefined)

  classicInput('recentChronicleRows').props.onChange({ target: { value: '8' } })
  tree = harness.render(render)
  assert.ok(textOf(tabOf('settings')).includes('未保存'))
  assert.ok(textOf(bannerOf()).includes('有未保存的修改：设置'))
  assert.equal(listeners.beforeunload.length, 1)
  let prevented = false
  const event = { preventDefault() { prevented = true }, returnValue: undefined }
  listeners.beforeunload[0](event)
  assert.equal(prevented, true)
  assert.equal(event.returnValue, '')
  assert.equal(listeners.beforeunload.length, 1, '面板重绘不应重复注册离开提醒')

  classicInput('recentChronicleRows').props.onChange({ target: { value: '15' } })
  tree = harness.render(render)
  assert.ok(!textOf(tabOf('settings')).includes('未保存'))
  assert.equal(bannerOf(), undefined)
  assert.equal(listeners.beforeunload.length, 0)
  harness.unmount()
})

test('client.js Panel 更新配置：节奏预设、折叠高级参数、自定义识别与保存清除未保存标记', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  view.updateSettings = { autoUpdateThreshold: 2, autoUpdateFrequency: 4, updateBatchSize: 6 }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args === undefined ? undefined : structuredClone(args) })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') return { ok: true, hostSupports: false }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: true }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: null }
      if (route === 'shujuku/set-update-settings') {
        view.updateSettings = structuredClone(args.patch)
        return { ok: true, ...args.patch }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const panel = () => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'update')
  const preset = id => elementsOf(panel()).find(el => el.props?.['data-update-preset'] === id)
  const numInputs = () => elementsOf(panel()).filter(el => el.type === 'input' && el.props?.type === 'number')
  assert.deepEqual(['timely', 'balanced', 'economy'].map(id => preset(id) ? textOf(preset(id)) : ''), ['及时', '均衡', '省调用'])
  assert.ok(['timely', 'balanced', 'economy'].every(id => preset(id).props['aria-pressed'] === 'false'))
  assert.ok(textOf(panel()).includes('当前为自定义参数，可在下方高级参数中调整。'))
  assert.equal(numInputs().length, 0, '高级参数默认折叠')
  assert.ok(textOf(elementsOf(panel()).find(el => el.props?.['data-update-advanced-toggle'] === '1')).includes('自定义 · 展开'))

  preset('balanced').props.onClick()
  tree = harness.render(render)
  assert.equal(preset('balanced').props['aria-pressed'], 'true')
  assert.ok(textOf(panel()).includes('每新增 3 楼触发一次自动整理，每次最多交给模型 3 楼。'))
  assert.ok(textOf(elementsOf(panel()).find(el => el.props?.['data-update-advanced-toggle'] === '1')).includes('均衡 · 展开'))
  assert.equal(numInputs().length, 0)
  assert.ok(textOf(tree).includes('有未保存的修改：更新配置'))
  assert.ok(textOf(elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'update')).includes('未保存'))

  elementsOf(panel()).find(el => el.props?.['data-update-advanced-toggle'] === '1').props.onClick()
  tree = harness.render(render)
  assert.equal(numInputs().length, 3)
  assert.deepEqual(numInputs().map(el => el.props.value), ['3', '3', '3'])
  numInputs()[0].props.onChange({ target: { value: '4' } })
  tree = harness.render(render)
  assert.ok(['timely', 'balanced', 'economy'].every(id => preset(id).props['aria-pressed'] === 'false'))
  assert.ok(textOf(panel()).includes('当前为自定义参数，可在下方高级参数中调整。'))
  assert.ok(textOf(elementsOf(panel()).find(el => el.props?.['data-update-advanced-toggle'] === '1')).includes('自定义 · 收起'))

  preset('economy').props.onClick()
  tree = harness.render(render)
  assert.equal(preset('economy').props['aria-pressed'], 'true')
  assert.deepEqual(numInputs().map(el => el.props.value), ['5', '5', '5'])

  await buttonByLabel(panel(), '保存更新配置').props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const saveCall = calls.filter(call => call.route === 'shujuku/set-update-settings').pop()
  assert.deepEqual(saveCall.args, { gameId: 'g1', patch: { autoUpdateThreshold: 5, autoUpdateFrequency: 5, updateBatchSize: 5 } })
  assert.ok(textOf(tree).includes('更新配置已保存。'))
  assert.ok(!textOf(tree).includes('有未保存的修改：更新配置'))
  assert.ok(!textOf(elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'update')).includes('未保存'))
  harness.unmount()
})

test('client.js Panel 模板作用域：顶部固定显示当前对局与全局默认，指定预设可改回跟随全局', async () => {
  const { harness, Panel } = loadPanelModule()
  const view = fullView()
  view.template = {
    version: 1,
    sheets: [{ key: 'chronicle', builtin: true, name: '纪要', update: { auto: true, frequency: 1, skipFloors: 0 } }],
  }
  view.templateInfo = { mode: 'preset', presetName: '人物志', source: 'preset' }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args === undefined ? undefined : structuredClone(args) })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/compaction-settings') return { ok: true, hostSupports: false }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      if (route === 'shujuku/templates') {
        return {
          ok: true, activePreset: '我的全局模板', gameMode: view.templateInfo.mode, gamePresetName: view.templateInfo.presetName,
          presets: [{ name: '默认模板' }, { name: '我的全局模板' }, { name: '人物志' }], template: view.template,
        }
      }
      if (route === 'shujuku/set-game-template') {
        if (args.mode === 'inherit') {
          view.templateInfo = { mode: 'inherit', presetName: '', source: 'inherit', selection: { mode: 'inherit', presetName: '' } }
          return { ok: true, mode: 'inherit', template: structuredClone(view.template) }
        }
        throw new Error(`未预期的模板切换：${args.mode}`)
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const panel = () => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'template')
  const scope = () => elementsOf(panel()).find(el => el.props?.['data-template-scope'])
  const scopeBadge = () => elementsOf(scope()).find(el => typeof el.props?.className === 'string' && el.props.className.includes('sj-badge'))
  assert.equal(scope().props['data-template-scope'], 'preset')
  assert.ok(textOf(scope()).includes('当前对局：指定预设「人物志」'))
  assert.ok(textOf(scope()).includes('全局默认：我的全局模板'))
  assert.equal(textOf(scopeBadge()), '指定预设')
  assert.ok(scopeBadge().props.className.includes('sj-badge-accent'))
  const backButton = buttonByLabel(panel(), '改回跟随全局')
  assert.equal(backButton.props.disabled, false)

  await backButton.props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const switchCall = calls.filter(call => call.route === 'shujuku/set-game-template').pop()
  assert.deepEqual(switchCall.args, { gameId: 'g1', mode: 'inherit', presetName: '' })
  assert.equal(scope().props['data-template-scope'], 'inherit')
  assert.ok(textOf(scope()).includes('当前对局：跟随全局（我的全局模板）'))
  assert.equal(textOf(scopeBadge()), '跟随全局')
  assert.ok(!scopeBadge().props.className.includes('sj-badge-accent'))
  assert.ok(!elementsOf(panel()).some(el => el.type === 'button' && textOf(el) === '改回跟随全局'))
  assert.ok(textOf(tree).includes('已切换模板：继承全局'))
  harness.unmount()
})

test('client.js Panel 数据表：只读视图逐项显示中文名与值，不显示英文键名，含可选字段与空值占位', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const view = fullView()
  view.globalState = { ...view.globalState, time_mode: 'managed', baseline_time: '0407-10-20 08:00' }
  view.protagonist = { ...view.protagonist, gender: '男', age_anchor: { kind: 'birth', time: '0380-10-20 09:00' } }
  view.importantCharacters.rows[0] = {
    ...view.importantCharacters.rows[0], gender: '男', is_absent: '否',
    age_anchor: { kind: 'age', time: '0407-10-20 09:00', value: 32, unit: '岁', approximate: false },
  }
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const panel = elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'tables')
  assert.ok(panel, '应存在数据表页签面板')
  const text = textOf(panel)
  const hiddenKeys = [
    'baseline_time', 'time_mode', 'current_location', 'cur_time', 'prev_scene_time', 'elapsed_time',
    'char_name', 'gender_age', 'gender', 'age_anchor', 'appearance', 'occupation', 'past_experience', 'personality',
    'option_1', 'option_2', 'option_3', 'option_4',
    'skill_name', 'skill_type', 'skill_level', 'effect_desc',
    'item_name', 'quantity', 'description', 'category',
    'quest_name', 'quest_type', 'issuer', 'detail_desc', 'current_progress', 'time_limit', 'reward', 'penalty',
    'name', 'is_absent', 'brief_intro', 'key_items',
  ]
  const keyCodes = elementsOf(panel).filter(el => el.type === 'code' && el.props?.className === 'sj-key').map(textOf)
  assert.equal(keyCodes.length, 0)
  for (const key of hiddenKeys) assert.ok(!text.includes(key), `数据表只读视图不应显示英文键名 ${key}`)
  // 中文标签、字段值与可选字段内容照常显示
  for (const label of ['计时基线', '时间模式', '当前地点', '当前时间', '上轮场景时间', '经过的时间', '人物名称', '性别/年龄', '性别', '年龄锚点', '外貌特征', '职业/身份', '过往经历', '性格特点', '选项一', '选项四', '技能名称', '技能类型', '技能等级/阶段', '效果描述', '物品名称', '数量', '描述/效果', '分类', '任务名称', '任务类型', '发布者', '详细描述', '当前进度', '任务时限', '奖励', '惩罚', '姓名', '是否离场', '一句话介绍', '持有重要物品']) {
    assert.ok(text.includes(label), `数据表只读视图应显示中文标签 ${label}`)
  }
  assert.ok(text.includes('城东·诊所'))
  assert.ok(text.includes('出生时刻 0380-10-20 09:00'))
  assert.ok(text.includes('32岁（对应 0407-10-20 09:00）'))
  assert.ok(text.includes('铜钥匙'))
  assert.ok(text.includes('野外急救'))
  assert.ok(text.includes('核查仓库失窃案'))
  assert.ok(text.includes('林默'))
  // 空字段显示占位符（如任务的奖励/惩罚为空）
  assert.ok(text.includes('—'))
  harness.unmount()
})

test('client.js Panel 模板页签：结构化表单编辑自定义表、字段与更新节奏并保存', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const view = fullView()
  view.template = {
    version: 1,
    sheets: [
      { key: 'chronicle', builtin: true, name: '纪要', update: { auto: true, frequency: 1, skipFloors: 0 } },
      { key: 'globalState', builtin: true, name: '全局数据', update: { auto: true, frequency: 1, skipFloors: 0 } },
      {
        key: 'relations', builtin: false, name: '人物志',
        columns: [{ key: 'name', name: '姓名' }, { key: 'note', name: '备注' }],
        initialRows: [{ __rowId: 'r_init', name: '默认人物', note: '预置' }],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
    ],
  }
  view.templateInfo = { mode: 'inherit', presetName: '默认模板', source: 'inherit', selection: { mode: 'inherit', presetName: '' } }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args ? structuredClone(args) : args })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/templates') {
        return { ok: true, activePreset: '默认模板', presets: [{ name: '默认模板', template: view.template }], gameMode: view.templateInfo.mode, gamePresetName: '', template: view.template }
      }
      if (route === 'shujuku/set-game-template') {
        if (args.mode === 'override') {
          view.template = structuredClone(args.template)
          view.templateInfo = { ...view.templateInfo, mode: 'override', source: 'override' }
        }
        return { ok: true, mode: args.mode, template: structuredClone(view.template) }
      }
      if (route === 'shujuku/save-template-preset') return { ok: true, name: args.name }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const templateTab = elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'template')
  templateTab.props.onClick()
  tree = harness.render(render)
  const panel = () => {
    const node = elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'template')
    assert.ok(node, '应存在模板页签面板')
    return node
  }
  // 参照上游可视化表格编辑器：表格列表 + 单表编辑；不再使用 JSON 文本域，也不向用户展示英文标识。
  assert.equal(elementsOf(panel()).filter(el => el.type === 'textarea').length, 0)
  const navButtons = () => elementsOf(panel()).filter(el => el.props?.['data-template-sheet'])
  assert.deepEqual(navButtons().map(textOf), ['纪要系统表', '全局数据系统表', '人物志自定义表 · 2 列'])
  for (const english of ['name', 'note', 'field_', 'relations', 'chronicle', 'globalState', 'custom_']) {
    assert.ok(!textOf(panel()).includes(english), `模板编辑不应显示英文标识 ${english}`)
  }
  const columnInputs = () => elementsOf(panel()).filter(el => typeof el.props?.['aria-label'] === 'string' && /^字段 \d+ 名称$/.test(el.props['aria-label']))
  // 默认选中第一张表（系统表）：与自定义表一样可以改表名、改列名、增删列（参照上游）
  assert.ok(!textOf(panel()).includes('系统表的字段固定'))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '纪要 表名').props.value, '纪要')
  assert.deepEqual(columnInputs().map(el => el.props.value), ['时间跨度', '地点', '纪要正文', '概览', '编码索引'])
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '纪要 表名').props.onChange({ target: { value: '剧情纪要' } })
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '字段 1 名称').props.onChange({ target: { value: '时段' } })
  tree = harness.render(render)
  buttonByLabel(panel(), '新增列').props.onClick()
  tree = harness.render(render)
  assert.equal(columnInputs().length, 6)
  assert.equal(columnInputs()[5].props.value, '新字段 6')
  columnInputs()[5].props.onChange({ target: { value: '备注' } })
  tree = harness.render(render)
  // 顶栏与列表用新表名显示；仍不出现英文键名
  assert.ok(textOf(panel()).includes('剧情纪要'))
  assert.ok(!textOf(panel()).includes('field_6'))
  // 点击表格列表切到自定义表
  navButtons().find(el => el.props['data-template-sheet'] === 'relations').props.onClick()
  tree = harness.render(render)
  assert.equal(navButtons().find(el => el.props['data-template-sheet'] === 'relations').props['aria-selected'], 'true')
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '人物志 表名').props.value, '人物志')
  assert.deepEqual(columnInputs().map(el => el.props.value), ['姓名', '备注'])

  // 改自定义表名与字段
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '人物志 表名').props.onChange({ target: { value: '关系人物' } })
  tree = harness.render(render)
  assert.ok(textOf(panel()).includes('未保存'))
  assert.ok(textOf(elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'template')).includes('未保存'))
  assert.ok(textOf(elementsOf(tree).find(el => el.props?.['data-unsaved-banner'] === '1')).includes('有未保存的修改：模板'))
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '字段 1 名称').props.onChange({ target: { value: '名字' } })
  tree = harness.render(render)
  buttonByLabel(panel(), '新增列').props.onClick()
  tree = harness.render(render)
  assert.equal(columnInputs().length, 3)
  assert.equal(columnInputs()[2].props.value, '新字段 3')
  columnInputs()[2].props.onChange({ target: { value: '关系' } })
  tree = harness.render(render)
  assert.ok(!textOf(panel()).includes('field_3'))

  // 改更新节奏：取消自动、每 3 楼、跳过最近 2 楼
  const autoBox = elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 自动更新')
  assert.equal(autoBox.props.checked, true)
  autoBox.props.onChange({ target: { checked: false } })
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 更新频率').props.onChange({ target: { value: '3' } })
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 跳过楼层').props.onChange({ target: { value: '2' } })
  tree = harness.render(render)

  // 上移：每次上移一位，选中状态跟随该表；点两次后成为第一张
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 上移').props.onClick()
  tree = harness.render(render)
  assert.equal(navButtons()[1].props['data-template-sheet'], 'relations')
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 上移').props.onClick()
  tree = harness.render(render)
  assert.equal(navButtons()[0].props['data-template-sheet'], 'relations')
  assert.equal(navButtons()[0].props['aria-selected'], 'true')

  // 新增表格后自动选中新表；删除当前表后回落
  buttonByLabel(panel(), '新增表格').props.onClick()
  tree = harness.render(render)
  assert.ok(navButtons().some(el => textOf(el).includes('自定义表 1')))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '自定义表 1 表名').props.value, '自定义表 1')
  assert.equal(columnInputs().length, 1)
  assert.equal(columnInputs()[0].props.value, '新字段')
  buttonByLabel(panel(), '删除此表').props.onClick()
  tree = harness.render(render)
  assert.ok(!navButtons().some(el => textOf(el).includes('自定义表 1')))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 表名').props.value, '关系人物')

  // 保存为本局覆盖：提交的是结构化模板，含改名、字段、更新节奏与保留的初始行
  await buttonByLabel(panel(), '保存为本局覆盖').props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const saved = calls.filter(call => call.route === 'shujuku/set-game-template').pop()
  assert.equal(saved.args.mode, 'override')
  assert.equal(saved.args.template.sheets[0].key, 'relations')
  assert.equal(saved.args.template.sheets[0].name, '关系人物')
  assert.deepEqual(saved.args.template.sheets[0].columns.map(column => [column.key, column.name]), [['name', '名字'], ['note', '备注'], ['field_3', '关系']])
  assert.deepEqual(saved.args.template.sheets[0].update, { auto: false, frequency: 3, skipFloors: 2 })
  assert.deepEqual(saved.args.template.sheets[0].initialRows, [{ __rowId: 'r_init', name: '默认人物', note: '预置' }])
  assert.equal(saved.args.template.sheets.length, 3)
  const savedChronicle = saved.args.template.sheets.find(sheet => sheet.key === 'chronicle')
  assert.equal(savedChronicle.name, '剧情纪要')
  assert.deepEqual(savedChronicle.columns.map(column => [column.key, column.name]), [
    ['time_span', '时段'], ['location', '地点'], ['chronicle_text', '纪要正文'], ['summary', '概览'], ['code_index', '编码索引'], ['field_6', '备注'],
  ])
  assert.ok(textOf(tree).includes('已把当前模板保存为本局覆盖'))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 表名').props.value, '关系人物')
  const savedScope = elementsOf(panel()).find(el => el.props?.['data-template-scope'])
  assert.equal(savedScope.props['data-template-scope'], 'override')
  assert.ok(textOf(savedScope).includes('当前对局：本局单独覆盖'))
  assert.ok(textOf(savedScope).includes('已覆盖'))
  assert.ok(!calls.some(call => call.route === 'shujuku/injection-settings' || call.route === 'shujuku/set-injection'), '模板保存后不再读取或写入已移除的按人物卡注入接口')

  // 另存为全局预设：带名称提交，不改变当前表单
  elementsOf(panel()).find(el => el.props?.placeholder === '例如：带人物志模板').props.onChange({ target: { value: '我的模板' } })
  tree = harness.render(render)
  await buttonByLabel(panel(), '另存为全局预设').props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const preset = calls.filter(call => call.route === 'shujuku/save-template-preset').pop()
  assert.equal(preset.args.name, '我的模板')
  assert.equal(preset.args.activate, false)
  assert.equal(preset.args.template.sheets[0].name, '关系人物')
  assert.ok(textOf(tree).includes('已保存模板预设「我的模板」'))

  // 还原：回到当前生效模板
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 表名').props.onChange({ target: { value: '临时名' } })
  tree = harness.render(render)
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '临时名 表名').props.value, '临时名')
  buttonByLabel(panel(), '还原').props.onClick()
  tree = harness.render(render)
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '关系人物 表名').props.value, '关系人物')
  assert.ok(!textOf(panel()).includes('有未保存的修改'))
  assert.equal(elementsOf(tree).find(el => el.props?.['data-unsaved-banner'] === '1'), undefined)
  harness.unmount()
})

test('client.js Panel 数据表：系统表按模板列显示与编辑（改表名、字段名、新增列、删除列）', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const view = fullView()
  view.template = {
    version: 1,
    sheets: [
      {
        key: 'globalState', builtin: true, name: '世界状态',
        columns: [{ key: 'weather', name: '天气' }, { key: 'current_location', name: '所在地' }],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
      {
        key: 'protagonistSkills', builtin: true, name: '功法',
        columns: [{ key: 'grade', name: '品阶' }, { key: 'skill_name', name: '名称' }],
        update: { auto: true, frequency: 1, skipFloors: 0 },
      },
    ],
  }
  view.globalState = { ...view.globalState, weather: '雨' }
  view.protagonistSkills = { ...view.protagonistSkills, rows: [{ ...view.protagonistSkills.rows[0], grade: '黄阶' }] }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args ? structuredClone(args) : args })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/update-global' || route === 'shujuku/update-skills') return { ok: true }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: view.template }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const tablesPanel = () => {
    const node = elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'tables')
    assert.ok(node)
    return node
  }
  const cards = () => elementsOf(tablesPanel()).filter(el => el.props?.className === 'sj-global')
  const text = textOf(tablesPanel())
  // 表名、列名、扩展列值按模板显示；被删除的列不显示
  assert.ok(text.includes('世界状态表'))
  assert.ok(text.includes('天气') && text.includes('雨'))
  assert.ok(text.includes('所在地') && text.includes('城东·诊所'))
  assert.ok(text.includes('功法表'))
  assert.ok(text.includes('品阶') && text.includes('黄阶'))
  assert.ok(text.includes('名称') && text.includes('野外急救'))
  assert.ok(!text.includes('上轮场景时间'))
  assert.ok(!text.includes('技能类型'))
  assert.ok(!text.includes('效果描述'))
  assert.ok(!text.includes('天气weather'))

  // 编辑全局数据表：只生成模板列对应的输入项，保存时提交扩展列
  let card = cards().find(node => textOf(node).includes('世界状态表'))
  buttonByLabel(card, '编辑').props.onClick()
  tree = harness.render(render)
  card = cards().find(node => textOf(node).includes('编辑全局数据表') || textOf(node).includes('世界状态表'))
  assert.ok(textOf(card).includes('天气'))
  assert.ok(textOf(card).includes('所在地'))
  assert.ok(!textOf(card).includes('当前时间'))
  const weatherInput = elementsOf(card).find(el => el.type === 'input' && el.props.value === '雨')
  assert.ok(weatherInput, '应能编辑新增的天气字段')
  weatherInput.props.onChange({ target: { value: '晴' } })
  tree = harness.render(render)
  card = cards().find(node => textOf(node).includes('编辑全局数据表'))
  await buttonByLabel(card, '保存').props.onClick()
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const globalCall = calls.filter(call => call.route === 'shujuku/update-global').pop()
  assert.ok(globalCall, '应调用保存全局数据')
  assert.equal(globalCall.args.patch.weather, '晴')
  assert.equal(globalCall.args.patch.current_location, '城东·诊所')
  assert.equal(globalCall.args.patch.cur_time, undefined)
  assert.equal(globalCall.args.patch.elapsed_time, undefined)

  // 编辑主角技能表：只出现模板列，保存保留扩展列与隐藏的内部字段
  card = cards().find(node => textOf(node).includes('功法表'))
  buttonByLabel(card, '编辑').props.onClick()
  tree = harness.render(render)
  card = cards().find(node => textOf(node).includes('编辑主角技能表'))
  const inputs = elementsOf(card).filter(el => el.type === 'input')
  assert.deepEqual(inputs.map(input => input.props.placeholder), ['品阶', '名称（必填）'])
  inputs[0].props.onChange({ target: { value: '玄阶' } })
  tree = harness.render(render)
  card = cards().find(node => textOf(node).includes('编辑主角技能表'))
  await buttonByLabel(card, '保存').props.onClick()
  for (let i = 0; i < 3; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const skillsCall = calls.filter(call => call.route === 'shujuku/update-skills').pop()
  assert.ok(skillsCall, '应调用保存主角技能')
  assert.equal(skillsCall.args.rows[0].grade, '玄阶')
  assert.equal(skillsCall.args.rows[0].skill_name, '野外急救')
  assert.equal(skillsCall.args.rows[0].skill_level, '熟练')
  harness.unmount()
})

test('client.js Panel：系统表可删除与恢复；被删除的系统表卡片不显示', async () => {
  let moduleDef = null
  const fakeWindow = { __ModuleLoader__: { load(definition) { moduleDef = definition } } }
  new Function('window', readFileSync(new URL('../client.js', import.meta.url), 'utf8'))(fakeWindow)
  const harness = createHarness()
  const mod = moduleDef.factory(name => {
    assert.equal(name, 'react')
    return harness.React
  })
  const { Panel } = mod.__test
  const view = fullView()
  const defaultKeys = ['chronicle', 'globalState', 'protagonist', 'options', 'protagonistSkills', 'quests', 'importantCharacters']
  const sheetNames = { chronicle: '纪要', globalState: '全局数据', protagonist: '主角', options: '选项', protagonistSkills: '主角技能', quests: '任务与事件', importantCharacters: '重要角色' }
  view.template = {
    version: 1,
    sheets: defaultKeys.map(key => ({ key, builtin: true, name: sheetNames[key], update: { auto: true, frequency: 1, skipFloors: 0 } })),
    removedBuiltins: ['inventory'],
  }
  const calls = []
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args: args ? structuredClone(args) : args })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(view)
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/templates') return { ok: true, activePreset: '默认模板', presets: [], template: view.template }
      if (route === 'shujuku/set-game-template') return { ok: true, mode: args.mode, template: args.template }
      if (route === 'shujuku/classic-settings') return { ok: true, recentChronicleRows: 15, historyRounds: 5 }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const tablesPanel = () => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'tables')
  const tableText = () => textOf(tablesPanel())
  assert.ok(tableText().includes('全局数据表'))
  assert.ok(tableText().includes('主角技能表'))
  assert.ok(!tableText().includes('背包物品表'))
  assert.ok(!tableText().includes('铜钥匙'))

  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'template').props.onClick()
  tree = harness.render(render)
  const panel = () => elementsOf(tree).find(el => el.props?.['data-tab-panel'] === 'template')
  const navKeys = () => elementsOf(panel()).filter(el => el.props?.['data-template-sheet']).map(el => el.props['data-template-sheet'])
  assert.ok(!navKeys().includes('inventory'))
  assert.ok(textOf(panel()).includes('已删除的系统表'))
  // 恢复背包物品：回到表列表并带默认列
  buttonByLabel(panel(), '恢复背包物品').props.onClick()
  tree = harness.render(render)
  assert.ok(navKeys().includes('inventory'))
  assert.equal(elementsOf(panel()).find(el => el.props?.['aria-label'] === '背包物品 表名').props.value, '背包物品')
  assert.deepEqual(elementsOf(panel()).filter(el => /^字段 \d+ 名称$/.test(el.props?.['aria-label'] || '')).map(el => el.props.value), ['物品名称', '数量', '描述/效果', '分类'])
  // 再删除；并选中全局数据删除
  buttonByLabel(panel(), '删除此表').props.onClick()
  tree = harness.render(render)
  assert.ok(!navKeys().includes('inventory'))
  assert.ok(textOf(panel()).includes('已删除的系统表'))
  elementsOf(panel()).find(el => el.props?.['data-template-sheet'] === 'globalState').props.onClick()
  tree = harness.render(render)
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '全局数据 表名').props.value
  elementsOf(panel()).find(el => el.props?.['aria-label'] === '全局数据 上移') // 存在操作
  buttonByLabel(panel(), '删除此表').props.onClick()
  tree = harness.render(render)
  assert.ok(!navKeys().includes('globalState'))
  // 还原可撤销草稿中的删除
  buttonByLabel(panel(), '还原').props.onClick()
  tree = harness.render(render)
  assert.ok(navKeys().includes('globalState'))
  assert.ok(!navKeys().includes('inventory'))
  // 保存删除
  elementsOf(panel()).find(el => el.props?.['data-template-sheet'] === 'globalState').props.onClick()
  tree = harness.render(render)
  buttonByLabel(panel(), '删除此表').props.onClick()
  tree = harness.render(render)
  await buttonByLabel(panel(), '保存为本局覆盖').props.onClick()
  for (let i = 0; i < 4; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const saved = calls.filter(call => call.route === 'shujuku/set-game-template').pop()
  assert.ok(saved.args.template.removedBuiltins.includes('globalState'))
  assert.ok(saved.args.template.removedBuiltins.includes('inventory'))
  assert.ok(!saved.args.template.sheets.some(sheet => sheet.key === 'globalState' || sheet.key === 'inventory'))
  assert.equal(saved.args.template.sheets.length, 6)
  harness.unmount()
})

test('client.js Panel 记忆策略：读取本局策略并在设置页切换保存', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  let currentStrategy = 'llm'
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false, memoryStrategy: currentStrategy }
      if (route === 'shujuku/set-memory-strategy') {
        currentStrategy = args?.strategy === 'llm' ? 'llm' : 'classic'
        return { ok: true, memoryStrategy: currentStrategy }
      }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'settings').props.onClick()
  tree = harness.render(render)
  const selectOf = () => elementsOf(tree).find(el => el.props?.['data-memory-strategy'] === 'select')
  assert.equal(selectOf().props.value, 'llm')
  assert.ok(textOf(tree).includes('当前：LLM 逻辑召回'))
  await selectOf().props.onChange({ target: { value: 'classic' } })
  for (let i = 0; i < 5; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const saved = calls.find(call => call.route === 'shujuku/set-memory-strategy')
  assert.ok(saved)
  assert.deepEqual(saved.args, { gameId: 'g1', strategy: 'classic' })
  assert.equal(selectOf().props.value, 'classic')
  assert.ok(textOf(tree).includes('本局已切换为经典表格记忆。'))
  harness.unmount()
})

test('client.js Panel 记忆账单：显示 LLM 逻辑召回成功与回退经典详情', async () => {
  const { harness, Panel } = loadPanelModule()
  const baseSources = {
    tables: { injected: [], rows: {} },
    customTables: { injected: [], rows: {} },
    characters: { total: 0, indexInjected: false, injectedRows: 0, matched: [] },
  }
  const budget = { maxCharsPerSection: 8000, maxSections: 32, maxTotalChars: 256000, usedChars: 100, usedSections: 1 }
  const success = {
    recordedAt: '2026-12-28T05:00:00.000Z',
    requestedStrategy: 'llm',
    strategy: 'llm',
    strategyLabel: 'LLM 逻辑召回',
    budget,
    sources: {
      ...baseSources,
      chronicle: { total: 3, injected: 1, excludedConsolidated: 0 },
      bigSummaries: { total: 1, injected: 0 },
    },
    omissions: {
      policy: { consolidatedChronicleRows: 0, disabledTables: [], templateInactiveTables: [], excludedBigSummaries: 1 },
      budget: { sections: 0, chars: 0 },
    },
    llmRecall: {
      status: 'ok', candidateCount: 3, catalogChars: 120, elapsedMs: 450,
      selected: [{ code: 'AM0001', reason: '茶馆旧事' }],
    },
  }
  const fallbackReceipt = {
    recordedAt: '2026-12-28T05:01:00.000Z',
    requestedStrategy: 'llm',
    strategy: 'classic',
    strategyLabel: '经典表格记忆',
    budget,
    sources: {
      ...baseSources,
      chronicle: { total: 3, injected: 1, excludedConsolidated: 2 },
      bigSummaries: { total: 1, injected: 1 },
    },
    omissions: {
      policy: { consolidatedChronicleRows: 2, disabledTables: [], templateInactiveTables: [] },
      budget: { sections: 0, chars: 0 },
    },
    fallback: { from: 'llm', to: 'classic', reason: 'timeout' },
    llmRecall: { status: 'failed', candidateCount: 3, catalogChars: 120, elapsedMs: 25000, selected: [], reason: 'timeout' },
  }
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/memory-receipts') return { entries: [success, fallbackReceipt] }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'receipts').props.onClick()
  tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  for (const expected of [
    'LLM 逻辑召回',
    'LLM 逻辑召回 → 回退经典',
    '不注入大总结 1 条',
    'LLM 召回：成功；候选 3 条 / 目录 120 字；耗时 450 ms；选中：AM0001(茶馆旧事)',
    'LLM 召回：失败；候选 3 条 / 目录 120 字；耗时 25000 ms；选中：无；回退经典：模型调用超时',
    '大总结：注入 0 / 共 1 条',
    '大总结：注入 1 / 共 1 条',
  ]) {
    assert.ok(text.includes(expected), `记忆账单应显示：${expected}`)
  }
  harness.unmount()
})

test('client.js Panel 记忆账单：读取失败时显示失败原因，不冒充尚无账单', async () => {
  const { harness, Panel } = loadPanelModule()
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/memory-receipts') throw new Error('账单服务暂时不可用')
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'receipts').props.onClick()
  tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const text = textOf(tree)
  assert.ok(text.includes('读取失败：账单服务暂时不可用'))
  assert.ok(!text.includes('尚无记忆账单。下次生成正文时会记录。'))
  harness.unmount()
})

test('client.js Panel 记忆账单：页签按需读取并展示策略、来源、预算与排除省略', async () => {
  const { harness, Panel } = loadPanelModule()
  const calls = []
  const receipt = {
    recordedAt: '2026-12-28T03:20:00.000Z',
    strategy: 'classic',
    strategyLabel: '经典表格记忆',
    budget: { maxCharsPerSection: 8000, maxSections: 2, maxTotalChars: 16000, usedChars: 7000, usedSections: 2 },
    sources: {
      tables: { injected: ['globalState', 'inventory'], rows: { globalState: 1, inventory: 2 } },
      customTables: { injected: ['地点志'], rows: { 地点志: 3 } },
      chronicle: { total: 5, injected: 3, excludedConsolidated: 2 },
      bigSummaries: { total: 1, injected: 1 },
      characters: { total: 2, indexInjected: true, injectedRows: 2, matched: ['林默'] },
    },
    omissions: {
      policy: { consolidatedChronicleRows: 2, disabledTables: ['protagonistSkills'], templateInactiveTables: ['quests'] },
      budget: { sections: 1, chars: 1200 },
    },
  }
  const ui = {
    apiVersion: 2,
    async callHost(route, args) {
      calls.push({ route, args })
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') return { autoSummarize: false }
      if (route === 'shujuku/memory-receipts') return { entries: [receipt] }
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  // 默认纪要页不读取账单，切到记忆账单页才按需读取。
  assert.ok(!calls.some(call => call.route === 'shujuku/memory-receipts'))
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'receipts').props.onClick()
  tree = harness.render(render)
  for (let i = 0; i < 6; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  const receiptCall = calls.find(call => call.route === 'shujuku/memory-receipts')
  assert.ok(receiptCall)
  assert.deepEqual(receiptCall.args, { gameId: 'g1', limit: 50 })
  const text = textOf(tree)
  for (const expected of [
    '记忆账单（仅本次运行保留）',
    '经典表格记忆',
    '共 7000 字 / 总容量 16000 字',
    '2/2 段（单段上限 8000 字）',
    '预算省略 1 段/1200 字',
    '预算：实际 2 段 / 7000 字；上限 2 段、单段 8000 字（总容量 16000 字）',
    '数据表：全局数据表 1 行、背包物品表 2 行；自定义表：地点志 3 行',
    '纪要：注入 3 / 共 5 条（已归纳未注入 2 条）',
    '大总结：注入 1 / 共 1 条；重要角色：索引已注入（2 行），命中 林默（共 2 名）',
    '策略排除：已归纳纪要 2 条；人物卡关闭的表：主角技能表；模板未启用的表：任务与事件表',
    '预算省略：1 段 / 1200 字',
  ]) {
    assert.ok(text.includes(expected), `记忆账单应显示：${expected}`)
  }
  harness.unmount()
})

test('client.js Panel 记忆策略：设置读取失败时禁用选择并提示未读取，不冒充经典', async () => {
  const { harness, Panel } = loadPanelModule()
  const ui = {
    apiVersion: 2,
    async callHost(route) {
      if (route === 'shujuku/host-status') return { allowed: true, reason: '' }
      if (route === 'shujuku/read') return structuredClone(fullView())
      if (route === 'shujuku/logs') return { entries: [] }
      if (route === 'shujuku/settings') throw new Error('设置读取失败')
      throw new Error(`意外的宿主调用：${route}`)
    },
  }
  const render = () => Panel({ ui, gameId: 'g1' })
  let tree = harness.render(render)
  for (let i = 0; i < 8; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = harness.render(render)
  }
  elementsOf(tree).find(el => el.props?.role === 'tab' && el.props['data-tab'] === 'settings').props.onClick()
  tree = harness.render(render)
  const select = elementsOf(tree).find(el => el.props?.['data-memory-strategy'] === 'select')
  assert.ok(select)
  assert.equal(select.props.disabled, true)
  const text = textOf(tree)
  assert.ok(text.includes('尚未读取到当前策略，请刷新重试。'))
  assert.ok(!text.includes('当前：经典表格记忆'))
  harness.unmount()
})
