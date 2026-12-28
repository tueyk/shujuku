// shujuku 浏览器侧面板：展示与编辑八张表，查看只读大总结，管理经典窗口与补总结。
// 数据读写全部经宿主插件接口（tavernUi.callHost），不直接访问宿主页面或数据文件。
window.__ModuleLoader__.load({
  id: 'shujuku',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const PLUGIN = 'shujuku'
    const PANEL_ID = 'chronicle'
    const PANEL_TABS = [
      { id: 'notes', label: '纪要' },
      { id: 'receipts', label: '记忆账单' },
      { id: 'tables', label: '数据表' },
      { id: 'custom', label: '自定义表' },
      { id: 'template', label: '模板' },
      { id: 'update', label: '更新配置' },
      { id: 'locks', label: '表格锁定' },
      { id: 'settings', label: '设置' },
      { id: 'logs', label: '调试日志' },
    ]
    const DEFAULT_TEMPLATE_COLUMNS = {
      chronicle: [['time_span', '时间跨度'], ['location', '地点'], ['chronicle_text', '纪要正文'], ['summary', '概览'], ['code_index', '编码索引']],
      globalState: [['time_mode', '时间模式'], ['baseline_time', '计时基线'], ['current_location', '当前地点'], ['cur_time', '当前时间'], ['prev_scene_time', '上轮场景时间'], ['elapsed_time', '经过的时间']],
      protagonist: [['char_name', '人物名称'], ['gender_age', '性别/年龄'], ['gender', '性别'], ['age_anchor', '年龄锚点'], ['appearance', '外貌特征'], ['occupation', '职业/身份'], ['past_experience', '过往经历'], ['personality', '性格特点']],
      options: [['option_1', '选项一'], ['option_2', '选项二'], ['option_3', '选项三'], ['option_4', '选项四']],
      protagonistSkills: [['skill_name', '技能名称'], ['skill_type', '技能类型'], ['skill_level', '技能等级/阶段'], ['effect_desc', '效果描述']],
      inventory: [['item_name', '物品名称'], ['quantity', '数量'], ['description', '描述/效果'], ['category', '分类']],
      quests: [['quest_name', '任务名称'], ['quest_type', '任务类型'], ['issuer', '发布者'], ['detail_desc', '详细描述'], ['current_progress', '当前进度'], ['time_limit', '任务时限'], ['reward', '奖励'], ['penalty', '惩罚']],
      importantCharacters: [['name', '姓名'], ['is_absent', '是否离场'], ['gender_age', '性别/年龄'], ['gender', '性别'], ['age_anchor', '年龄锚点'], ['brief_intro', '一句话介绍'], ['appearance', '外貌特征'], ['key_items', '持有重要物品'], ['past_experience', '过往经历']],
    }
    const DEFAULT_SHEET_BY_KEY = {
      chronicle: '纪要', globalState: '全局数据', protagonist: '主角', options: '选项',
      protagonistSkills: '主角技能', inventory: '背包物品', quests: '任务与事件', importantCharacters: '重要角色',
    }
    const defaultTemplateColumns = sheetKey => (DEFAULT_TEMPLATE_COLUMNS[sheetKey] || []).map(([key, name]) => ({ key, name }))
    // 模板表单的可编辑副本：补齐每表更新配置的默认值，保留自定义表列、初始行与稳定标识。
    const cloneTemplateForm = template => ({
      ...(template || {}),
      version: template?.version ?? 1,
      sheets: (Array.isArray(template?.sheets) ? template.sheets : []).map(sheet => ({
        ...sheet,
        update: {
          auto: sheet?.update?.auto !== false,
          frequency: sheet?.update?.frequency ?? 1,
          skipFloors: sheet?.update?.skipFloors ?? 0,
        },
        ...(sheet?.builtin === false
          ? {
              columns: (Array.isArray(sheet.columns) ? sheet.columns : []).map(column => ({ ...column })),
              initialRows: (Array.isArray(sheet.initialRows) ? sheet.initialRows : []).map(row => ({ ...row })),
            }
          : {
              columns: (Array.isArray(sheet?.columns) && sheet.columns.length ? sheet.columns : defaultTemplateColumns(sheet?.key)).map(column => ({ ...column })),
            }),
      })),
    })
    const UPDATE_PRESETS = [
      { id: 'timely', label: '及时', description: '每新增 1 楼触发自动整理，每次最多交给模型 2 楼。', values: { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 } },
      { id: 'balanced', label: '均衡', description: '每新增 3 楼触发一次自动整理，每次最多交给模型 3 楼。', values: { autoUpdateThreshold: 3, autoUpdateFrequency: 3, updateBatchSize: 3 } },
      { id: 'economy', label: '省调用', description: '每新增 5 楼触发一次自动整理，每次最多交给模型 5 楼。', values: { autoUpdateThreshold: 5, autoUpdateFrequency: 5, updateBatchSize: 5 } },
    ]
    const updatePresetOf = drafts => UPDATE_PRESETS.find(preset => (
      Object.entries(preset.values).every(([key, value]) => String(drafts?.[key] ?? '').trim() === String(value))
    )) || null
    const filterLogEntries = (entries, level, query) => {
      const needle = String(query || '').trim().toLowerCase()
      return (Array.isArray(entries) ? entries : []).filter(entry => {
        if (level !== 'all' && (entry?.level || 'info') !== level) return false
        if (!needle) return true
        return [entry?.level, entry?.stage, entry?.message, entry?.detail]
          .some(value => String(value ?? '').toLowerCase().includes(needle))
      })
    }

    const CSS = `
.sj-panel {
  --sj-ink: var(--dsw-alias-label-primary, inherit);
  --sj-muted: var(--dsw-alias-label-secondary, color-mix(in srgb, currentColor 62%, transparent));
  --sj-surface: var(--dsw-alias-bg-layer-1, color-mix(in srgb, currentColor 4%, transparent));
  --sj-border: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent));
  --sj-accent: var(--dsw-alias-brand-primary, #4b6bfb);
  --sj-error: var(--dsw-alias-state-error-primary, #c64545);
  --sj-ok: var(--dsw-alias-state-success-primary, #248a68);
  --sj-warn: var(--dsw-alias-state-warning-primary, #9a6b20);
  display: flex; flex-direction: column; gap: 10px;
  height: 100%; min-height: 0; overflow-y: auto; padding: 10px 10px 24px;
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1, Canvas));
  box-sizing: border-box; color: var(--sj-ink); font-size: 13px; line-height: 1.6;
}
.sj-panel * { box-sizing: border-box; }
.sj-tabs { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 9px; border: 1px solid var(--sj-border); background: var(--sj-surface); }
.sj-tab {
  appearance: none; border: 1px solid transparent; background: transparent; color: var(--sj-muted);
  font: inherit; font-size: 12px; line-height: 1.3; padding: 4px 9px; border-radius: 6px; cursor: pointer; white-space: nowrap;
}
.sj-tab:hover { color: var(--sj-ink); }
.sj-tab.sj-tab-active {
  color: var(--sj-accent); font-weight: 600;
  background: color-mix(in srgb, var(--sj-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--sj-accent) 32%, var(--sj-border));
}
.sj-tab-dirty { margin-left: 4px; color: var(--sj-warn); font-size: 10px; font-weight: 600; }
.sj-tab-panel { display: flex; flex-direction: column; gap: 10px; }
.sj-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.sj-head-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px; }
.sj-title { font-size: 15px; font-weight: 600; }
.sj-meta { margin-top: 2px; font-size: 12px; color: var(--sj-muted); }
.sj-btn {
  appearance: none; display: inline-flex; align-items: center; justify-content: center;
  min-height: 28px; padding: 4px 11px; border-radius: 7px; cursor: pointer;
  border: 1px solid color-mix(in srgb, var(--sj-accent) 42%, var(--sj-border));
  background: color-mix(in srgb, var(--sj-accent) 11%, var(--sj-surface));
  color: var(--sj-ink); font: inherit; font-size: 12px; line-height: 1.3; white-space: nowrap;
}
.sj-btn:hover:not(:disabled) { border-color: var(--sj-accent); }
.sj-btn:disabled { opacity: 0.48; cursor: not-allowed; }
.sj-btn-small { min-height: 24px; padding: 2px 8px; font-size: 12px; }
.sj-btn-plain { background: var(--sj-surface); border-color: var(--sj-border); }
.sj-box { padding: 7px 9px; border-radius: 8px; border: 1px solid var(--sj-border); background: var(--sj-surface); font-size: 12px; white-space: pre-wrap; word-break: break-word; }
.sj-error { color: var(--sj-error); border-color: color-mix(in srgb, var(--sj-error) 40%, var(--sj-border)); }
.sj-notice { color: var(--sj-ok); }
.sj-unsaved { color: var(--sj-warn); border-color: color-mix(in srgb, var(--sj-warn) 38%, var(--sj-border)); }
.sj-danger-zone { border-color: color-mix(in srgb, var(--sj-error) 26%, var(--sj-border)); }
.sj-confirm { border-color: color-mix(in srgb, var(--sj-error) 36%, var(--sj-border)); }
.sj-btn-danger { color: var(--sj-error); background: color-mix(in srgb, var(--sj-error) 8%, var(--sj-surface)); border-color: color-mix(in srgb, var(--sj-error) 42%, var(--sj-border)); }
.sj-btn-danger:hover:not(:disabled) { border-color: var(--sj-error); }
.sj-auto { display: flex; align-items: flex-start; gap: 7px; padding: 7px 9px; border-radius: 8px; border: 1px solid var(--sj-border); background: var(--sj-surface); font-size: 12px; }
.sj-auto input { margin-top: 3px; accent-color: var(--sj-accent); }
.sj-auto-text { display: flex; flex-direction: column; gap: 2px; }
.sj-auto-hint { color: var(--sj-muted); font-size: 11px; line-height: 1.45; }
.sj-inject { display: flex; flex-direction: column; gap: 6px; padding: 8px 9px; border-radius: 8px; border: 1px solid var(--sj-border); background: var(--sj-surface); font-size: 12px; }
.sj-inject-title { font-weight: 600; }
.sj-inject-hint { color: var(--sj-muted); font-size: 11px; line-height: 1.45; }
.sj-inject-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 4px 10px; }
.sj-global { display: grid; grid-template-columns: auto 1fr; gap: 3px 8px; padding: 8px 10px; border-radius: 9px; border: 1px solid var(--sj-border); background: var(--sj-surface); font-size: 12px; }
.sj-global-title { grid-column: 1 / -1; margin-bottom: 2px; font-size: 12px; font-weight: 600; }
.sj-global-label { color: var(--sj-muted); font-size: 11px; white-space: nowrap; }
.sj-global-value { word-break: break-word; }
.sj-global-empty { grid-column: 1 / -1; color: var(--sj-muted); font-size: 11px; }
.sj-view-sep { grid-column: 1 / -1; border-top: 1px solid var(--sj-border); margin: 3px 0; }
.sj-skill-row { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 6px; border: 1px solid var(--sj-border); border-radius: 8px; }
.sj-skill-row .sj-input { flex: 1 1 100px; min-width: 0; }
.sj-anchor-row { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; width: 100%; }
.sj-anchor-row .sj-input { flex: 1 1 110px; min-width: 0; }
.sj-anchor-approx { display: inline-flex; align-items: center; gap: 3px; color: var(--sj-muted); font-size: 11px; white-space: nowrap; }
.sj-empty { padding: 18px 8px; text-align: center; color: var(--sj-muted); font-size: 12px; }
.sj-list { display: flex; flex-direction: column; gap: 9px; }
.sj-card { display: flex; flex-direction: column; gap: 6px; padding: 10px; border-radius: 9px; border: 1px solid var(--sj-border); background: var(--sj-surface); }
.sj-rowhead { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; }
.sj-code { padding: 0 6px; border-radius: 5px; background: color-mix(in srgb, var(--sj-accent) 13%, transparent); color: var(--sj-accent); font-size: 11px; font-weight: 600; }
.sj-time { font-size: 12px; color: var(--sj-muted); word-break: break-word; }
.sj-line { font-size: 12px; word-break: break-word; }
.sj-label { display: inline-block; margin-right: 5px; color: var(--sj-muted); font-size: 11px; }
.sj-body { font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
.sj-actions { display: flex; justify-content: flex-end; gap: 6px; }
.sj-edit { display: flex; flex-direction: column; gap: 7px; }
.sj-field { display: flex; flex-direction: column; gap: 3px; }
.sj-input {
  width: 100%; padding: 5px 7px; border-radius: 6px; border: 1px solid var(--sj-border);
  background: var(--dsw-specific-input-major, transparent); color: var(--sj-ink);
  font: inherit; font-size: 12px; line-height: 1.5;
}
.sj-textarea { min-height: 90px; resize: vertical; white-space: pre-wrap; }
.sj-template-pickers { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
.sj-template-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 12px; }
.sj-template-presets .sj-row { padding: 3px 8px; }
.sj-template-save { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.sj-viz { display: flex; flex-direction: column; gap: 8px; padding: 8px; border: 1px solid var(--sj-border); border-radius: 9px; background: var(--sj-surface); }
.sj-viz-brand { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.sj-viz-brand > span:first-child { font-size: 13px; font-weight: 700; }
.sj-viz-tag { font-size: 11px; color: var(--sj-muted); }
.sj-viz-nav { display: flex; flex-direction: column; gap: 4px; }
.sj-viz-navitem {
  display: flex; flex-direction: column; align-items: flex-start; gap: 1px; width: 100%;
  padding: 6px 8px; border-radius: 7px; border: 1px solid var(--sj-border); background: transparent;
  color: var(--sj-ink); font: inherit; font-size: 12px; line-height: 1.4; text-align: left; cursor: pointer;
}
.sj-viz-navitem small { font-size: 10.5px; color: var(--sj-muted); }
.sj-viz-navitem:hover { border-color: color-mix(in srgb, var(--sj-accent) 45%, var(--sj-border)); }
.sj-viz-navitem.sj-viz-navitem-active { border-color: color-mix(in srgb, var(--sj-accent) 55%, var(--sj-border)); background: color-mix(in srgb, var(--sj-accent) 10%, transparent); }
.sj-viz-panel { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-radius: 8px; border: 1px solid var(--sj-border); background: color-mix(in srgb, currentColor 3%, transparent); }
.sj-viz-panel-title { font-size: 12px; font-weight: 600; margin-top: 2px; }
.sj-viz-readonly { padding: 4px 0; font-size: 12px; }
.sj-viz-columns { display: flex; flex-direction: column; gap: 4px; }
.sj-viz-column { display: flex; align-items: center; gap: 6px; }
.sj-viz-column .sj-input { flex: 1 1 100px; min-width: 0; }
.sj-viz-column-no { font-size: 10.5px; color: var(--sj-muted); min-width: 18px; }
.sj-tpl-update { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 12px; color: var(--sj-muted); }
.sj-tpl-num { display: inline-flex; align-items: center; gap: 4px; }
.sj-tpl-num .sj-input { width: 64px; padding: 3px 6px; }
.sj-check { display: inline-flex; align-items: center; gap: 4px; }
.sj-check input { margin: 0; accent-color: var(--sj-accent); }
.sj-switch-row { display: flex; flex-direction: column; gap: 3px; }
.sj-switch-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sj-switch-label { font-weight: 500; }
.sj-switch-desc { color: var(--sj-muted); font-size: 11px; line-height: 1.5; }
.sj-switch {
  appearance: none; flex: 0 0 auto; position: relative; width: 36px; height: 20px; padding: 2px;
  border-radius: 999px; border: 1px solid var(--sj-border);
  background: color-mix(in srgb, currentColor 14%, transparent); cursor: pointer;
  transition: background-color 0.15s, border-color 0.15s;
}
.sj-switch-thumb { display: block; width: 14px; height: 14px; border-radius: 50%; background: var(--sj-ink); transition: transform 0.15s; }
.sj-switch:hover:not(:disabled) { border-color: var(--sj-accent); }
.sj-switch-on { background: var(--sj-accent); border-color: var(--sj-accent); }
.sj-switch-on .sj-switch-thumb { transform: translateX(16px); background: #fff; }
.sj-switch:disabled { opacity: 0.48; cursor: not-allowed; }
.sj-switch:focus-visible { outline: 2px solid color-mix(in srgb, var(--sj-accent) 55%, transparent); outline-offset: 2px; }
.sj-segmented { display: flex; flex-wrap: wrap; gap: 4px; padding: 3px; border-radius: 8px; border: 1px solid var(--sj-border); background: var(--sj-surface); }
.sj-segment {
  appearance: none; flex: 1 1 72px; padding: 5px 8px; border-radius: 6px; border: 1px solid transparent;
  background: transparent; color: var(--sj-muted); font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer;
}
.sj-segment:hover:not(:disabled) { color: var(--sj-ink); }
.sj-segment.sj-segment-active {
  color: var(--sj-accent); font-weight: 600;
  background: color-mix(in srgb, var(--sj-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--sj-accent) 32%, var(--sj-border));
}
.sj-segment:disabled { opacity: 0.48; cursor: not-allowed; }
.sj-cadence { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 1px solid var(--sj-border); }
.sj-cadence-off { opacity: 0.55; }
.sj-disclosure { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--sj-border); padding-top: 8px; }
.sj-disclosure-head {
  appearance: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;
  padding: 0; border: 0; background: transparent; color: var(--sj-ink); font: inherit; font-size: 12px; font-weight: 600; text-align: left; cursor: pointer;
}
.sj-disclosure-meta { color: var(--sj-muted); font-size: 11px; font-weight: 400; }
.sj-disclosure-head:disabled { cursor: not-allowed; }
.sj-scope-status {
  display: flex; flex-direction: column; gap: 4px; padding: 7px 9px; border-radius: 8px;
  border: 1px solid var(--sj-border); background: color-mix(in srgb, currentColor 3%, transparent); font-size: 12px;
}
.sj-scope-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.sj-scope-current { word-break: break-word; }
.sj-scope-meta { color: var(--sj-muted); font-size: 11px; line-height: 1.45; }
.sj-badge {
  display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px;
  border: 1px solid var(--sj-border); background: var(--sj-surface); color: var(--sj-muted);
  font-size: 10.5px; font-weight: 500; line-height: 1.5; white-space: nowrap;
}
.sj-badge-accent {
  color: var(--sj-accent); border-color: color-mix(in srgb, var(--sj-accent) 35%, var(--sj-border));
  background: color-mix(in srgb, var(--sj-accent) 10%, transparent);
}
.sj-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px; border: 1px solid var(--sj-border); border-radius: 8px; font-size: 12px; }
.sj-row .sj-label { min-width: 68px; }
.sj-check-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 12px; }
.sj-check-row label { display: inline-flex; align-items: center; gap: 4px; }
.sj-check-row input { accent-color: var(--sj-accent); margin: 0; }
.sj-logs-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.sj-log-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 6px; align-items: end; }
.sj-log-list { display: flex; flex-direction: column; gap: 3px; }
.sj-log-item { padding: 4px 6px; border-radius: 6px; background: var(--sj-surface); border: 1px solid var(--sj-border); font-size: 11px; }
.sj-log-summary { cursor: pointer; white-space: pre-wrap; word-break: break-word; }
.sj-log-error .sj-log-summary { color: var(--sj-error); }
.sj-log-warn .sj-log-summary { color: #b7791f; }
.sj-log-detail { margin: 4px 0 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; line-height: 1.45; max-height: 160px; overflow: auto; }
`

    const call = (ui, path, args) => ui.callHost(`${PLUGIN}/${path}`, args)
    const messageOf = error => String(error?.message || error || '操作失败')
    // 宿主重启或更新期间，HTTP/WS 可能短暂断开或尚未重新挂载 shujuku 处理函数。只读调用自动重试，
    // 写入动作不重试，避免重复执行；重试耗尽仍失败时由运行门控显示阻塞提示和“重新检查”。
    const TRANSIENT_READ_RETRY_DELAYS = [200, 400, 800, 1200, 1600]
    const waitForRetry = ms => new Promise(resolve => setTimeout(resolve, ms))
    const isTransientReadError = error => /Failed to fetch|fetch failed|NetworkError|Load failed|network\s*error|ECONN(?:REFUSED|RESET)|socket hang up|other side closed|UND_ERR_SOCKET|Service Unavailable|Bad Gateway|Gateway Timeout|没有(?:找到|名为).*?(?:插件|处理函数|shujuku)|未找到.*?(?:插件|处理函数)|插件未加载|插件处理函数/i.test(messageOf(error))
    const isTransientGateReason = reason => /无法确认|未提供|无法连接|尚未加载|插件未加载|暂不运行/.test(String(reason || ''))
    const formatLogTime = entry => {
      const date = new Date(entry?.at)
      return Number.isNaN(date.getTime()) ? String(entry?.at || '') : date.toLocaleTimeString('zh-CN', { hour12: false })
    }
    const formatLogEntry = entry => {
      const head = `[${formatLogTime(entry)}] [${entry?.level || 'info'}] ${entry?.stage || ''}: ${entry?.message || ''}`
      return entry?.detail ? `${head}\n${entry.detail}` : head
    }
    const RECEIPT_TABLE_LABELS = {
      globalState: '全局数据表',
      protagonist: '主角信息表',
      options: '选项表',
      protagonistSkills: '主角技能表',
      inventory: '背包物品表',
      quests: '任务与事件表',
      importantCharacters: '重要角色表',
    }
    const receiptTableLabel = key => RECEIPT_TABLE_LABELS[key] || String(key || '未知表')
    const LLM_FALLBACK_REASON_LABELS = {
      timeout: '模型调用超时',
      aborted: '调用已取消',
      model_call_failed: '模型调用失败',
      missing_recall_tag: '输出缺少召回标签',
      no_valid_codes: '输出中没有有效的纪要编码',
      host_run_task_unavailable: '宿主不支持后台模型调用',
      invalid_recall_tags: '输出召回格式不合法',
      invalid_recall_content: '输出召回格式不合法',
      invalid_recall_item: '输出召回条目格式不合法',
      too_many_codes: '选中条数超过上限',
      unknown_code: '选中了不存在的纪要编码',
      duplicate_code: '选中了重复的纪要编码',
      strategy_read_failed: '读取本局记忆策略失败',
    }
    const receiptListText = list => (Array.isArray(list) && list.length > 0 ? list.join('、') : '无')
    const receiptRowEntries = (keys, rows, labelOf = value => String(value)) => {
      const list = Array.isArray(keys) ? keys : []
      if (list.length === 0) return '无'
      const rowMap = rows && typeof rows === 'object' ? rows : {}
      return list.map(key => `${labelOf(key)}${Number.isFinite(rowMap[key]) ? ` ${rowMap[key]} 行` : ''}`).join('、')
    }
    const formatReceiptSummary = entry => {
      const budget = entry?.budget || {}
      const omitted = entry?.omissions?.budget || {}
      const usedChars = Number.isFinite(budget.usedChars) ? budget.usedChars : 0
      const usedSections = Number.isFinite(budget.usedSections) ? budget.usedSections : 0
      const maxSections = Number.isFinite(budget.maxSections) ? budget.maxSections : '-'
      const maxPer = Number.isFinite(budget.maxCharsPerSection) ? budget.maxCharsPerSection : '-'
      const maxTotal = Number.isFinite(budget.maxTotalChars) ? budget.maxTotalChars : '-'
      const parts = [
        formatLogTime({ at: entry?.recordedAt }),
        entry?.fallback?.reason === 'strategy_read_failed'
          ? '记忆策略读取失败 → 回退经典'
          : (entry?.fallback?.from === 'llm' && entry?.strategy === 'classic'
              ? 'LLM 逻辑召回 → 回退经典'
              : (entry?.strategyLabel || entry?.strategy || '未知策略')),
        `共 ${usedChars} 字 / 总容量 ${maxTotal} 字`,
        `${usedSections}/${maxSections} 段（单段上限 ${maxPer} 字）`,
      ]
      if (omitted.sections > 0) parts.push(`预算省略 ${omitted.sections} 段/${omitted.chars || 0} 字`)
      return parts.join(' · ')
    }
    const formatReceiptLines = entry => {
      const sources = entry?.sources || {}
      const tables = sources.tables || {}
      const customTables = sources.customTables || {}
      const chronicle = sources.chronicle || {}
      const summaries = sources.bigSummaries || {}
      const characters = sources.characters || {}
      const policy = entry?.omissions?.policy || {}
      const omitted = entry?.omissions?.budget || {}
      const budget = entry?.budget || {}
      const disabledTables = receiptListText((Array.isArray(policy.disabledTables) ? policy.disabledTables : []).map(receiptTableLabel))
      const templateInactive = receiptListText((Array.isArray(policy.templateInactiveTables) ? policy.templateInactiveTables : []).map(receiptTableLabel))
      const usedChars = Number.isFinite(budget.usedChars) ? budget.usedChars : 0
      const usedSections = Number.isFinite(budget.usedSections) ? budget.usedSections : 0
      const maxSections = Number.isFinite(budget.maxSections) ? budget.maxSections : '-'
      const maxPer = Number.isFinite(budget.maxCharsPerSection) ? budget.maxCharsPerSection : '-'
      const maxTotal = Number.isFinite(budget.maxTotalChars) ? budget.maxTotalChars : '-'
      const excludedBigSummaries = Number.isFinite(policy.excludedBigSummaries) && policy.excludedBigSummaries > 0
        ? `；不注入大总结 ${policy.excludedBigSummaries} 条`
        : ''
      const lines = [
        `预算：实际 ${usedSections} 段 / ${usedChars} 字；上限 ${maxSections} 段、单段 ${maxPer} 字（总容量 ${maxTotal} 字）`,
        `数据表：${receiptRowEntries(tables.injected, tables.rows, receiptTableLabel)}；自定义表：${receiptRowEntries(customTables.injected, customTables.rows)}`,
        `纪要：注入 ${chronicle.injected ?? 0} / 共 ${chronicle.total ?? 0} 条（已归纳未注入 ${chronicle.excludedConsolidated ?? 0} 条）`,
        `大总结：注入 ${summaries.injected ?? 0} / 共 ${summaries.total ?? 0} 条；重要角色：索引${characters.indexInjected ? `已注入（${characters.injectedRows ?? '-'} 行）` : '未注入'}，命中 ${receiptListText(characters.matched)}（共 ${characters.total ?? 0} 名）`,
        `策略排除：已归纳纪要 ${policy.consolidatedChronicleRows ?? chronicle.excludedConsolidated ?? 0} 条${excludedBigSummaries}；人物卡关闭的表：${disabledTables}；模板未启用的表：${templateInactive}`,
        `预算省略：${omitted.sections ?? 0} 段 / ${omitted.chars ?? 0} 字`,
      ]
      if (entry?.requestedStrategy === 'llm' || entry?.llmRecall) {
        const llm = entry.llmRecall || {}
        const selected = Array.isArray(llm.selected) && llm.selected.length > 0
          ? llm.selected.map(item => `${item.code}${item.reason ? `(${item.reason})` : ''}`).join('、')
          : (llm.status === 'ok'
              ? (llm.reason === 'empty_catalog'
                  ? '无（没有纪要）'
                  : (llm.reason === 'chronicle_disabled'
                      ? '无（纪要表未启用）'
                      : (llm.reason === 'template_read_failed' ? '无（模板读取失败）' : '无（合法空清单）')))
              : '无')
        const fallbackReason = entry?.fallback?.reason
          ? (LLM_FALLBACK_REASON_LABELS[entry.fallback.reason] || entry.fallback.reason)
          : ''
        const recallStatus = llm.status === 'ok'
          ? (llm.reason === 'chronicle_disabled'
              ? '已跳过（纪要表未启用）'
              : (llm.reason === 'template_read_failed' ? '已跳过（模板读取失败）' : '成功'))
          : '失败'
        lines.push(`LLM 召回：${recallStatus}；候选 ${llm.candidateCount ?? 0} 条 / 目录 ${llm.catalogChars ?? 0} 字；耗时 ${llm.elapsedMs ?? 0} ms；选中：${selected}${fallbackReason ? `；回退经典：${fallbackReason}` : ''}`)
      }
      if (entry?.fallback?.reason === 'strategy_read_failed') {
        lines.push('策略回退：读取本局记忆策略失败，已回退经典完整注入。')
      }
      return lines
    }

    function makeDraft(row) {
      return {
        time_span: row.time_span,
        location: row.location,
        summary: row.summary,
        chronicle_text: row.chronicle_text,
      }
    }

    function Panel({ ui, gameId }) {
      const mountedRef = React.useRef(true)
      const receiptsRequestRef = React.useRef(0)
      const settingsRequestRef = React.useRef(0)
      const strategySaveRequestRef = React.useRef(0)
      const settingsMutationRef = React.useRef(0)
      const gameIdRef = React.useRef(gameId)
      gameIdRef.current = gameId
      const callRead = React.useCallback(async (path, args) => {
        for (let attempt = 0; ; attempt += 1) {
          try {
            return await call(ui, path, args)
          } catch (error) {
            if (!isTransientReadError(error) || attempt >= TRANSIENT_READ_RETRY_DELAYS.length) throw error
            await waitForRetry(TRANSIENT_READ_RETRY_DELAYS[attempt])
          }
        }
      }, [ui])
      const [view, setView] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [summarizing, setSummarizing] = React.useState(false)
      const [editing, setEditing] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [globalDraft, setGlobalDraft] = React.useState(null)
      const [protagonistDraft, setProtagonistDraft] = React.useState(null)
      const [optionsDraft, setOptionsDraft] = React.useState(null)
      const [skillsDraft, setSkillsDraft] = React.useState(null)
      const [inventoryDraft, setInventoryDraft] = React.useState(null)
      const [questsDraft, setQuestsDraft] = React.useState(null)
      const [charactersDraft, setCharactersDraft] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [logs, setLogs] = React.useState([])
      const [logsBusy, setLogsBusy] = React.useState(false)
      const [receipts, setReceipts] = React.useState([])
      const [receiptsBusy, setReceiptsBusy] = React.useState(false)
      const [receiptsError, setReceiptsError] = React.useState('')
      const [logQuery, setLogQuery] = React.useState('')
      const [logLevel, setLogLevel] = React.useState('all')
      const [resetting, setResetting] = React.useState(false)
      const [confirmReset, setConfirmReset] = React.useState(false)
      const [deletingCode, setDeletingCode] = React.useState(null)
      const [deleting, setDeleting] = React.useState(false)
      const [autoSummarize, setAutoSummarize] = React.useState(false)
      const [memoryStrategy, setMemoryStrategy] = React.useState('classic')
      const [strategyBusy, setStrategyBusy] = React.useState(false)
      const [strategyLoaded, setStrategyLoaded] = React.useState(false)
      const [autoLoaded, setAutoLoaded] = React.useState(false)
      const [autoBusy, setAutoBusy] = React.useState(false)
      const [timeEditTurn, setTimeEditTurn] = React.useState(null)
      const [timeDraft, setTimeDraft] = React.useState('')
      const [timeSaving, setTimeSaving] = React.useState(false)
      const [calibratingTime, setCalibratingTime] = React.useState(false)
      const [calibrateMode, setCalibrateMode] = React.useState('current')
      const [calibrateDraft, setCalibrateDraft] = React.useState('')
      const [calibrateSaving, setCalibrateSaving] = React.useState(false)
      const [hostGate, setHostGate] = React.useState(null)
      const [compactionSettings, setCompactionSettings] = React.useState(null)
      const [compactionBusy, setCompactionBusy] = React.useState(false)
      const compactionSettingsRequestRef = React.useRef(0)
      const [classicSettings, setClassicSettings] = React.useState(null)
      const [classicDrafts, setClassicDrafts] = React.useState({ recentChronicleRows: '15', historyRounds: '5' })
      const [classicBusy, setClassicBusy] = React.useState(false)
      const [backfillBusy, setBackfillBusy] = React.useState(false)
      const [templatesInfo, setTemplatesInfo] = React.useState(null)
      const [templateForm, setTemplateForm] = React.useState(null)
      const [templateDirty, setTemplateDirty] = React.useState(false)
      const [templateSelected, setTemplateSelected] = React.useState('')
      const [templateNameDraft, setTemplateNameDraft] = React.useState('')
      const [templateBusy, setTemplateBusy] = React.useState(false)
      const [customEditing, setCustomEditing] = React.useState(null)
      const [customDraft, setCustomDraft] = React.useState(null)
      const [lockSheet, setLockSheet] = React.useState('')
      const [lockScope, setLockScope] = React.useState('row')
      const [lockRow, setLockRow] = React.useState('')
      const [lockCol, setLockCol] = React.useState('')
      const [lockBusy, setLockBusy] = React.useState(false)
      const [updateDrafts, setUpdateDrafts] = React.useState({ autoUpdateThreshold: '1', autoUpdateFrequency: '1', updateBatchSize: '2' })
      const [updateBusy, setUpdateBusy] = React.useState(false)
      const [updateEditing, setUpdateEditing] = React.useState(false)
      const [updateAdvancedOpen, setUpdateAdvancedOpen] = React.useState(false)
      const [activeTab, setActiveTab] = React.useState('notes')
      const logsOpen = activeTab === 'logs'

      React.useEffect(() => {
        mountedRef.current = true
        return () => { mountedRef.current = false }
      }, [])

      const loadLogs = React.useCallback(async () => {
        if (!gameId) return
        setLogsBusy(true)
        try {
          const result = await callRead('logs', { gameId, limit: 100 })
          if (mountedRef.current) setLogs(Array.isArray(result?.entries) ? result.entries : [])
        } catch {
          // 日志读取失败不打断面板主流程
        } finally {
          if (mountedRef.current) setLogsBusy(false)
        }
      }, [callRead, gameId])

      const loadReceipts = React.useCallback(async () => {
        const requestId = ++receiptsRequestRef.current
        const requestedGameId = gameId
        if (!requestedGameId) {
          if (mountedRef.current) {
            setReceipts([])
            setReceiptsError('')
            setReceiptsBusy(false)
          }
          return
        }
        setReceiptsBusy(true)
        setReceiptsError('')
        try {
          const result = await callRead('memory-receipts', { gameId: requestedGameId, limit: 50 })
          if (mountedRef.current && receiptsRequestRef.current === requestId) {
            setReceipts(Array.isArray(result?.entries) ? result.entries : [])
          }
        } catch (error) {
          // 账单读取失败不打断面板主流程，但要在账单页签里明确告诉玩家。
          if (mountedRef.current && receiptsRequestRef.current === requestId) setReceiptsError(messageOf(error))
        } finally {
          if (mountedRef.current && receiptsRequestRef.current === requestId) setReceiptsBusy(false)
        }
      }, [callRead, gameId])

      React.useEffect(() => {
        if (activeTab === 'receipts') loadReceipts()
      }, [activeTab, loadReceipts])

      const loadSettings = React.useCallback(async () => {
        const requestId = ++settingsRequestRef.current
        const mutationVersion = settingsMutationRef.current
        const requestedGameId = gameId
        if (!requestedGameId) {
          if (mountedRef.current) {
            setAutoSummarize(false)
            setAutoLoaded(false)
            setMemoryStrategy('classic')
            setStrategyLoaded(false)
          }
          return
        }
        try {
          const result = await callRead('settings', { gameId })
          if (!mountedRef.current || settingsRequestRef.current !== requestId || gameIdRef.current !== requestedGameId || settingsMutationRef.current !== mutationVersion) return
          setAutoSummarize(result?.autoSummarize === true)
          setMemoryStrategy(result?.memoryStrategy === 'llm' ? 'llm' : 'classic')
          setAutoLoaded(true)
          setStrategyLoaded(true)
        } catch {
          if (mountedRef.current && settingsRequestRef.current === requestId && gameIdRef.current === requestedGameId && settingsMutationRef.current === mutationVersion) {
            setAutoLoaded(false)
            setStrategyLoaded(false)
          }
        }
      }, [callRead, gameId])

      const loadClassicSettings = React.useCallback(async () => {
        if (!gameId) {
          if (mountedRef.current) setClassicSettings(null)
          return
        }
        try {
          const result = await callRead('classic-settings', { gameId })
          if (!mountedRef.current) return
          if (result && Number.isSafeInteger(result.recentChronicleRows) && Number.isSafeInteger(result.historyRounds)) {
            setClassicSettings({
              recentChronicleRows: result.recentChronicleRows,
              historyRounds: result.historyRounds,
            })
            setClassicDrafts({
              recentChronicleRows: String(result.recentChronicleRows),
              historyRounds: String(result.historyRounds),
            })
          } else {
            setClassicSettings(null)
          }
        } catch {
          if (mountedRef.current) setClassicSettings(null)
        }
      }, [callRead, gameId])

      const loadCompactionSettings = React.useCallback(async () => {
        const requestId = compactionSettingsRequestRef.current + 1
        compactionSettingsRequestRef.current = requestId
        try {
          const result = await callRead('compaction-settings', gameId ? { gameId } : {})
          if (mountedRef.current && compactionSettingsRequestRef.current === requestId) {
            setCompactionSettings(result && typeof result === 'object' ? result : null)
          }
        } catch {
          if (mountedRef.current && compactionSettingsRequestRef.current === requestId) setCompactionSettings(null)
        }
      }, [callRead, gameId])

      const loadTemplates = React.useCallback(async () => {
        if (!gameId) {
          if (mountedRef.current) setTemplatesInfo(null)
          return
        }
        try {
          const result = await callRead('templates', { gameId })
          if (mountedRef.current) setTemplatesInfo(result || null)
        } catch {
          if (mountedRef.current) setTemplatesInfo(null)
        }
      }, [callRead, gameId])

      const syncHostGate = React.useCallback(async () => {
        const reject = reason => {
          const next = { allowed: false, reason }
          if (mountedRef.current) {
            setHostGate(prev => (prev?.allowed === next.allowed && prev?.reason === next.reason ? prev : next))
          }
          return false
        }
        for (let attempt = 0; ; attempt += 1) {
          const lastAttempt = attempt >= TRANSIENT_READ_RETRY_DELAYS.length
          let status = null
          let failure = null
          try {
            status = await call(ui, 'host-status', gameId ? { gameId } : {})
          } catch (error) {
            failure = error
          }
          if (failure) {
            if (isTransientReadError(failure) && !lastAttempt) {
              await waitForRetry(TRANSIENT_READ_RETRY_DELAYS[attempt])
              continue
            }
            return reject(isTransientReadError(failure)
              ? '暂时无法连接酒馆插件服务，请稍候点击「重新检查」；若持续出现，请重启酒馆。'
              : '无法确认酒馆运行条件，请点击「重新检查」。')
          }
          if (!status || typeof status.allowed !== 'boolean') {
            if (!lastAttempt) {
              await waitForRetry(TRANSIENT_READ_RETRY_DELAYS[attempt])
              continue
            }
            return reject('无法确认酒馆运行条件，请点击「重新检查」。')
          }
          if (status.allowed === false) {
            const reason = typeof status.reason === 'string' && status.reason ? status.reason : '当前不满足运行条件。'
            if (isTransientGateReason(reason) && !lastAttempt) {
              await waitForRetry(TRANSIENT_READ_RETRY_DELAYS[attempt])
              continue
            }
            return reject(reason)
          }
          if (mountedRef.current) {
            setHostGate(prev => (prev?.allowed === true && prev?.reason === '' ? prev : { allowed: true, reason: '' }))
          }
          return true
        }
      }, [ui, gameId])

      const load = React.useCallback(async (options = {}) => {
        const silent = options.silent === true
        if (!gameId) {
          if (mountedRef.current) {
            setView(null)
            setLoading(false)
          }
          return
        }
        if (!silent) setLoading(true)
        try {
          const next = await callRead('read', { gameId })
          if (!mountedRef.current) return
          setView(next)
          setError('')
        } catch (err) {
          const allowed = await syncHostGate()
          if (!allowed) loadCompactionSettings()
          if (mountedRef.current && allowed) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          if (allowed) loadLogs()
        } finally {
          if (mountedRef.current) setLoading(false)
        }
      }, [callRead, gameId, loadCompactionSettings, loadLogs, syncHostGate])

      React.useEffect(() => {
        setEditing(null)
        setDraft(null)
        setGlobalDraft(null)
        setProtagonistDraft(null)
        setOptionsDraft(null)
        setSkillsDraft(null)
        setInventoryDraft(null)
        setQuestsDraft(null)
        setCharactersDraft(null)
        setNotice('')
        setError('')
        setView(null)
        setLogs([])
        setActiveTab('notes')
        setReceipts([])
        setReceiptsBusy(false)
        setReceiptsError('')
        receiptsRequestRef.current += 1
        setLogQuery('')
        setLogLevel('all')
        setConfirmReset(false)
        setDeletingCode(null)
        setDeleting(false)
        setAutoSummarize(false)
        setMemoryStrategy('classic')
        setStrategyBusy(false)
        setStrategyLoaded(false)
        settingsRequestRef.current += 1
        strategySaveRequestRef.current += 1
        setAutoLoaded(false)
        setAutoBusy(false)
        setTimeEditTurn(null)
        setTimeDraft('')
        setTimeSaving(false)
        setCalibratingTime(false)
        setCalibrateMode('current')
        setCalibrateDraft('')
        setCalibrateSaving(false)
        setHostGate(null)
        setCompactionSettings(null)
        setCompactionBusy(false)
        setClassicSettings(null)
        setClassicDrafts({ recentChronicleRows: '15', historyRounds: '5' })
        setClassicBusy(false)
        setBackfillBusy(false)
        setTemplatesInfo(null)
        setTemplateForm(null)
        setTemplateDirty(false)
        setTemplateSelected('')
        setTemplateNameDraft('')
        setTemplateBusy(false)
        setCustomEditing(null)
        setCustomDraft(null)
        setLockSheet('')
        setLockScope('row')
        setLockRow('')
        setLockCol('')
        setLockBusy(false)
        setUpdateDrafts({ autoUpdateThreshold: '1', autoUpdateFrequency: '1', updateBatchSize: '2' })
        setUpdateBusy(false)
        setUpdateEditing(false)
        setUpdateAdvancedOpen(false)
        setActiveTab('notes')
        let cancelled = false
        const init = async () => {
          const allowed = await syncHostGate()
          if (cancelled) return
          loadCompactionSettings()
          if (!allowed) {
            setLoading(false)
            return
          }
          load()
          loadSettings()
          loadClassicSettings()
          loadTemplates()
        }
        void init()
        return () => { cancelled = true }
      }, [gameId, load, loadSettings, loadClassicSettings, loadCompactionSettings, loadTemplates, syncHostGate])

      const rows = Array.isArray(view?.rows) ? view.rows : []
      const hiddenRowIds = Array.isArray(view?.hiddenRowIds) ? view.hiddenRowIds : []
      const hiddenRowSet = new Set(hiddenRowIds)
      const bigSummaries = Array.isArray(view?.bigSummaries) ? view.bigSummaries : []
      const coveredThrough = Number(view?.coveredThrough) || 0
      const currentTurn = Number.isFinite(Number(view?.turn)) ? Number(view.turn) : 0
      const globalState = view?.globalState ?? null
      const protagonist = view?.protagonist ?? null
      const options = view?.options ?? null
      const skills = view?.protagonistSkills ?? null
      const inventory = view?.inventory ?? null
      const quests = view?.quests ?? null
      const characters = view?.importantCharacters ?? null
      const timeHistory = Array.isArray(view?.timeHistory) ? view.timeHistory : []
      const globalManaged = globalState?.time_mode === 'managed'
      const hasProgress = rows.length > 0 || coveredThrough > 0 || bigSummaries.length > 0 || hiddenRowIds.length > 0
      const hasDatabase = hasProgress || Boolean(globalState) || Boolean(protagonist) || Boolean(options)
        || Boolean(skills) || Boolean(inventory) || Boolean(quests) || Boolean(characters) || timeHistory.length > 0
      const floors = view?.floors && typeof view.floors === 'object' && !Array.isArray(view.floors) ? view.floors : {}
      const floorOf = turn => {
        const floor = Number(floors[String(turn)])
        return Number.isSafeInteger(floor) && floor > 0 ? floor : 0
      }
      const currentFloor = Number(view?.currentFloor) || floorOf(currentTurn)
      const coveredFloor = Number(view?.coveredFloor) || (coveredThrough > 0 ? floorOf(coveredThrough) : 0)
      const template = view?.template ?? null
      const templateJson = template ? JSON.stringify(template) : ''
      const templateSheets = Array.isArray(template?.sheets) ? template.sheets : []
      const templateFormSheets = Array.isArray(templateForm?.sheets) ? templateForm.sheets : []
      const templateRemovedBuiltins = (Array.isArray(templateForm?.removedBuiltins) ? templateForm.removedBuiltins : [])
        .filter(key => Boolean(DEFAULT_SHEET_BY_KEY[key]))
      const selectedTemplateSheet = templateFormSheets.find(sheet => sheet.key === templateSelected) || templateFormSheets[0] || null
      const selectedTemplateIndex = selectedTemplateSheet ? templateFormSheets.indexOf(selectedTemplateSheet) : -1
      const customSheets = templateSheets.filter(sheet => sheet && sheet.builtin === false)
      const locks = view?.locks && typeof view.locks === 'object' && !Array.isArray(view.locks) ? view.locks : {}
      const customTables = view?.customTables && typeof view.customTables === 'object' && !Array.isArray(view.customTables) ? view.customTables : {}
      const updateSettings = view?.updateSettings || { autoUpdateThreshold: 1, autoUpdateFrequency: 1, updateBatchSize: 2 }
      const manualSelectedTables = Array.isArray(view?.manualSelectedTables) ? view.manualSelectedTables : []
      const gameTemplateMode = view?.templateInfo?.mode || 'inherit'
      const gameTemplatePreset = view?.templateInfo?.presetName || ''
      const templateGlobalName = templatesInfo?.activePreset || '默认模板'
      const templateCurrentDetail = gameTemplateMode === 'inherit'
        ? `跟随全局（${templateGlobalName}）`
        : (gameTemplateMode === 'preset' ? `指定预设「${gameTemplatePreset}」` : '本局单独覆盖')
      const templateScopeBadge = gameTemplateMode === 'inherit' ? '跟随全局' : (gameTemplateMode === 'preset' ? '指定预设' : '已覆盖')
      const updatePreset = updatePresetOf(updateDrafts)
      const updatePresetId = updatePreset?.id || 'custom'
      const cadenceDisabled = updateBusy || !autoLoaded || !autoSummarize || autoBusy
      const filteredLogs = filterLogEntries(logs, logLevel, logQuery)
      const editingTable = editing === '__global__' || editing === '__protagonist__' || editing === '__options__'
        || editing === '__skills__' || editing === '__inventory__' || editing === '__quests__' || editing === '__characters__'
      const classicDirty = Boolean(classicSettings) && (
        String(classicDrafts.recentChronicleRows ?? '') !== String(classicSettings.recentChronicleRows)
        || String(classicDrafts.historyRounds ?? '') !== String(classicSettings.historyRounds)
      )
      const dirtyTabIds = []
      if (editing && !editingTable && draft) dirtyTabIds.push('notes')
      if (editingTable) dirtyTabIds.push('tables')
      if (customEditing) dirtyTabIds.push('custom')
      if (templateDirty) dirtyTabIds.push('template')
      if (updateEditing) dirtyTabIds.push('update')
      if (classicDirty) dirtyTabIds.push('settings')
      const dirtyTabSet = new Set(dirtyTabIds)
      const dirtyTabLabels = PANEL_TABS.filter(tab => dirtyTabSet.has(tab.id)).map(tab => tab.label)
      const hasUnsavedChanges = dirtyTabIds.length > 0

      React.useEffect(() => {
        if (!hasUnsavedChanges || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined
        const beforeUnload = event => {
          event.preventDefault()
          event.returnValue = ''
        }
        window.addEventListener('beforeunload', beforeUnload)
        return () => { window.removeEventListener('beforeunload', beforeUnload) }
      }, [hasUnsavedChanges])

      React.useEffect(() => {
        if (templateJson && !templateDirty) setTemplateForm(cloneTemplateForm(template))
      }, [templateJson, templateDirty])

      React.useEffect(() => {
        if (updateEditing) return
        setUpdateDrafts({
          autoUpdateThreshold: String(updateSettings.autoUpdateThreshold),
          autoUpdateFrequency: String(updateSettings.autoUpdateFrequency),
          updateBatchSize: String(updateSettings.updateBatchSize),
        })
      }, [updateSettings.autoUpdateThreshold, updateSettings.autoUpdateFrequency, updateSettings.updateBatchSize, updateEditing])

      // 自动整理在后台完成后自动拉取最新纪要、表格与时间记录（编辑或确认期间暂停）。
      React.useEffect(() => {
        if (!gameId || !autoSummarize || !autoLoaded) return undefined
        if (summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing
          || timeEditTurn !== null || timeSaving || calibratingTime || calibrateSaving) return undefined
        let cancelled = false
        let timer = null
        const poll = async () => {
          if (cancelled) return
          timer = null
          await load({ silent: true })
          if (cancelled) return
          timer = setTimeout(poll, 5000)
          if (timer && typeof timer.unref === 'function') timer.unref()
        }
        timer = setTimeout(poll, 5000)
        if (timer && typeof timer.unref === 'function') timer.unref()
        return () => {
          cancelled = true
          if (timer) clearTimeout(timer)
        }
      }, [gameId, autoSummarize, autoLoaded, summarizing, saving, resetting, deleting, confirmReset, deletingCode, editing, timeEditTurn, timeSaving, calibratingTime, calibrateSaving, load])

      const onSummarize = async () => {
        if (!gameId || summarizing || resetting || confirmReset || deleting || deletingCode) return
        setConfirmReset(false)
        setDeletingCode(null)
        setSummarizing(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'summarize', { gameId })
          if (!mountedRef.current) return
          const partialSelection = (view?.manualSelectedTables || []).length > 0
          const reverted = Array.isArray(result?.lockedReverted) ? result.lockedReverted.length : 0
          setNotice(`${result?.added > 0
            ? `已新增 ${result.added} 条纪要。`
            : (result?.message || (partialSelection ? '已更新所选表（未新增纪要）。' : '没有新的剧情需要整理。'))}${reverted > 0 ? `有 ${reverted} 处锁定内容已恢复原值。` : ''}`)
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setSummarizing(false)
        }
      }

      const startEdit = row => {
        if (summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing(row.code_index)
        setDraft(makeDraft(row))
        setError('')
        setNotice('')
      }

      const startGlobalEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__global__')
        setGlobalDraft(globalState
          ? {
              ...globalState,
              current_location: globalState.current_location,
              cur_time: globalState.cur_time,
              prev_scene_time: globalState.prev_scene_time || '',
              elapsed_time: globalState.elapsed_time,
            }
          : { current_location: '', cur_time: '', prev_scene_time: '', elapsed_time: '0分' })
        setError('')
        setNotice('')
      }

      const startProtagonistEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__protagonist__')
        setProtagonistDraft(protagonist
          ? {
              ...protagonist,
              char_name: protagonist.char_name,
              gender_age: protagonist.gender_age,
              appearance: protagonist.appearance,
              occupation: protagonist.occupation,
              past_experience: protagonist.past_experience,
              personality: protagonist.personality,
              ...(protagonist.gender !== undefined ? { gender: protagonist.gender } : {}),
              ...(protagonist.age_anchor !== undefined ? { age_anchor: protagonist.age_anchor } : {}),
            }
          : { char_name: '', gender_age: '', appearance: '', occupation: '', past_experience: '', personality: '' })
        setError('')
        setNotice('')
      }

      const startOptionsEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__options__')
        setOptionsDraft(options
          ? { ...options }
          : { option_1: '', option_2: '', option_3: '', option_4: '' })
        setError('')
        setNotice('')
      }

      const startSkillsEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__skills__')
        setSkillsDraft(skills ? skills.rows.map(row => ({ ...row })) : [])
        setError('')
        setNotice('')
      }

      const startInventoryEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__inventory__')
        setInventoryDraft(inventory ? inventory.rows.map(row => ({ ...row, quantity: String(row.quantity) })) : [])
        setError('')
        setNotice('')
      }

      const startQuestsEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__quests__')
        setQuestsDraft(quests ? quests.rows.map(row => ({ ...row })) : [])
        setError('')
        setNotice('')
      }

      const updateQuestDraft = (index, key, value) => {
        setQuestsDraft(prev => prev.map((item, i) => i === index ? { ...item, [key]: value } : item))
      }

      const startCharactersEdit = () => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing) return
        setConfirmReset(false)
        setDeletingCode(null)
        setEditing('__characters__')
        setCharactersDraft(characters ? characters.rows.map(row => ({ ...row })) : [])
        setError('')
        setNotice('')
      }

      const updateCharacterDraft = (index, key, value) => {
        setCharactersDraft(prev => prev.map((item, i) => {
          if (i !== index) return item
          const next = { ...item, [key]: value }
          if (key === 'gender_age' && item.age_anchor) next.age_anchor = null
          return next
        }))
      }

      const updateProtagonistAnchor = changes => {
        setProtagonistDraft(prev => {
          if (!prev) return prev
          const base = prev.age_anchor && typeof prev.age_anchor === 'object' ? prev.age_anchor : {}
          return { ...prev, age_anchor: { ...base, ...changes } }
        })
      }

      const setProtagonistAnchorKind = kind => {
        setProtagonistDraft(prev => {
          if (!prev) return prev
          if (!kind) return { ...prev, age_anchor: null }
          const old = prev.age_anchor && typeof prev.age_anchor === 'object' ? prev.age_anchor : null
          if (old?.kind === kind) return prev
          if (kind === 'birth') return { ...prev, age_anchor: { kind: 'birth', time: old?.time || globalState?.cur_time || '' } }
          return {
            ...prev,
            age_anchor: {
              kind: 'age',
              time: old?.time || globalState?.cur_time || '',
              value: old?.value ?? 0,
              unit: old?.unit || '岁',
              approximate: old?.approximate !== false,
            },
          }
        })
      }

      const updateCharacterAnchor = (index, changes) => {
        setCharactersDraft(prev => prev.map((item, i) => {
          if (i !== index) return item
          const base = item.age_anchor && typeof item.age_anchor === 'object' ? item.age_anchor : {}
          return { ...item, age_anchor: { ...base, ...changes } }
        }))
      }

      const setCharacterAnchorKind = (index, kind) => {
        setCharactersDraft(prev => prev.map((item, i) => {
          if (i !== index) return item
          if (!kind) return { ...item, age_anchor: null }
          const old = item.age_anchor && typeof item.age_anchor === 'object' ? item.age_anchor : null
          if (old?.kind === kind) return item
          if (kind === 'birth') return { ...item, age_anchor: { kind: 'birth', time: old?.time || globalState?.cur_time || '' } }
          return {
            ...item,
            age_anchor: {
              kind: 'age',
              time: old?.time || globalState?.cur_time || '',
              value: old?.value ?? 0,
              unit: old?.unit || '岁',
              approximate: old?.approximate !== false,
            },
          }
        }))
      }

      const startTimeEdit = entry => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing || timeSaving) return
        setConfirmReset(false)
        setDeletingCode(null)
        setTimeEditTurn(entry.turn)
        setTimeDraft(entry.elapsed_time)
        setError('')
        setNotice('')
      }

      const cancelTimeEdit = () => {
        if (timeSaving) return
        setTimeEditTurn(null)
        setTimeDraft('')
      }

      const saveTimeEdit = async entryTurn => {
        if (!gameId || timeSaving) return
        setTimeSaving(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'update-elapsed', { gameId, entryTurn, elapsed_time: timeDraft })
          if (!mountedRef.current) return
          setTimeEditTurn(null)
          setTimeDraft('')
          const entryFloor = floorOf(entryTurn)
          setNotice(`${entryFloor > 0 ? `已修改第 ${entryFloor} 楼的经过时间` : '已修改经过时间'}，共更新 ${Number(result?.changed) || 0} 条时间记录。`)
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setTimeSaving(false)
        }
      }

      const startCalibrateTime = () => {
        if (!gameId || !globalManaged || summarizing || saving || resetting || deleting || confirmReset || deletingCode || editing || timeEditTurn !== null || timeSaving || calibratingTime || calibrateSaving) return
        setConfirmReset(false)
        setDeletingCode(null)
        setCalibratingTime(true)
        setCalibrateMode('current')
        setCalibrateDraft(globalState?.cur_time || '')
        setError('')
        setNotice('')
      }

      const cancelCalibrateTime = () => {
        if (calibrateSaving) return
        setCalibratingTime(false)
        setCalibrateDraft('')
      }

      const saveCalibrateTime = async () => {
        if (!gameId || calibrateSaving) return
        const time = calibrateDraft.trim()
        const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(calibrateMode === 'baseline'
              ? `将计时基线改为 ${time}，并整体平移当前剧情线的全部代码计时记录，继续吗？`
              : `将当前剧情线的当前时间校准为 ${time}（只改最新记录，不改更早记录），继续吗？`)
          : false
        if (!confirmed) {
          setNotice('已取消校准。')
          return
        }
        setCalibrateSaving(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'calibrate-time', { gameId, mode: calibrateMode, time })
          if (!mountedRef.current) return
          setCalibratingTime(false)
          setCalibrateDraft('')
          const changed = Number(result?.changed) || 0
          setNotice(calibrateMode === 'baseline'
            ? `计时基线已校准为 ${result?.baseline_time ?? time}，共更新 ${changed} 条时间记录。`
            : `当前时间已校准为 ${result?.cur_time ?? time}，共更新 ${changed} 条时间记录。`)
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setCalibrateSaving(false)
        }
      }

      const cancelEdit = () => {
        if (saving) return
        setEditing(null)
        setDraft(null)
        setGlobalDraft(null)
        setProtagonistDraft(null)
        setOptionsDraft(null)
        setSkillsDraft(null)
        setInventoryDraft(null)
        setQuestsDraft(null)
        setCharactersDraft(null)
      }

      const saveEdit = async () => {
        if (!gameId || !editing || saving) return
        const editingGlobal = editing === '__global__'
        const editingProtagonist = editing === '__protagonist__'
        const editingOptions = editing === '__options__'
        const editingSkills = editing === '__skills__'
        const editingInventory = editing === '__inventory__'
        const editingQuests = editing === '__quests__'
        const editingCharacters = editing === '__characters__'
        if (editingGlobal ? !globalDraft : editingProtagonist ? !protagonistDraft : editingOptions ? !optionsDraft : editingSkills ? !Array.isArray(skillsDraft) : editingInventory ? !Array.isArray(inventoryDraft) : editingQuests ? !Array.isArray(questsDraft) : editingCharacters ? !Array.isArray(charactersDraft) : !draft) return
        setSaving(true)
        setError('')
        setNotice('')
        try {
          if (editingGlobal) {
            const patch = {}
            for (const column of templateColumnsFor('globalState')) {
              const key = column.key
              if (globalManaged && ['time_mode', 'baseline_time', 'cur_time', 'prev_scene_time'].includes(key)) continue
              if (['current_location', 'cur_time', 'prev_scene_time', 'elapsed_time'].includes(key) || (!DEFAULT_TEMPLATE_COLUMNS.globalState.some(([known]) => known === key))) {
                patch[key] = globalDraft[key] ?? ''
              }
            }
            await call(ui, 'update-global', { gameId, patch })
          } else if (editingProtagonist) {
            await call(ui, 'update-protagonist', { gameId, patch: { ...protagonistDraft } })
          } else if (editingOptions) {
            await call(ui, 'update-options', { gameId, patch: { ...optionsDraft } })
          } else if (editingSkills) {
            await call(ui, 'update-skills', {
              gameId,
              rows: skillsDraft.map(row => ({ ...row })),
            })
          } else if (editingInventory) {
            await call(ui, 'update-inventory', {
              gameId,
              rows: inventoryDraft.map(row => ({ ...row })),
            })
          } else if (editingQuests) {
            await call(ui, 'update-quests', {
              gameId,
              rows: questsDraft.map(row => ({ ...row })),
            })
          } else if (editingCharacters) {
            await call(ui, 'update-characters', {
              gameId,
              rows: charactersDraft.map(row => ({ ...row })),
            })
          } else {
            await call(ui, 'update', { gameId, codeIndex: editing, patch: makeDraft(draft) })
          }
          if (!mountedRef.current) return
          setEditing(null)
          setDraft(null)
          setGlobalDraft(null)
          setProtagonistDraft(null)
          setOptionsDraft(null)
          setSkillsDraft(null)
          setInventoryDraft(null)
          setQuestsDraft(null)
          setCharactersDraft(null)
          setNotice(editingGlobal ? '全局数据已保存。' : editingProtagonist ? '主角信息已保存。' : editingOptions ? '选项已保存。' : editingSkills ? '主角技能已保存。' : editingInventory ? '背包物品已保存。' : editingQuests ? '任务与事件已保存。' : editingCharacters ? '重要角色已保存。' : '已保存。')
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setSaving(false)
        }
      }

      const requestReset = () => {
        if (!gameId || summarizing || saving || resetting || editing || deleting || deletingCode || confirmReset || !hasProgress || busyAfter) return
        setDeletingCode(null)
        setConfirmReset(true)
        setError('')
        setNotice('')
      }

      const requestResetAll = () => {
        if (!gameId || summarizing || saving || resetting || editing || deleting || deletingCode || confirmReset || !hasDatabase || busyAfter) return
        setDeletingCode(null)
        setConfirmReset('database')
        setError('')
        setNotice('')
      }

      const cancelReset = () => {
        if (resetting) return
        setConfirmReset(false)
      }

      const onReset = async () => {
        if (!gameId || resetting) return
        const resetMode = confirmReset === 'database' ? 'database' : 'chronicle'
        setResetting(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, resetMode === 'database' ? 'reset-database' : 'reset', { gameId })
          if (!mountedRef.current) return
          setConfirmReset(false)
          setEditing(null)
          setDraft(null)
          if (resetMode === 'database') {
            setTimeEditTurn(null)
            setTimeDraft('')
            setCalibratingTime(false)
            setCalibrateDraft('')
            setNotice(result?.cleared > 0
              ? `已完成数据库重置，清空 ${Number(result.cleared) || 0} 条记录${Number(result.clearedRows) > 0 ? `、${Number(result.clearedRows)} 条纪要` : ''}，可重新整理。`
              : '当前对局没有需要重置的数据库数据。')
          } else {
            setNotice(result?.cleared > 0
              ? (Number(result.clearedRows) > 0
                  ? `已完成重置，清空 ${result.clearedRows} 条纪要，可重新整理。`
                  : '已清空本局纪要，可重新整理。')
              : '当前对局没有需要清空的纪要。')
          }
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setResetting(false)
        }
      }

      const requestDelete = row => {
        if (!gameId || summarizing || saving || resetting || deleting || confirmReset || editing || deletingCode) return
        setDeletingCode(row.code_index)
        setError('')
        setNotice('')
      }

      const cancelDelete = () => {
        if (deleting) return
        setDeletingCode(null)
      }

      const onDelete = async codeIndex => {
        if (!gameId || deleting || !codeIndex) return
        setDeleting(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'delete', { gameId, codeIndex })
          if (!mountedRef.current) return
          setDeletingCode(null)
          setNotice(`已删除 ${result?.code_index || codeIndex}。`)
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setDeleting(false)
        }
      }

      const onToggleAuto = async () => {
        if (!gameId || !autoLoaded || autoBusy) return
        const next = !autoSummarize
        setAutoBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'set-auto', { gameId, enabled: next })
          if (!mountedRef.current) return
          const enabled = result?.autoSummarize === true
          setAutoSummarize(enabled)
          setNotice(enabled
            ? '已开启自动整理：每回合结束会自动检查，有表到期时才整理。'
            : '已关闭自动整理。')
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setAutoBusy(false)
        }
      }

      const onChangeMemoryStrategy = async event => {
        if (!gameId || strategyBusy || !strategyLoaded) return
        const requestedGameId = gameId
        const next = event?.target?.value === 'llm' ? 'llm' : 'classic'
        if (next === memoryStrategy) return
        const saveId = ++strategySaveRequestRef.current
        settingsMutationRef.current += 1
        // 保存策略期间到达的旧 settings 读取结果不能再覆盖本次选择。
        settingsRequestRef.current += 1
        setStrategyBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'set-memory-strategy', { gameId: requestedGameId, strategy: next })
          if (!mountedRef.current || gameIdRef.current !== requestedGameId || strategySaveRequestRef.current !== saveId) return
          const actual = result?.memoryStrategy === 'llm' ? 'llm' : 'classic'
          setMemoryStrategy(actual)
          setNotice(actual === 'llm' ? '本局已切换为 LLM 逻辑召回。' : '本局已切换为经典表格记忆。')
          loadLogs()
        } catch (err) {
          if (mountedRef.current && gameIdRef.current === requestedGameId && strategySaveRequestRef.current === saveId) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          if (gameIdRef.current === requestedGameId) await loadLogs()
        } finally {
          // 保存期间新发出的 settings 读取也一并视为旧快照，避免覆盖保存后的策略显示。
          settingsMutationRef.current += 1
          if (mountedRef.current && gameIdRef.current === requestedGameId && strategySaveRequestRef.current === saveId) {
            setStrategyBusy(false)
          }
        }
      }
      const onSaveClassicSettings = async () => {
        if (classicBusy) return
        const recentText = String(classicDrafts.recentChronicleRows ?? '').trim()
        const historyText = String(classicDrafts.historyRounds ?? '').trim()
        if (!/^\d+$/.test(recentText) || Number(recentText) < 1 || Number(recentText) > 200) {
          setError('可见纪要窗口必须是 1–200 的整数。')
          setNotice('')
          return
        }
        if (!/^\d+$/.test(historyText) || Number(historyText) < 0 || Number(historyText) > 100) {
          setError('保留正文轮数必须是 0–100 的整数。')
          setNotice('')
          return
        }
        setClassicBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'set-classic-settings', {
            gameId,
            patch: {
              recentChronicleRows: Number(recentText),
              historyRounds: Number(historyText),
            },
          })
          if (!mountedRef.current) return
          const next = {
            recentChronicleRows: Number.isSafeInteger(result?.recentChronicleRows) ? result.recentChronicleRows : Number(recentText),
            historyRounds: Number.isSafeInteger(result?.historyRounds) ? result.historyRounds : Number(historyText),
          }
          setClassicSettings(next)
          setClassicDrafts({
            recentChronicleRows: String(next.recentChronicleRows),
            historyRounds: String(next.historyRounds),
          })
          setNotice('经典记忆窗口已保存，下一次正文请求按新窗口生效。')
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setClassicBusy(false)
        }
      }

      const onBackfillClassic = async () => {
        const migration = view?.classicMigration
        if (!gameId || backfillBusy || !migration?.needed) return
        const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(`当前有 ${migration.overflowRows} 条较早纪要超出经典窗口，将分 ${migration.batches} 批调用后台模型补全大总结，并隐藏这些已归纳纪要。继续吗？`)
          : false
        if (!confirmed) {
          setNotice('已取消补全大总结。')
          return
        }
        setBackfillBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'classic-backfill', { gameId })
          if (!mountedRef.current) return
          setNotice(result?.generated > 0
            ? `已补全 ${result.generated} 条大总结，隐藏 ${result.hiddenRows ?? 0} 条已归纳纪要。`
            : '当前无需补全大总结。')
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setBackfillBusy(false)
        }
      }

      const runTemplateCall = async (path, args, fallbackConfirm) => {
        try {
          return await call(ui, path, args)
        } catch (err) {
          const message = messageOf(err)
          if (fallbackConfirm && typeof window !== 'undefined' && typeof window.confirm === 'function' && message.includes('确认')) {
            if (!window.confirm(message)) return { cancelled: true }
            return await call(ui, path, { ...args, confirm: true })
          }
          throw err
        }
      }

      const withBusy = async (setter, work) => {
        setter(true)
        setError('')
        setNotice('')
        try {
          await work()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        } finally {
          if (mountedRef.current) setter(false)
        }
      }

      const updateTemplateSheets = updater => {
        setTemplateDirty(true)
        setTemplateForm(prev => {
          if (!prev || !Array.isArray(prev.sheets)) return prev
          const sheets = updater(prev.sheets)
          return sheets === prev.sheets ? prev : { ...prev, sheets }
        })
      }

      const updateTemplateSheet = (index, updater) => updateTemplateSheets(sheets => sheets.map((sheet, i) => (
        i === index ? updater(sheet) : sheet
      )))

      const onTemplateSheetName = (index, name) => updateTemplateSheet(index, sheet => ({ ...sheet, name }))

      const onTemplateSheetUpdate = (index, key, value) => updateTemplateSheet(index, sheet => ({
        ...sheet,
        update: { auto: true, frequency: 1, skipFloors: 0, ...(sheet.update || {}), [key]: value },
      }))

      const onTemplateMoveSheet = (index, delta) => updateTemplateSheets(sheets => {
        const target = index + delta
        if (target < 0 || target >= sheets.length) return sheets
        const next = sheets.slice()
        const [moved] = next.splice(index, 1)
        next.splice(target, 0, moved)
        return next
      })

      const onTemplateAddSheet = () => {
        const sheets = Array.isArray(templateForm?.sheets) ? templateForm.sheets : []
        let keyNo = 1
        while (sheets.some(sheet => sheet.key === `custom_${keyNo}`)) keyNo += 1
        let nameNo = 1
        while (sheets.some(sheet => sheet.name === `自定义表 ${nameNo}`)) nameNo += 1
        const key = `custom_${keyNo}`
        updateTemplateSheets(prev => [...prev, {
          key, builtin: false, name: `自定义表 ${nameNo}`,
          columns: [{ key: 'field_1', name: '新字段' }], initialRows: [],
          update: { auto: true, frequency: 1, skipFloors: 0 },
        }])
        setTemplateSelected(key)
      }

      const onTemplateRemoveSheet = index => {
        const sheet = templateFormSheets[index]
        if (!sheet) return
        setTemplateDirty(true)
        setTemplateForm(prev => {
          if (!prev || !Array.isArray(prev.sheets)) return prev
          const sheets = prev.sheets.filter((_, i) => i !== index)
          if (sheet.builtin !== true) return { ...prev, sheets }
          const removed = Array.isArray(prev.removedBuiltins) ? prev.removedBuiltins : []
          return { ...prev, sheets, removedBuiltins: [...new Set([...removed, sheet.key])] }
        })
        setTemplateSelected('')
      }

      const onTemplateRestoreBuiltin = key => {
        if (!DEFAULT_SHEET_BY_KEY[key]) return
        setTemplateDirty(true)
        setTemplateForm(prev => {
          if (!prev) return prev
          const sheets = Array.isArray(prev.sheets) ? prev.sheets : []
          if (sheets.some(sheet => sheet.key === key)) return prev
          const removed = (Array.isArray(prev.removedBuiltins) ? prev.removedBuiltins : []).filter(item => item !== key)
          const restored = {
            key, builtin: true, name: DEFAULT_SHEET_BY_KEY[key],
            columns: defaultTemplateColumns(key), update: { auto: true, frequency: 1, skipFloors: 0 },
          }
          const next = { ...prev, sheets: [...sheets, restored] }
          if (removed.length) next.removedBuiltins = removed
          else delete next.removedBuiltins
          return next
        })
        setTemplateSelected(key)
      }

      const onTemplateAddColumn = index => updateTemplateSheet(index, sheet => {
        const columns = Array.isArray(sheet.columns) ? sheet.columns.slice() : []
        let colNo = columns.length + 1
        while (columns.some(column => column.key === `field_${colNo}`)) colNo += 1
        columns.push({ key: `field_${colNo}`, name: `新字段 ${colNo}` })
        return { ...sheet, columns }
      })

      const onTemplateColumnName = (sheetIndex, colIndex, name) => updateTemplateSheet(sheetIndex, sheet => ({
        ...sheet,
        columns: (sheet.columns || []).map((column, i) => (i === colIndex ? { ...column, name } : column)),
      }))

      const onTemplateRemoveColumn = (sheetIndex, colIndex) => updateTemplateSheet(sheetIndex, sheet => {
        const columns = Array.isArray(sheet.columns) ? sheet.columns : []
        if (columns.length <= 1) return sheet
        return { ...sheet, columns: columns.filter((_, i) => i !== colIndex) }
      })

      const onRestoreTemplateForm = () => {
        setTemplateDirty(false)
        setTemplateForm(cloneTemplateForm(template))
        setNotice('已还原为当前生效模板。')
      }

      const onSaveTemplateOverride = () => withBusy(setTemplateBusy, async () => {
        if (!templateForm) throw new Error('模板尚未读取完成。')
        const result = await runTemplateCall('set-game-template', { gameId, mode: 'override', template: templateForm }, true)
        if (result?.cancelled) {
          setNotice('已取消保存模板。')
          return
        }
        if (!mountedRef.current) return
        setTemplateDirty(false)
        setNotice(`已把当前模板保存为本局覆盖（${result?.template?.sheets?.length ?? 0} 张表）。`)
        await load({ silent: true })
        await loadTemplates()
        loadLogs()
      })

      const onSaveTemplatePreset = () => withBusy(setTemplateBusy, async () => {
        const name = templateNameDraft.trim()
        if (!name) throw new Error('请先填写模板名称。')
        if (!templateForm) throw new Error('模板尚未读取完成。')
        await call(ui, 'save-template-preset', { gameId, name, template: templateForm, activate: false })
        if (!mountedRef.current) return
        setTemplateNameDraft('')
        setNotice(`已保存模板预设「${name}」。可在预设列表点「本局使用」生效。`)
        await loadTemplates()
        loadLogs()
      })

      const onSwitchGameTemplate = (mode, presetName = '') => withBusy(setTemplateBusy, async () => {
        if (templateDirty && typeof window !== 'undefined' && typeof window.confirm === 'function') {
          if (!window.confirm('当前有未保存的模板修改，切换会放弃这些修改，继续吗？')) {
            setNotice('已取消切换模板。')
            return
          }
        }
        const result = await runTemplateCall('set-game-template', { gameId, mode, presetName }, true)
        if (result?.cancelled) {
          setNotice('已取消切换模板。')
          return
        }
        if (!mountedRef.current) return
        setTemplateDirty(false)
        setTemplateSelected('')
        setCustomEditing(null)
        const modeText = mode === 'inherit' ? '继承全局' : (mode === 'preset' ? `指定预设「${presetName}」` : '本局覆盖')
        setNotice(`已切换模板：${modeText}${result?.dropped?.length ? `；已移除表：${result.dropped.join('、')}` : ''}。`)
        await load({ silent: true })
        await loadTemplates()
        loadLogs()
      })

      const onSetActivePreset = name => withBusy(setTemplateBusy, async () => {
        await call(ui, 'set-active-template', { gameId, name })
        if (!mountedRef.current) return
        setNotice(`全局默认模板已设为「${name}」，继承全局的对局下次读取时使用它。`)
        await load({ silent: true })
        await loadTemplates()
      })

      const onDeleteTemplatePreset = name => withBusy(setTemplateBusy, async () => {
        const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
          ? window.confirm(`删除模板预设「${name}」？使用它的对局会回到继承全局。`)
          : false
        if (!confirmed) {
          setNotice('已取消删除模板预设。')
          return
        }
        await call(ui, 'delete-template-preset', { gameId, name })
        if (!mountedRef.current) return
        setNotice(`已删除模板预设「${name}」。`)
        await load({ silent: true })
        await loadTemplates()
      })

      const startCustomEdit = sheet => {
        if (summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode) return
        const rows = Array.isArray(customTables?.[sheet.key]?.rows) ? customTables[sheet.key].rows : []
        setCustomEditing(sheet.key)
        setCustomDraft(rows.map(row => ({ ...row })))
        setError('')
        setNotice('')
      }

      const updateCustomDraft = (index, key, value) => {
        setCustomDraft(prev => prev.map((row, i) => (i === index ? { ...row, [key]: value } : row)))
      }

      const onSaveCustomTable = () => withBusy(setSaving, async () => {
        if (!customEditing) return
        await call(ui, 'update-custom-table', { gameId, tableKey: customEditing, rows: customDraft || [] })
        if (!mountedRef.current) return
        setNotice('自定义表已保存。')
        setCustomEditing(null)
        setCustomDraft(null)
        await load({ silent: true })
        loadLogs()
      })

      const onSetLock = locked => withBusy(setLockBusy, async () => {
        const sheetKey = lockSheet || templateSheets[0]?.key || ''
        if (!sheetKey) throw new Error('当前模板没有可锁定的表。')
        await call(ui, 'set-lock', { gameId, sheetKey, scope: lockScope, rowId: lockRow.trim(), col: lockCol.trim(), locked })
        if (!mountedRef.current) return
        setNotice(locked ? '已锁定。模型后续整理碰到锁定内容会恢复原值。' : '已解除锁定。')
        if (!locked) {
          setLockRow('')
          setLockCol('')
        }
        await load({ silent: true })
        loadLogs()
      })

      const onUnlock = (sheetKey, scope, rowId, col) => withBusy(setLockBusy, async () => {
        await call(ui, 'set-lock', { gameId, sheetKey, scope, rowId, col, locked: false })
        if (!mountedRef.current) return
        setNotice('已解除锁定。')
        await load({ silent: true })
      })

      const onSetLockFor = (sheet, scope, rowId, col) => withBusy(setLockBusy, async () => {
        await call(ui, 'set-lock', { gameId, sheetKey: sheet, scope, rowId, col, locked: true })
        if (!mountedRef.current) return
        setNotice(`已锁定 ${scope === 'row' ? '该行' : '该内容'}。`)
        await load({ silent: true })
      })

      const onSelectUpdatePreset = preset => {
        if (updateBusy || !preset || !autoLoaded || !autoSummarize || autoBusy) return
        setUpdateEditing(true)
        setUpdateDrafts({
          autoUpdateThreshold: String(preset.values.autoUpdateThreshold),
          autoUpdateFrequency: String(preset.values.autoUpdateFrequency),
          updateBatchSize: String(preset.values.updateBatchSize),
        })
      }

      const onSaveUpdateSettings = () => withBusy(setUpdateBusy, async () => {
        const patch = {
          autoUpdateThreshold: Number(updateDrafts.autoUpdateThreshold),
          autoUpdateFrequency: Number(updateDrafts.autoUpdateFrequency),
          updateBatchSize: Number(updateDrafts.updateBatchSize),
        }
        await call(ui, 'set-update-settings', { gameId, patch })
        if (!mountedRef.current) return
        setUpdateEditing(false)
        setNotice('更新配置已保存。')
        await load({ silent: true })
        loadLogs()
      })

      const onToggleManualTable = key => withBusy(setLockBusy, async () => {
        const selected = manualSelectedTables.includes(key)
          ? manualSelectedTables.filter(item => item !== key)
          : [...manualSelectedTables, key]
        await call(ui, 'set-manual-tables', { gameId, sheetKeys: selected })
        if (!mountedRef.current) return
        setNotice(selected.length ? `手动整理只更新选中的表（${selected.length} 张）；全不选时整理全部表。` : '已改回整理全部表。')
        await load({ silent: true })
      })

      const onRefresh = () => {
        if (!gameId || loading || summarizing || saving || strategyBusy || resetting || deleting || !!editing || confirmReset || !!deletingCode) return
        load({ silent: true })
        loadSettings()
        loadLogs()
        loadClassicSettings()
        loadCompactionSettings()
        loadTemplates()
      }

      const refreshAfterGateChange = async () => {
        const allowed = await syncHostGate()
        if (allowed) {
          setError('')
          load({ silent: true })
          loadSettings()
          loadClassicSettings()
          loadTemplates()
          if (activeTab === 'logs') loadLogs()
        }
        return allowed
      }

      const onToggleCompactionMaster = async () => {
        if (compactionBusy) return
        setCompactionBusy(true)
        try {
          const next = !(compactionSettings?.masterEnabled === true)
          const result = await call(ui, 'set-compaction-master', { enabled: next, ...(gameId ? { gameId } : {}) })
          if (mountedRef.current) {
            setCompactionSettings(result && typeof result === 'object' ? result : null)
            setNotice(next ? '' : '总开关已关闭，插件功能暂停；单局设置已保留。')
          }
          await refreshAfterGateChange()
        } catch (error) {
          if (mountedRef.current) setError(messageOf(error))
        } finally {
          if (mountedRef.current) setCompactionBusy(false)
        }
      }

      const onToggleGameCompaction = async () => {
        if (compactionBusy || !gameId) return
        setCompactionBusy(true)
        try {
          const next = !(compactionSettings?.gameSetting === true)
          const result = await call(ui, 'set-game-compaction', { gameId, enabled: next })
          if (mountedRef.current) {
            setCompactionSettings(result && typeof result === 'object' ? result : null)
            setNotice(next
              ? (result?.masterEnabled === true ? '本局接管已开启。' : '本局接管已设为开启；总开关未开启，仅作预配置。')
              : '本局接管已关闭，本局已有数据保留。')
          }
          await refreshAfterGateChange()
        } catch (error) {
          if (mountedRef.current) setError(messageOf(error))
        } finally {
          if (mountedRef.current) setCompactionBusy(false)
        }
      }

      const retryHostGate = async () => {
        if (loading) return
        setLoading(true)
        const allowed = await syncHostGate()
        loadCompactionSettings()
        if (!allowed) {
          if (mountedRef.current) setLoading(false)
          return
        }
        setError('')
        setNotice('')
        load()
        loadSettings()
        loadClassicSettings()
        loadTemplates()
        if (activeTab === 'logs') loadLogs()
      }

      const copyLogs = async () => {
        if (!filteredLogs.length) return
        const text = filteredLogs.map(formatLogEntry).join('\n')
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            setNotice('调试日志已复制。')
          } else {
            throw new Error('剪贴板不可用')
          }
        } catch {
          setNotice('复制失败，请在日志区域手动选择文本。')
        }
      }

      const buildExportPayload = () => {
        const bigSummaries = Array.isArray(view?.bigSummaries) ? view.bigSummaries : []
        const hiddenRowIds = Array.isArray(view?.hiddenRowIds) ? view.hiddenRowIds : []
        return {
          schema: 'shujuku-data-export',
          version: 2,
          gameId: gameId || null,
          turn: currentTurn,
          textVersion: view.textVersion || '',
          coveredThrough,
          rows: rows.map(row => ({
            code_index: row.code_index,
            time_span: row.time_span,
            location: row.location,
            summary: row.summary,
            chronicle_text: row.chronicle_text,
          })),
          bigSummaries: bigSummaries.map(row => ({ row_id: row.row_id, summary_text: row.summary_text })),
          hiddenRowIds: hiddenRowIds.slice(),
          globalState: globalState ? { ...globalState } : null,
          protagonist: protagonist ? { ...protagonist } : null,
          options: options ? { ...options } : null,
          protagonistSkills: skills ? { ...skills, rows: skills.rows.map(row => ({ ...row })) } : null,
          inventory: inventory ? { ...inventory, rows: inventory.rows.map(row => ({ ...row })) } : null,
          quests: quests ? { ...quests, rows: quests.rows.map(row => ({ ...row })) } : null,
          importantCharacters: characters ? { ...characters, rows: characters.rows.map(row => ({ ...row })) } : null,
        }
      }

      const copyData = async () => {
        if (!view) return
        const payload = buildExportPayload()
        const text = JSON.stringify(payload, null, 2)
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            setNotice('当前数据已复制。')
          } else {
            throw new Error('剪贴板不可用')
          }
        } catch {
          setNotice('复制失败，请在面板中手动选择内容。')
        }
      }

      const downloadData = () => {
        if (!view) return
        try {
          if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
            throw new Error('下载不可用')
          }
          const payload = buildExportPayload()
          const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          const safeGameId = String(payload.gameId || 'game').replace(/[^A-Za-z0-9_-]/g, '_')
          anchor.href = url
          anchor.download = `shujuku-${safeGameId}-t${payload.turn}.json`
          anchor.click()
          setTimeout(() => { try { URL.revokeObjectURL(url) } catch { /* ignore */ } }, 0)
          setNotice('已开始下载当前数据。')
        } catch {
          setNotice('下载失败，请改用复制数据。')
        }
      }

      const copyCharacterIndex = async () => {
        if (!characters || characters.rows.length === 0) return
        const text = characters.rows
          .map(row => `- ${row.name}${row.is_absent === '是' ? '（已离场）' : ''}：${row.brief_intro || '（暂无介绍）'}`)
          .join('\n')
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            setNotice('角色索引已复制。')
          } else {
            throw new Error('剪贴板不可用')
          }
        } catch {
          setNotice('复制失败，请在面板中手动选择内容。')
        }
      }

      const importTables = async () => {
        if (!gameId) return
        setError('')
        setNotice('')
        try {
          if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
            throw new Error('当前环境无法读取剪贴板。')
          }
          let exported
          try {
            exported = JSON.parse(await navigator.clipboard.readText())
          } catch {
            throw new Error('剪贴板内容不是有效的导出数据。')
          }
          if (!exported || exported.schema !== 'shujuku-data-export' || (exported.version !== 1 && exported.version !== 2)) {
            throw new Error('剪贴板内容不是本插件的导出数据。')
          }
          if (exported.gameId && exported.gameId !== gameId) {
            throw new Error('导出数据属于其它对局，不能导入当前对局。')
          }
          const tableKeys = ['globalState', 'protagonist', 'options', 'protagonistSkills', 'inventory', 'quests', 'importantCharacters']
          const isV2 = exported.version === 2
          if (isV2 && (!Array.isArray(exported.bigSummaries) || !Array.isArray(exported.hiddenRowIds))) {
            throw new Error('导出数据缺少大总结或隐藏纪要状态。')
          }
          const hasClassic = isV2 && ((exported.bigSummaries?.length ?? 0) > 0 || (exported.hiddenRowIds?.length ?? 0) > 0)
          if (!tableKeys.some(key => exported[key] != null) && !hasClassic) {
            throw new Error('导出数据中没有可恢复的表格快照。')
          }
          const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
            ? window.confirm(isV2
                ? '将用剪贴板中导出的表格、大总结与隐藏状态覆盖当前对局对应内容（不改纪要），继续吗？'
                : '将用剪贴板中导出的表格快照覆盖当前对局对应表（不改纪要），继续吗？')
            : false
          if (!confirmed) {
            setNotice('已取消导入。')
            return
          }
          const result = await call(ui, 'restore-tables', { gameId, exported })
          if (!mountedRef.current) return
          setNotice(result?.classicRestored
            ? `已恢复 ${result?.restored ?? 0} 张表及大总结与隐藏状态（未改纪要）。`
            : `已恢复 ${result?.restored ?? 0} 张表（未改纪要）。`)
          await load({ silent: true })
          loadLogs()
        } catch (err) {
          if (mountedRef.current) {
            setError(messageOf(err))
            setActiveTab('logs')
          }
          await loadLogs()
        }
      }

      const copyRow = async row => {
        const text = `[${row.code_index}] ${row.time_span}｜${row.location}\n概览：${row.summary}\n正文：${row.chronicle_text}`
        try {
          if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text)
            setNotice(`已复制 ${row.code_index}。`)
          } else {
            throw new Error('剪贴板不可用')
          }
        } catch {
          setNotice('复制失败，请在面板中手动选择内容。')
        }
      }

      const busyAfter = !!(view?.busy)
      const statusText = !gameId
        ? '请先打开一局游戏'
        : currentTurn > 0
          ? `${currentFloor > 0 ? `当前第 ${currentFloor} 楼` : '当前剧情'} · ${coveredThrough > 0 ? (coveredFloor > 0 ? `已整理至第 ${coveredFloor} 楼` : '已整理') : '尚未整理'}${busyAfter ? ' · 对局处理中' : ''}`
          : '暂无剧情'

      const renderField = (key, label, multiline) => h('label', { className: 'sj-field', key },
        h('span', { className: 'sj-label' }, label),
        multiline
          ? h('textarea', {
              className: 'sj-input sj-textarea', value: draft[key], disabled: saving, rows: 6,
              onChange: event => setDraft(prev => ({ ...prev, [key]: event.target.value })),
            })
          : h('input', {
              className: 'sj-input', type: 'text', value: draft[key], disabled: saving,
              onChange: event => setDraft(prev => ({ ...prev, [key]: event.target.value })),
            }))

      const renderGlobalField = (key, label, placeholder, readOnly = false) => h('label', { className: 'sj-field', key, style: { gridColumn: '1 / -1' } },
        h('span', { className: 'sj-label' }, label),
        h('input', {
          className: 'sj-input', type: 'text', value: globalDraft?.[key] ?? '', placeholder: placeholder || '', disabled: saving || readOnly,
          onChange: event => setGlobalDraft(prev => ({ ...prev, [key]: event.target.value })),
        }))

      const renderProtagonistField = (key, label, placeholder) => {
        const anchored = key === 'gender_age' && Boolean(protagonistDraft?.age_anchor)
        return h('label', { className: 'sj-field', key, style: { gridColumn: '1 / -1' } },
          h('span', { className: 'sj-label' }, anchored ? '性别/年龄（由年龄锚点自动计算）' : label),
          h('input', {
            className: 'sj-input', type: 'text', value: protagonistDraft?.[key] ?? '',
            placeholder: anchored ? '由年龄锚点自动计算' : placeholder || '', disabled: saving || anchored,
            onChange: event => setProtagonistDraft(prev => {
              const next = { ...prev, [key]: event.target.value }
              if (key === 'gender_age' && prev.age_anchor) next.age_anchor = null
              return next
            }),
          }))
      }

      const renderAnchorEditor = ({ anchor, gender, onChangeKind, onChangeGender, onChange }) => {
        const kind = anchor?.kind || ''
        return h('div', { className: 'sj-anchor-row' },
          h('select', {
            className: 'sj-input', value: kind, disabled: saving, 'aria-label': '年龄锚点方式',
            onChange: event => onChangeKind(event.target.value),
          },
            h('option', { value: '' }, '手动填写年龄'),
            h('option', { value: 'birth' }, '按出生时刻自动'),
            h('option', { value: 'age' }, '按基线年龄自动')),
          kind
            ? h('input', {
                className: 'sj-input', type: 'text', placeholder: '性别（自动年龄用）', value: gender ?? '', disabled: saving,
                'aria-label': '自动年龄性别', onChange: event => onChangeGender(event.target.value),
              })
            : null,
          kind === 'birth'
            ? h('input', {
                className: 'sj-input', type: 'text', placeholder: '出生时刻 YYYY-MM-DD HH:MM', value: anchor.time ?? '', disabled: saving,
                'aria-label': '出生时刻', onChange: event => onChange({ time: event.target.value }),
              })
            : null,
          kind === 'age'
            ? h(React.Fragment, null,
                h('input', {
                  className: 'sj-input', type: 'text', placeholder: '年龄对应时刻 YYYY-MM-DD HH:MM', value: anchor.time ?? '', disabled: saving,
                  'aria-label': '年龄对应时刻', onChange: event => onChange({ time: event.target.value }),
                }),
                h('input', {
                  className: 'sj-input', type: 'number', min: 0, placeholder: '该时刻年龄', value: anchor.value ?? '', disabled: saving,
                  'aria-label': '该时刻年龄', onChange: event => onChange({ value: event.target.value === '' ? '' : Number(event.target.value) }),
                }),
                h('select', {
                  className: 'sj-input', value: anchor.unit ?? '岁', disabled: saving, 'aria-label': '年龄单位',
                  onChange: event => onChange({ unit: event.target.value }),
                },
                  h('option', { value: '岁' }, '岁'), h('option', { value: '个月' }, '个月'), h('option', { value: '天' }, '天')),
                h('label', { className: 'sj-anchor-approx' },
                  h('input', {
                    type: 'checkbox', checked: anchor.approximate !== false, disabled: saving,
                    onChange: event => onChange({ approximate: event.target.checked }),
                  }),
                  h('span', null, '约数')))
            : null)
      }

      const renderOptionsField = (key, label) => h('label', { className: 'sj-field', key, style: { gridColumn: '1 / -1' } },
        h('span', { className: 'sj-label' }, label),
        h('input', {
          className: 'sj-input', type: 'text', value: optionsDraft?.[key] ?? '', placeholder: '第三人称行动选项，1–120 字', disabled: saving,
          onChange: event => setOptionsDraft(prev => ({ ...prev, [key]: event.target.value })),
        }))

      const tableTitle = (base, snapshot) => {
        if (!snapshot) return base
        const floor = floorOf(snapshot.turn)
        return floor > 0 ? `${base}（第 ${floor} 楼更新）` : base
      }
      const sheetByKey = key => templateSheets.find(sheet => sheet && sheet.key === key)
      const templateColumnsFor = key => {
        const sheet = sheetByKey(key)
        return sheet && Array.isArray(sheet.columns) && sheet.columns.length ? sheet.columns : defaultTemplateColumns(key)
      }
      const displayTitleFor = (key, fallback) => {
        const sheet = sheetByKey(key)
        if (!sheet || !sheet.name || sheet.name === DEFAULT_SHEET_BY_KEY[key]) return fallback
        return sheet.name.endsWith('表') ? sheet.name : `${sheet.name}表`
      }
      const builtinActive = key => {
        const removed = view?.template?.removedBuiltins
        return !(Array.isArray(removed) && removed.includes(key))
      }
      const displayCell = (key, value) => {
        if (key === 'age_anchor') return formatAgeAnchor(value)
        if (key === 'time_mode') return value === 'managed' ? '代码计时' : value
        if (Array.isArray(value)) return value.join('、')
        if (value && typeof value === 'object') return JSON.stringify(value)
        return value
      }

      // 数据表只读视图：逐字段列出中文名，不显示英文标识；空值显示为「—」。
      const fieldView = (label, key, value) => [
        h('span', { className: 'sj-global-label', key: `label-${key}` }, label),
        h('span', { className: 'sj-global-value', key: `value-${key}` }, value === undefined || value === null || value === '' ? '—' : String(value)),
      ]
      const formatAgeAnchor = anchor => {
        if (!anchor || typeof anchor !== 'object') return anchor ?? ''
        if (anchor.kind === 'birth') return `出生时刻 ${anchor.time || '—'}`
        if (anchor.kind === 'age') return `${anchor.value}${anchor.unit || ''}（对应 ${anchor.time || '—'}${anchor.approximate === false ? '' : '，约数'}）`
        return JSON.stringify(anchor)
      }

      const compactionControls = compactionSettings && compactionSettings.hostSupports !== false
        ? h('div', { className: 'sj-inject', 'data-compaction-controls': '1' },
            h('div', { className: 'sj-inject-title' }, '记忆接管'),
            h('div', { className: 'sj-switch-row', key: 'compaction-master' },
              h('div', { className: 'sj-switch-head' },
                h('span', { className: 'sj-switch-label' }, '总开关'),
                h('button', {
                  type: 'button', role: 'switch', 'aria-label': '总开关',
                  'aria-checked': compactionSettings.masterEnabled === true ? 'true' : 'false',
                  className: `sj-switch${compactionSettings.masterEnabled === true ? ' sj-switch-on' : ''}`,
                  'data-compaction-master': '1', disabled: compactionBusy || strategyBusy, onClick: onToggleCompactionMaster,
                }, h('span', { className: 'sj-switch-thumb' }))),
              h('div', { className: 'sj-switch-desc' }, compactionSettings.masterEnabled
                ? '总开关已开启。新创建的对局默认开启本局接管；已有对局沿用各自的本局开关。'
                : '总开关已关闭。本插件所有功能暂停；关闭期间新建的对局默认关闭，单局设置会保留。')),
            h('div', { className: 'sj-switch-row', key: 'compaction-game' },
              h('div', { className: 'sj-switch-head' },
                h('span', { className: 'sj-switch-label' }, '本局由数据库接管'),
                h('button', {
                  type: 'button', role: 'switch', 'aria-label': '本局接管',
                  'aria-checked': compactionSettings.gameSetting === true ? 'true' : 'false',
                  className: `sj-switch${compactionSettings.gameSetting === true ? ' sj-switch-on' : ''}`,
                  'data-compaction-game': '1', disabled: compactionBusy || strategyBusy || !gameId, onClick: onToggleGameCompaction,
                }, h('span', { className: 'sj-switch-thumb' }))),
              h('div', { className: 'sj-switch-desc' }, '控制本局是否由数据库接管。关闭后本局不整理、不注入，已有数据保留。')),
            !gameId ? h('div', { className: 'sj-inject-hint' }, '请先打开一局对局后再设置本局开关。') : null,
            compactionSettings.masterEnabled && compactionSettings.gameSetting === true
              ? null
              : h('div', { className: 'sj-inject-hint' }, compactionSettings.masterEnabled ? '本局接管未开启，插件在本局不运行。' : '总开关未开启，插件全部功能暂停；单局开关仅作预配置。'),
            h('div', { className: 'sj-inject-hint' }, '开启接管的对局请勿使用酒馆自带的压缩上下文入口：误点会生成或更新压缩摘要，与本插件的纪要同时送入模型；对局已有的压缩摘要也无法由本插件排除。'))
        : null

      if (hostGate && hostGate.allowed === false) {
        return h('div', { className: 'sj-panel' },
          h('style', null, CSS),
          h('div', { className: 'sj-title' }, '数据库'),
          h('div', { className: 'sj-box sj-error' }, hostGate.reason || '当前不满足运行条件，本插件不运行。'),
          compactionControls,
          h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: loading,
              onClick: retryHostGate,
            }, loading ? '正在检查…' : '重新检查')))
      }

      return h('div', { className: 'sj-panel' },
        h('style', null, CSS),
        h('div', { className: 'sj-head' },
          h('div', null,
            h('div', { className: 'sj-title' }, '纪要表'),
            h('div', { className: 'sj-meta' }, statusText)),
          h('div', { className: 'sj-head-actions' },
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
              disabled: !gameId || loading || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset,
              onClick: onRefresh,
            }, '刷新'))),
        error ? h('div', { className: 'sj-box sj-error' }, error) : null,
        notice ? h('div', { className: 'sj-box sj-notice' }, notice) : null,
        hasUnsavedChanges
          ? h('div', { className: 'sj-box sj-unsaved', 'data-unsaved-banner': '1', role: 'status' },
              `有未保存的修改：${dirtyTabLabels.join('、')}。切换对局或关闭页面前请先保存。`)
          : null,
        view?.classicMigration?.needed
          ? h('div', { className: 'sj-box sj-confirm' },
              h('div', null, `当前有 ${view.classicMigration.overflowRows} 条较早纪要超出经典窗口 ${view.classicMigration.recentChronicleRows} 条。首次使用固定经典模式需分 ${view.classicMigration.batches} 批调用后台模型补全大总结，并隐藏这些已归纳纪要；最近窗口内的纪要保持可见。`),
              h('div', { className: 'sj-actions', style: { marginTop: '8px' } },
                h('button', {
                  type: 'button', className: 'sj-btn sj-btn-small', disabled: backfillBusy || summarizing || resetting || deleting || saving || busyAfter,
                  onClick: onBackfillClassic,
                }, backfillBusy ? '正在补全…' : `确认补全大总结（${view.classicMigration.batches} 批）`)))
          : null,
        h('div', { className: 'sj-tabs', role: 'tablist', 'aria-label': '数据库页签' },
          PANEL_TABS.map(tab => h('button', {
            key: tab.id, type: 'button', role: 'tab', 'data-tab': tab.id,
            'aria-selected': activeTab === tab.id ? 'true' : 'false',
            className: `sj-tab${activeTab === tab.id ? ' sj-tab-active' : ''}`,
            onClick: () => {
              setActiveTab(tab.id)
              if (tab.id === 'logs') loadLogs()
            },
          }, tab.label, dirtyTabSet.has(tab.id) ? h('span', { className: 'sj-tab-dirty' }, '未保存') : null))),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'settings', role: 'tabpanel', style: { display: activeTab === 'settings' ? 'flex' : 'none' } },
        h('div', { className: 'sj-inject', 'data-settings-actions': 'backup' },
          h('div', { className: 'sj-inject-title' }, '备份与迁移'),
          h('div', { className: 'sj-inject-hint' }, '复制或下载当前数据，或从剪贴板导入表格与经典记忆。'),
          h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start', flexWrap: 'wrap' } },
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
              disabled: !view || loading || !!editing,
              onClick: copyData,
            }, '复制数据'),
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
              disabled: !view || loading || !!editing,
              onClick: downloadData,
            }, '下载数据'),
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
              disabled: !gameId || loading || saving || summarizing || resetting || deleting || !!editing || confirmReset || !!deletingCode,
              onClick: importTables,
            }, '导入表格'))),
        h('div', { className: 'sj-inject sj-danger-zone', 'data-settings-actions': 'maintenance' },
          h('div', { className: 'sj-inject-title' }, '整理与清理'),
          h('div', { className: 'sj-inject-hint' }, '整理新增剧情，或重置当前剧情线的数据；重置后无法恢复。'),
          h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start', flexWrap: 'wrap' } },
            h('button', {
              type: 'button', className: 'sj-btn',
              disabled: !gameId || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset || busyAfter,
              onClick: onSummarize,
            }, summarizing ? '正在整理…' : '整理数据'),
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
              disabled: !gameId || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset || !hasProgress || busyAfter,
              onClick: requestReset,
            }, resetting && confirmReset !== 'database' ? '正在重置…' : '重置本局纪要'),
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small sj-btn-danger',
              disabled: !gameId || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset || !hasDatabase || busyAfter,
              onClick: requestResetAll,
            }, resetting && confirmReset === 'database' ? '正在重置…' : '重置数据库')),
          confirmReset
            ? h('div', { className: 'sj-box sj-confirm' },
                h('div', null, confirmReset === 'database'
                  ? '将清空本局当前剧情线的全部表格、大总结、隐藏状态与时间记录（包括代码计时基线、时间记录和年龄锚点），之后可重新整理全部可见剧情。聊天正文、其它对局、其它分支、自动整理设置与经典窗口设置不受影响；清空后旧数据不可恢复。'
                  : '将清空本局当前剧情线的全部纪要、大总结、隐藏状态和整理进度，之后可重新整理生成。聊天正文、其它对局、其它分支与窗口设置不受影响；清空后旧纪要不可恢复。'),
                h('div', { className: 'sj-actions', style: { marginTop: '8px' } },
                  h('button', {
                    type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: resetting, onClick: cancelReset,
                  }, '取消'),
                    h('button', {
                      type: 'button', className: 'sj-btn sj-btn-small sj-btn-danger', disabled: resetting, onClick: onReset,
                    }, resetting ? '正在重置…' : (confirmReset === 'database' ? '确认重置数据库' : '确认重置'))))
            : null),
        compactionControls,
        h('div', { className: 'sj-inject' },
          h('div', { className: 'sj-inject-title' }, '记忆策略'),
          h('div', { className: 'sj-inject-hint' }, '按当前对局保存，新对局默认经典表格记忆。切换策略不会修改纪要与大总结数据，可随时切回。'),
          h('label', { className: 'sj-field' },
            h('span', { className: 'sj-label' }, '当前对局策略'),
            h('select', {
              className: 'sj-input', 'aria-label': '记忆策略', 'data-memory-strategy': 'select',
              disabled: !gameId || !strategyLoaded || strategyBusy || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset || busyAfter,
              value: memoryStrategy,
              onChange: onChangeMemoryStrategy,
            },
              h('option', { value: 'classic' }, '经典表格记忆'),
              h('option', { value: 'llm' }, 'LLM 逻辑召回'))),
          h('div', { className: 'sj-inject-hint' }, strategyBusy
            ? '正在保存策略…'
            : !strategyLoaded
              ? '尚未读取到当前策略，请刷新重试。'
              : memoryStrategy === 'llm'
                ? '当前：LLM 逻辑召回。每轮正文前调用一次 DSH 酒馆默认模型，从全部纪要中选取相关条目；不注入大总结，失败时回退经典完整注入。'
                : '当前：经典表格记忆。按现有规则注入未归纳纪要、大总结与其它数据。')),
        h('div', { className: 'sj-inject' },
          h('div', { className: 'sj-inject-title' }, '经典记忆窗口'),
          h('div', { className: 'sj-inject-hint' }, '全局设置，所有对局共用。开启总开关与本局接管后本插件才运行；正文只附带最近设定轮数的原文，纪要按窗口生成大总结。'),
          h('div', { className: 'sj-inject-grid' },
            h('label', { className: 'sj-field', key: 'recentChronicleRows' },
              h('span', { className: 'sj-label' }, '可见纪要窗口（条，1–200）'),
              h('input', {
                className: 'sj-input', type: 'number', min: 1, max: 200, step: 1,
                value: classicDrafts.recentChronicleRows, disabled: classicBusy,
                'data-classic-setting': 'recentChronicleRows', 'aria-label': '可见纪要窗口',
                onChange: event => setClassicDrafts(prev => ({ ...prev, recentChronicleRows: event.target.value })),
              })),
            h('label', { className: 'sj-field', key: 'historyRounds' },
              h('span', { className: 'sj-label' }, '保留最近正文（轮，0–100）'),
              h('input', {
                className: 'sj-input', type: 'number', min: 0, max: 100, step: 1,
                value: classicDrafts.historyRounds, disabled: classicBusy,
                'data-classic-setting': 'historyRounds', 'aria-label': '保留最近正文轮数',
                onChange: event => setClassicDrafts(prev => ({ ...prev, historyRounds: event.target.value })),
              }))),
          h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
            h('button', {
              type: 'button', className: 'sj-btn sj-btn-small', disabled: classicBusy,
              onClick: onSaveClassicSettings,
            }, classicBusy ? '保存中…' : '保存经典设置')),
          h('div', { className: 'sj-inject-hint' }, classicSettings
            ? `当前生效：可见纪要窗口 ${classicSettings.recentChronicleRows} 条，保留最近正文 ${classicSettings.historyRounds} 轮。`
            : '尚未读取到当前经典设置；可点「刷新」重试。')),
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'template', role: 'tabpanel', style: { display: activeTab === 'template' ? 'flex' : 'none' } },
        view
          ? h('div', { className: 'sj-inject' },
              h('div', { className: 'sj-inject-title' }, '模板'),
              h('div', { className: 'sj-scope-status', 'data-template-scope': gameTemplateMode },
                h('div', { className: 'sj-scope-head' },
                  h('span', { className: 'sj-scope-current' }, `当前对局：${templateCurrentDetail}`),
                  h('span', { className: `sj-badge${gameTemplateMode === 'inherit' ? '' : ' sj-badge-accent'}` }, templateScopeBadge)),
                h('div', { className: 'sj-scope-meta' }, `全局默认：${templateGlobalName}${templateDirty ? ' · 有未保存的修改' : ''}`)),
              gameTemplateMode !== 'inherit'
                ? h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
                    h('button', {
                      type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy,
                      onClick: () => onSwitchGameTemplate('inherit'),
                    }, '改回跟随全局'))
                : null,
              h('div', { className: 'sj-template-pickers' },
                h('label', { className: 'sj-field' },
                  h('span', { className: 'sj-label' }, '本局使用的预设'),
                  h('select', {
                    className: 'sj-input', disabled: templateBusy || !view,
                    value: gameTemplateMode === 'preset' ? (gameTemplatePreset || '__inherit__') : (gameTemplateMode === 'inherit' ? '__inherit__' : '__override__'),
                    'aria-label': '本局使用的预设',
                    onChange: event => {
                      const value = event.target.value
                      if (value === '__override__') return
                      if (value === '__inherit__') onSwitchGameTemplate('inherit')
                      else onSwitchGameTemplate('preset', value)
                    },
                  },
                    gameTemplateMode === 'override' ? h('option', { value: '__override__' }, '本局单独覆盖') : null,
                    h('option', { value: '__inherit__' }, `跟随全局（${templatesInfo?.activePreset || '默认模板'}）`),
                    (templatesInfo?.presets || []).filter(item => item.name !== '默认模板').map(item => h('option', { key: item.name, value: item.name }, item.name)))),
                h('label', { className: 'sj-field' },
                  h('span', { className: 'sj-label' }, '全局默认预设'),
                  h('select', {
                    className: 'sj-input', disabled: templateBusy,
                    value: templatesInfo?.activePreset || '默认模板',
                    'aria-label': '全局默认预设',
                    onChange: event => onSetActivePreset(event.target.value),
                  },
                    h('option', { value: '默认模板' }, '默认模板'),
                    (templatesInfo?.presets || []).filter(item => item.name !== '默认模板').map(item => h('option', { key: item.name, value: item.name }, item.name))))),
              (templatesInfo?.presets || []).some(item => item.name !== '默认模板')
                ? h('div', { className: 'sj-template-presets' },
                    (templatesInfo.presets || []).filter(item => item.name !== '默认模板').map(item => h('div', { className: 'sj-row', key: item.name },
                      h('span', { style: { flex: '1 1 auto' } }, item.name),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy, onClick: () => onDeleteTemplatePreset(item.name) }, '删除'))))
                : null,
              templateForm
                ? h('div', { className: 'sj-viz' },
                    h('div', { className: 'sj-viz-brand' },
                      h('span', null, '数据库编辑'),
                      h('span', { className: 'sj-viz-tag' }, `${templateFormSheets.length} 张表 · ${templateDirty ? '未保存' : '已同步'}`)),
                    h('div', { className: 'sj-viz-nav', role: 'listbox', 'aria-label': '模板中的表' },
                      templateFormSheets.map((sheet, index) => h('button', {
                        key: sheet.key || `sheet-${index}`, type: 'button',
                        'data-template-sheet': sheet.key,
                        className: `sj-viz-navitem${selectedTemplateSheet && selectedTemplateSheet.key === sheet.key ? ' sj-viz-navitem-active' : ''}`,
                        'aria-selected': selectedTemplateSheet && selectedTemplateSheet.key === sheet.key ? 'true' : 'false',
                        onClick: () => setTemplateSelected(sheet.key),
                      },
                        h('span', null, sheet.name || '未命名表'),
                        h('small', null, sheet.builtin === false ? `自定义表 · ${(sheet.columns || []).length} 列` : '系统表')))),
                    h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: templateBusy || templateFormSheets.length >= 24, onClick: onTemplateAddSheet,
                      }, '新增表格')),
                    templateRemovedBuiltins.length
                      ? h('div', { className: 'sj-template-presets' },
                          h('span', { className: 'sj-label' }, '已删除的系统表'),
                          templateRemovedBuiltins.map(key => h('button', {
                            key, type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy,
                            'aria-label': `恢复系统表 ${DEFAULT_SHEET_BY_KEY[key]}`,
                            onClick: () => onTemplateRestoreBuiltin(key),
                          }, `恢复${DEFAULT_SHEET_BY_KEY[key]}`)))
                      : null,
                    selectedTemplateSheet
                      ? h('div', { className: 'sj-viz-panel', 'data-template-editor': selectedTemplateSheet.key },
                          h('div', { className: 'sj-viz-panel-title' }, '基本信息与列定义'),
                          h('label', { className: 'sj-field' },
                            h('span', { className: 'sj-label' }, '表格名称'),
                            h('input', {
                              className: 'sj-input', value: selectedTemplateSheet.name ?? '', disabled: templateBusy,
                              placeholder: '表名', 'aria-label': `${selectedTemplateSheet.name || '表'} 表名`,
                              onChange: event => onTemplateSheetName(selectedTemplateIndex, event.target.value),
                            })),
                          h('div', { className: 'sj-viz-columns' },
                            (Array.isArray(selectedTemplateSheet.columns) ? selectedTemplateSheet.columns : []).map((column, colIndex, cols) => h('div', { className: 'sj-viz-column', key: column.key },
                              h('span', { className: 'sj-viz-column-no' }, `#${colIndex + 1}`),
                              h('input', {
                                className: 'sj-input', value: column.name ?? '', placeholder: '字段名', disabled: templateBusy,
                                'aria-label': `字段 ${colIndex + 1} 名称`,
                                onChange: event => onTemplateColumnName(selectedTemplateIndex, colIndex, event.target.value),
                              }),
                              h('button', {
                                type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy || cols.length <= 1,
                                'aria-label': `删除字段 ${column.name || colIndex + 1}`,
                                onClick: () => onTemplateRemoveColumn(selectedTemplateIndex, colIndex),
                              }, '删除'))),
                            h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
                              h('button', {
                                type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy,
                                onClick: () => onTemplateAddColumn(selectedTemplateIndex),
                              }, '新增列'))),
                          h('div', { className: 'sj-viz-panel-title' }, '自动化更新参数'),
                          h('div', { className: 'sj-tpl-update' },
                            h('label', { className: 'sj-check' },
                              h('input', {
                                type: 'checkbox', checked: selectedTemplateSheet.update?.auto !== false, disabled: templateBusy,
                                'aria-label': `${selectedTemplateSheet.name || '表'} 自动更新`,
                                onChange: event => onTemplateSheetUpdate(selectedTemplateIndex, 'auto', event.target.checked),
                              }),
                              h('span', null, '参与自动更新')),
                            h('label', { className: 'sj-tpl-num' }, '更新频率（每',
                              h('input', {
                                className: 'sj-input', type: 'number', min: 1, max: 1000, value: selectedTemplateSheet.update?.frequency ?? 1, disabled: templateBusy,
                                'aria-label': `${selectedTemplateSheet.name || '表'} 更新频率`,
                                onChange: event => onTemplateSheetUpdate(selectedTemplateIndex, 'frequency', event.target.value === '' ? '' : Number(event.target.value)),
                              }), '楼）'),
                            h('label', { className: 'sj-tpl-num' }, '跳过最近',
                              h('input', {
                                className: 'sj-input', type: 'number', min: 0, max: 1000, value: selectedTemplateSheet.update?.skipFloors ?? 0, disabled: templateBusy,
                                'aria-label': `${selectedTemplateSheet.name || '表'} 跳过楼层`,
                                onChange: event => onTemplateSheetUpdate(selectedTemplateIndex, 'skipFloors', event.target.value === '' ? '' : Number(event.target.value)),
                              }), '楼')),
                          h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
                            h('button', {
                              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy || selectedTemplateIndex <= 0,
                              'aria-label': `${selectedTemplateSheet.name || '表'} 上移`, onClick: () => onTemplateMoveSheet(selectedTemplateIndex, -1),
                            }, '上移'),
                            h('button', {
                              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy || selectedTemplateIndex >= templateFormSheets.length - 1,
                              'aria-label': `${selectedTemplateSheet.name || '表'} 下移`, onClick: () => onTemplateMoveSheet(selectedTemplateIndex, 1),
                            }, '下移'),
                            h('button', {
                              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy,
                              onClick: () => onTemplateRemoveSheet(selectedTemplateIndex),
                            }, '删除此表')))
                      : h('div', { className: 'sj-inject-hint' }, '还没有表格，点「新增表格」开始。'))
                : h('div', { className: 'sj-inject-hint' }, template ? '正在准备模板编辑…' : '尚未读取到当前模板，可点「刷新」重试。'),
              h('div', { className: 'sj-template-save' },
                h('label', { className: 'sj-field' },
                  h('span', { className: 'sj-label' }, '另存为新的全局预设（名称）'),
                  h('input', { className: 'sj-input', value: templateNameDraft, disabled: templateBusy, placeholder: '例如：带人物志模板', onChange: event => setTemplateNameDraft(event.target.value) })),
                h('div', { className: 'sj-actions' },
                  h('button', {
                    type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy || !templateForm,
                    onClick: onRestoreTemplateForm,
                  }, '还原'),
                  h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: templateBusy || !templateForm, onClick: onSaveTemplatePreset }, templateBusy ? '处理中…' : '另存为全局预设'),
                  h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: templateBusy || !templateForm, onClick: onSaveTemplateOverride }, '保存为本局覆盖'))))
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'update', role: 'tabpanel', style: { display: activeTab === 'update' ? 'flex' : 'none' } },
        view
          ? h('div', { className: 'sj-inject' },
              h('div', { className: 'sj-inject-title' }, '更新配置'),
              h('label', { className: 'sj-auto', 'data-auto-summarize': '1' },
                h('input', {
                  type: 'checkbox', checked: autoSummarize,
                  'data-auto-summarize-toggle': '1',
                  disabled: !gameId || !autoLoaded || autoBusy || summarizing || saving || resetting || deleting || !!deletingCode || !!editing || confirmReset || busyAfter,
                  onChange: onToggleAuto,
                }),
                h('span', { className: 'sj-auto-text' },
                  h('span', null, autoSummarize ? '自动整理：已开启' : '自动整理：已关闭'),
                  h('span', { className: 'sj-auto-hint' }, autoBusy
                    ? '正在保存设置…'
                    : autoLoaded
                      ? (autoSummarize
                          ? '每回合结束自动检查一次，有表到期时才整理。'
                          : '不会自动整理，只能手动整理；默认关闭。')
                      : '尚未读取到设置，可点「刷新」重试。'))),
              h('div', { className: `sj-cadence${cadenceDisabled ? ' sj-cadence-off' : ''}`, 'data-cadence': '1' },
              h('div', { className: 'sj-inject-hint' }, '自动整理节奏决定多久真正整理一次、每次带多少楼；各表自己的频率与跳过楼层见模板。'),
              h('div', { className: 'sj-field' },
                h('span', { className: 'sj-label' }, '自动整理节奏'),
                h('div', { className: 'sj-segmented', role: 'group', 'aria-label': '自动整理节奏' },
                  UPDATE_PRESETS.map(preset => h('button', {
                    key: preset.id, type: 'button',
                    className: `sj-segment${updatePresetId === preset.id ? ' sj-segment-active' : ''}`,
                    'aria-pressed': updatePresetId === preset.id ? 'true' : 'false',
                    'data-update-preset': preset.id, disabled: cadenceDisabled,
                    onClick: () => onSelectUpdatePreset(preset),
                  }, preset.label))),
                h('div', { className: 'sj-inject-hint' }, !autoLoaded
                  ? '正在读取自动整理设置…'
                  : !autoSummarize
                    ? '当前对局的自动整理已关闭，节奏暂不生效；开启后才按这里的设置检查。'
                    : (updatePreset ? updatePreset.description : '当前为自定义参数，可在下方高级参数中调整。'))),
              h('div', { className: 'sj-disclosure' },
                h('button', {
                  type: 'button', className: 'sj-disclosure-head', 'aria-expanded': updateAdvancedOpen ? 'true' : 'false',
                  'data-update-advanced-toggle': '1', disabled: cadenceDisabled, onClick: () => setUpdateAdvancedOpen(open => !open),
                },
                  h('span', null, '高级参数'),
                  h('span', { className: 'sj-disclosure-meta' }, `${updatePreset ? updatePreset.label : '自定义'} · ${updateAdvancedOpen ? '收起' : '展开'}`)),
                updateAdvancedOpen
                  ? h('div', { className: 'sj-inject-grid', 'data-update-advanced': '1' },
                      h('label', { className: 'sj-field' },
                        h('span', { className: 'sj-label' }, '自动更新阈值（楼）'),
                        h('input', { className: 'sj-input', type: 'number', min: 1, max: 1000, step: 1, value: updateDrafts.autoUpdateThreshold, disabled: cadenceDisabled, onChange: event => { setUpdateEditing(true); setUpdateDrafts(prev => ({ ...prev, autoUpdateThreshold: event.target.value })) } })),
                      h('label', { className: 'sj-field' },
                        h('span', { className: 'sj-label' }, '更新频率（楼）'),
                        h('input', { className: 'sj-input', type: 'number', min: 1, max: 1000, step: 1, value: updateDrafts.autoUpdateFrequency, disabled: cadenceDisabled, onChange: event => { setUpdateEditing(true); setUpdateDrafts(prev => ({ ...prev, autoUpdateFrequency: event.target.value })) } })),
                      h('label', { className: 'sj-field' },
                        h('span', { className: 'sj-label' }, '批大小（楼）'),
                        h('input', { className: 'sj-input', type: 'number', min: 1, max: 50, step: 1, value: updateDrafts.updateBatchSize, disabled: cadenceDisabled || manualSelectedTables.length > 0, onChange: event => { setUpdateEditing(true); setUpdateDrafts(prev => ({ ...prev, updateBatchSize: event.target.value })) } })))
                  : null)),
              h('div', { className: 'sj-actions', style: { justifyContent: 'flex-start' } },
                h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: updateBusy, onClick: onSaveUpdateSettings }, updateBusy ? '保存中…' : '保存更新配置')),
              h('div', { className: 'sj-inject-hint' }, '手动整理只更新勾选的表（不勾任何表时整理全部表）：'),
              h('div', { className: 'sj-check-row' },
                templateSheets.map(sheet => h('label', { key: sheet.key },
                  h('input', {
                    type: 'checkbox', checked: manualSelectedTables.includes(sheet.key), disabled: lockBusy || summarizing || saving,
                    'data-manual-sheet': sheet.key, onChange: () => onToggleManualTable(sheet.key),
                  }),
                  h('span', null, sheet.name)))),
              h('div', { className: 'sj-inject-hint' },
                `每表节奏：${templateSheets.map(sheet => `${sheet.name}（${sheet.update?.auto === false ? '不自动' : '自动'}，每 ${sheet.update?.frequency ?? 1} 楼，跳 ${sheet.update?.skipFloors ?? 0} 楼）`).join('；') || '无'}`))
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'locks', role: 'tabpanel', style: { display: activeTab === 'locks' ? 'flex' : 'none' } },
        view
          ? h('div', { className: 'sj-inject' },
              h('div', { className: 'sj-inject-title' }, '表格锁定'),
              h('div', { className: 'sj-inject-hint' }, '锁住的行、列、单元格不会被模型整理改写：碰到锁的内容会恢复为原值，其余照常保存并在日志注明。手工编辑锁定内容需先解锁。锁按对局保存，不随回退、分叉变化。对象型表（全局数据、主角、选项）行标识填 *；多行表填业务名称或行标识；自定义表填行的 __rowId 或直接用它下方「锁定此行」。'),
              h('div', { className: 'sj-row' },
                h('select', { className: 'sj-input', style: { width: 'auto' }, value: lockSheet || templateSheets[0]?.key || '', disabled: lockBusy, onChange: event => setLockSheet(event.target.value) },
                  templateSheets.map(sheet => h('option', { key: sheet.key, value: sheet.key }, sheet.name))),
                h('select', { className: 'sj-input', style: { width: 'auto' }, value: lockScope, disabled: lockBusy, onChange: event => setLockScope(event.target.value) },
                  h('option', { value: 'row' }, '行'), h('option', { value: 'col' }, '列'), h('option', { value: 'cell' }, '单元格')),
                h('input', { className: 'sj-input', style: { width: '110px' }, placeholder: '行标识（对象表填 *）', value: lockRow, disabled: lockBusy || lockScope === 'col', onChange: event => setLockRow(event.target.value) }),
                h('input', { className: 'sj-input', style: { width: '110px' }, placeholder: '列标识（列/单元格）', value: lockCol, disabled: lockBusy || lockScope === 'row', onChange: event => setLockCol(event.target.value) }),
                h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: lockBusy || summarizing || saving, onClick: () => onSetLock(true) }, lockBusy ? '请稍候…' : '锁定')),
              Object.entries(locks).length === 0
                ? h('div', { className: 'sj-inject-hint' }, '当前对局没有锁定项。')
                : h('div', { className: 'sj-list' },
                    Object.entries(locks).flatMap(([sheetKey, bucket]) => {
                      const sheetName = templateSheets.find(sheet => sheet.key === sheetKey)?.name || sheetKey
                      const items = []
                      for (const rowId of bucket.rows || []) items.push({ scope: 'row', rowId, col: '', label: `行 ${rowId}` })
                      for (const col of bucket.cols || []) items.push({ scope: 'col', rowId: '', col, label: `列 ${col}` })
                      for (const pair of bucket.cells || []) items.push({ scope: 'cell', rowId: pair[0], col: pair[1], label: `单元格 ${pair[0]}／${pair[1]}` })
                      return items.map(item => h('div', { className: 'sj-row', key: `${sheetKey}-${item.scope}-${item.rowId}-${item.col}` },
                        h('span', { className: 'sj-label' }, sheetName),
                        h('span', { style: { flex: '1 1 auto' } }, item.label),
                        h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: lockBusy || summarizing || saving, onClick: () => onUnlock(sheetKey, item.scope, item.rowId, item.col) }, '解锁')))
                    })))
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'custom', role: 'tabpanel', style: { display: activeTab === 'custom' ? 'flex' : 'none' } },
        view && customSheets.length > 0
          ? h('div', { className: 'sj-list' },
              customSheets.map(sheet => {
                const rows = Array.isArray(customTables?.[sheet.key]?.rows) ? customTables[sheet.key].rows : []
                const isEditing = customEditing === sheet.key
                return h('div', { className: 'sj-card', key: sheet.key },
                  h('div', { className: 'sj-rowhead' },
                    h('span', { className: 'sj-code' }, sheet.name),
                    h('span', { className: 'sj-time' }, `自定义表 · ${(sheet.columns || []).length} 列 · ${rows.length} 行`),
                    h('span', { style: { flex: '1 1 auto' } }),
                    h('button', {
                      type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                      disabled: isEditing || summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                      onClick: () => startCustomEdit(sheet),
                    }, isEditing ? '编辑中…' : (rows.length ? '编辑' : '新建'))),
                  isEditing
                    ? h(React.Fragment, null,
                        rows.length === 0 ? h('div', { className: 'sj-global-empty' }, '暂无数据行，点「添加一行」新增。') : null,
                        (customDraft || []).map((row, index) => h('div', { className: 'sj-row', key: row.__rowId || `new-${index}` },
                          (sheet.columns || []).map(column => h('input', {
                            key: column.key, className: 'sj-input', style: { flex: '1 1 110px', minWidth: '0' },
                            placeholder: column.name, value: row[column.key] ?? '', disabled: saving,
                            onChange: event => updateCustomDraft(index, column.key, event.target.value),
                          })),
                          h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: () => setCustomDraft(prev => (prev || []).filter((_, i) => i !== index)) }, '移除'))),
                        h('div', { className: 'sj-actions' },
                          h('button', {
                            type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                            onClick: () => setCustomDraft(prev => [...(prev || []), Object.fromEntries((sheet.columns || []).map(column => [column.key, '']))]),
                          }, '添加一行'),
                          h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: () => { setCustomEditing(null); setCustomDraft(null) } }, '取消'),
                          h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: onSaveCustomTable }, saving ? '保存中…' : '保存')))
                    : (rows.length === 0
                        ? h('div', { className: 'sj-global-empty' }, '暂无数据行。')
                        : h('div', null, rows.map((row, index) => h('div', { className: 'sj-row', key: row.__rowId || index },
                            (sheet.columns || []).map(column => h('span', { key: column.key, style: { marginRight: '10px' } },
                              h('span', { className: 'sj-label' }, column.name), row[column.key] ?? ''),
                            ),
                            h('span', { style: { flex: '1 1 auto' } }),
                            sheet.builtin === false && row.__rowId
                              ? h('button', {
                                  type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: lockBusy || summarizing || saving,
                                  onClick: () => onSetLockFor(sheet.key, 'row', row.__rowId, ''),
                                }, '锁定此行')
                              : null)))))
              }))
          : null,
        template && customSheets.length === 0
          ? h('div', { className: 'sj-box' }, '当前模板没有自定义表。可在「模板」页签点「新增表格」并保存。')
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'notes', role: 'tabpanel', style: { display: activeTab === 'notes' ? 'flex' : 'none' } },
        view
          ? h('div', { className: 'sj-global' },
              h('div', { className: 'sj-global-title' }, `大总结（只读，${bigSummaries.length} 条）`),
              bigSummaries.length > 0
                ? bigSummaries.map(row => h(React.Fragment, { key: row.row_id },
                    h('span', { className: 'sj-global-label' }, `总结 ${row.row_id}`),
                    h('div', { className: 'sj-global-value', style: { whiteSpace: 'pre-wrap' } }, row.summary_text)))
                : h('div', { className: 'sj-global-empty' }, '尚无大总结。'))
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'receipts', role: 'tabpanel', style: { display: activeTab === 'receipts' ? 'flex' : 'none' } },
          h('div', { className: 'sj-global' },
            h('div', { className: 'sj-global-title' }, '记忆账单（仅本次运行保留）'),
            h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
              h('button', {
                type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: receiptsBusy,
                onClick: loadReceipts,
              }, receiptsBusy ? '刷新中…' : '刷新')),
            receiptsError
              ? h('div', { className: 'sj-global-empty', style: { gridColumn: '1 / -1' } }, `读取失败：${receiptsError}`)
              : null,
            receipts.length > 0
              ? h('div', { className: 'sj-log-list', style: { gridColumn: '1 / -1' } },
                  receipts.slice().reverse().map((entry, index) => h('details', {
                    key: `${entry?.recordedAt || ''}-${entry?.turn ?? ''}-${entry?.storyTurn ?? ''}-${index}`,
                    className: 'sj-log-item',
                  },
                    h('summary', { className: 'sj-log-summary' }, formatReceiptSummary(entry)),
                    h('div', { className: 'sj-log-detail', style: { whiteSpace: 'pre-wrap' } }, formatReceiptLines(entry).join('\n')))))
              : receiptsError
                ? null
                : h('div', { className: 'sj-global-empty', style: { gridColumn: '1 / -1' } }, receiptsBusy ? '读取中…' : '尚无记忆账单。下次生成正文时会记录。')),
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'tables', role: 'tabpanel', style: { display: activeTab === 'tables' ? 'flex' : 'none' } },
        view && builtinActive('globalState')
          ? h('div', { className: 'sj-global' },
              editing === '__global__' && globalDraft
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑全局数据表'),
                    templateColumnsFor('globalState').map(column => {
                      const key = column.key
                      if (key === 'time_mode' || key === 'baseline_time') return null
                      if (key === 'current_location') return renderGlobalField(key, column.name, '只写本级场景名')
                      if (key === 'cur_time') return renderGlobalField(key, globalManaged ? `${column.name}（代码计算，只读）` : column.name, 'YYYY-MM-DD HH:MM', globalManaged)
                      if (key === 'prev_scene_time') return renderGlobalField(key, globalManaged ? `${column.name}（代码计算，只读）` : column.name, '可留空；YYYY-MM-DD HH:MM', globalManaged)
                      if (key === 'elapsed_time') return renderGlobalField(key, globalManaged ? `本轮${column.name}` : column.name, '如 3小时20分、0分')
                      return renderGlobalField(key, column.name, column.name)
                    }),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('globalState', '全局数据表'), globalState)),
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                        h('button', {
                          type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                          disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode || timeEditTurn !== null || timeSaving || calibratingTime || calibrateSaving,
                          onClick: startGlobalEdit,
                        }, globalState ? '编辑' : '新建'),
                        globalManaged
                          ? h('button', {
                              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                              disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode || timeEditTurn !== null || timeSaving || calibratingTime || calibrateSaving,
                              onClick: startCalibrateTime,
                            }, '校准时间')
                          : null)),
                    globalState
                      ? h(React.Fragment, null,
                          ...templateColumnsFor('globalState').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, globalState[column.key]))),
                          calibratingTime
                            ? h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1', alignItems: 'center' } },
                                h('select', {
                                  className: 'sj-input', style: { flex: '0 0 170px' }, value: calibrateMode, disabled: calibrateSaving, 'aria-label': '校准方式',
                                  onChange: event => {
                                    setCalibrateMode(event.target.value)
                                    setCalibrateDraft(event.target.value === 'current'
                                      ? (globalState.cur_time || '')
                                      : (globalState.baseline_time || ''))
                                  },
                                },
                                  h('option', { value: 'current' }, '校准当前时间'),
                                  h('option', { value: 'baseline' }, '校准基线（整体平移）')),
                                h('input', {
                                  className: 'sj-input', type: 'text', style: { flex: '1 1 160px' }, value: calibrateDraft, disabled: calibrateSaving,
                                  placeholder: 'YYYY-MM-DD HH:MM', 'aria-label': '校准时间',
                                  onChange: event => setCalibrateDraft(event.target.value),
                                }),
                                h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: calibrateSaving, onClick: cancelCalibrateTime }, '取消'),
                                h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: calibrateSaving, onClick: saveCalibrateTime }, calibrateSaving ? '校准中…' : '确认校准'))
                            : null,
                          timeHistory.length > 0
                            ? h(React.Fragment, null,
                                h('div', { className: 'sj-global-title', style: { gridColumn: '1 / -1', marginTop: '4px' } }, '时间记录'),
                                timeHistory.map(entry => h(React.Fragment, { key: `time-${entry.turn}` },
                                  h('span', { className: 'sj-global-label' }, floorOf(entry.turn) > 0 ? `第 ${floorOf(entry.turn)} 楼` : '时间记录'),
                                  h('span', { className: 'sj-global-value' }, `${entry.elapsed_time} · ${entry.cur_time}`),
                                  timeEditTurn === entry.turn
                                    ? h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1', alignItems: 'center' } },
                                        h('input', {
                                          className: 'sj-input', type: 'text', style: { flex: '1 1 140px' }, value: timeDraft, disabled: timeSaving,
                                          placeholder: '如 3小时20分、0分', 'aria-label': floorOf(entry.turn) > 0 ? `第 ${floorOf(entry.turn)} 楼的经过时间` : '经过的时间',
                                          onChange: event => setTimeDraft(event.target.value),
                                        }),
                                        h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: timeSaving, onClick: cancelTimeEdit }, '取消'),
                                        h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: timeSaving, onClick: () => saveTimeEdit(entry.turn) }, timeSaving ? '保存中…' : '保存'))
                                    : h('button', {
                                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', style: { justifySelf: 'start' },
                                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode || timeSaving || timeEditTurn !== null || calibratingTime || calibrateSaving,
                                        onClick: () => startTimeEdit(entry),
                                      }, '修改时间')))
                                )
                            : null)
                      : h('div', { className: 'sj-global-empty' }, '尚未生成全局数据，可点「新建」手工填写。')))
          : null,
        view && builtinActive('protagonist')
          ? h('div', { className: 'sj-global' },
              editing === '__protagonist__' && protagonistDraft
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑主角信息表'),
                    templateColumnsFor('protagonist').map(column => {
                      const key = column.key
                      const placeholders = {
                        char_name: '必填', gender_age: '可留空；也可用下方年龄锚点自动计算',
                        appearance: '客观简明，可留空', occupation: '可留空',
                        past_experience: '不超过 300 字，可留空', personality: '可留空', gender: '性别，可留空',
                      }
                      if (key === 'age_anchor') {
                        return h(React.Fragment, { key },
                          renderAnchorEditor({
                            anchor: protagonistDraft.age_anchor,
                            gender: protagonistDraft.gender,
                            onChangeKind: setProtagonistAnchorKind,
                            onChangeGender: value => setProtagonistDraft(prev => ({ ...prev, gender: value })),
                            onChange: updateProtagonistAnchor,
                          }))
                      }
                      if (key === 'gender' && templateColumnsFor('protagonist').some(item => item.key === 'age_anchor')) return null
                      return renderProtagonistField(key, column.name, placeholders[key] || column.name)
                    }),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('protagonist', '主角信息表'), protagonist)),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                        onClick: startProtagonistEdit,
                      }, protagonist ? '编辑' : '新建')),
                    protagonist
                      ? h(React.Fragment, null,
                          ...templateColumnsFor('protagonist').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, protagonist[column.key]))))
                      : h('div', { className: 'sj-global-empty' }, '尚未生成主角信息，可点「新建」手工填写。')))
          : null,
        view && builtinActive('options')
          ? h('div', { className: 'sj-global' },
              editing === '__options__' && optionsDraft
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑选项表'),
                    templateColumnsFor('options').map(column => renderOptionsField(column.key, column.name)),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('options', '选项表'), options)),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                        onClick: startOptionsEdit,
                      }, options ? '编辑' : '新建')),
                    options
                      ? h(React.Fragment, null,
                          ...templateColumnsFor('options').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, options[column.key]))))
                      : h('div', { className: 'sj-global-empty' }, '尚未生成下一轮选项，可点「新建」手工填写，或整理后显示。')))
          : null,
        view && builtinActive('protagonistSkills')
          ? h('div', { className: 'sj-global' },
              editing === '__skills__' && Array.isArray(skillsDraft)
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑主角技能表'),
                    skillsDraft.length === 0 ? h('div', { className: 'sj-global-empty' }, '暂无技能，点「添加技能」新增。') : null,
                    skillsDraft.map((row, index) => h('div', { className: 'sj-skill-row', key: index },
                      templateColumnsFor('protagonistSkills').map(column => {
                        const key = column.key
                        const onChange = event => setSkillsDraft(prev => prev.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))
                        if (key === 'skill_type') {
                          return h('select', { key, className: 'sj-input', value: row[key] ?? '主动', disabled: saving, onChange },
                            h('option', { value: '主动' }, '主动'), h('option', { value: '被动' }, '被动'))
                        }
                        return h('input', {
                          key, className: 'sj-input',
                          placeholder: key === 'skill_name' ? `${column.name}（必填）` : column.name,
                          value: row[key] ?? '', disabled: saving, onChange,
                        })
                      }),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setSkillsDraft(prev => prev.filter((_, i) => i !== index)),
                      }, '移除'))),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setSkillsDraft(prev => [...prev, Object.fromEntries(templateColumnsFor('protagonistSkills').map(column => [column.key, column.key === 'skill_type' ? '主动' : '']))]),
                      }, '添加技能'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('protagonistSkills', '主角技能表'), skills)),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                        onClick: startSkillsEdit,
                      }, skills ? '编辑' : '新建')),
                    skills && skills.rows.length
                      ? h(React.Fragment, null, skills.rows.map((skill, index) => h(React.Fragment, { key: `${skill.skill_name}-${index}` },
                          ...(index > 0 ? [h('div', { className: 'sj-view-sep', key: 'sep' })] : []),
                          ...templateColumnsFor('protagonistSkills').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, skill[column.key]))))))
                      : h('div', { className: 'sj-global-empty' }, skills ? '当前没有主角技能。' : '尚未生成主角技能，整理后显示。')))
          : null,
        view && builtinActive('inventory')
          ? h('div', { className: 'sj-global' },
              editing === '__inventory__' && Array.isArray(inventoryDraft)
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑背包物品表'),
                    inventoryDraft.length === 0 ? h('div', { className: 'sj-global-empty' }, '暂无物品，点「添加物品」新增。') : null,
                    inventoryDraft.map((row, index) => h('div', { className: 'sj-skill-row', key: index },
                      templateColumnsFor('inventory').map(column => {
                        const key = column.key
                        const placeholders = { item_name: '物品名称（必填）', quantity: '数量（正整数）', description: '描述/效果', category: '类别' }
                        return h('input', {
                          key, className: 'sj-input', placeholder: placeholders[key] || column.name,
                          value: row[key] ?? '', disabled: saving,
                          onChange: event => setInventoryDraft(prev => prev.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item)),
                        })
                      }),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setInventoryDraft(prev => prev.filter((_, i) => i !== index)),
                      }, '移除'))),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setInventoryDraft(prev => [...prev, Object.fromEntries(templateColumnsFor('inventory').map(column => [column.key, column.key === 'quantity' ? '1' : '']))]),
                      }, '添加物品'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('inventory', '背包物品表'), inventory)),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                        onClick: startInventoryEdit,
                      }, inventory ? '编辑' : '新建')),
                    inventory && inventory.rows.length
                      ? h(React.Fragment, null, inventory.rows.map((item, index) => h(React.Fragment, { key: `${item.item_name}-${index}` },
                          ...(index > 0 ? [h('div', { className: 'sj-view-sep', key: 'sep' })] : []),
                          ...templateColumnsFor('inventory').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, item[column.key]))))))
                      : h('div', { className: 'sj-global-empty' }, inventory ? '当前背包没有记录物品。' : '尚未生成背包物品，整理后显示。')))
          : null,
        view && builtinActive('quests')
          ? h('div', { className: 'sj-global' },
              editing === '__quests__' && Array.isArray(questsDraft)
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑任务与事件表'),
                    questsDraft.length === 0 ? h('div', { className: 'sj-global-empty' }, '暂无任务，点「添加任务」新增。') : null,
                    questsDraft.map((row, index) => h('div', { className: 'sj-skill-row', key: index },
                      templateColumnsFor('quests').map(column => {
                        const key = column.key
                        if (key === 'quest_type') {
                          return h('select', { key, className: 'sj-input', value: row[key] ?? '主线任务', disabled: saving, onChange: event => updateQuestDraft(index, key, event.target.value) },
                            h('option', { value: '主线任务' }, '主线任务'), h('option', { value: '支线任务' }, '支线任务'))
                        }
                        const placeholders = {
                          quest_name: '任务名称（必填）', issuer: '发布者', detail_desc: '详细描述（目标与要求）',
                          current_progress: '当前进度', time_limit: '任务时限', reward: '奖励', penalty: '惩罚',
                        }
                        return h('input', {
                          key, className: 'sj-input', placeholder: placeholders[key] || column.name,
                          value: row[key] ?? '', disabled: saving, onChange: event => updateQuestDraft(index, key, event.target.value),
                        })
                      }),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: () => setQuestsDraft(prev => prev.filter((_, i) => i !== index)) }, '移除'))),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setQuestsDraft(prev => [...prev, Object.fromEntries(templateColumnsFor('quests').map(column => [column.key, column.key === 'quest_type' ? '主线任务' : '']))]),
                      }, '添加任务'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('quests', '任务与事件表'), quests)),
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                        disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                        onClick: startQuestsEdit,
                      }, quests ? '编辑' : '新建')),
                    quests && quests.rows.length
                      ? h(React.Fragment, null, quests.rows.map((quest, index) => h(React.Fragment, { key: `${quest.quest_name}-${index}` },
                          ...(index > 0 ? [h('div', { className: 'sj-view-sep', key: 'sep' })] : []),
                          ...templateColumnsFor('quests').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, quest[column.key]))))))
                      : h('div', { className: 'sj-global-empty' }, quests ? '当前没有进行中的任务或待办。' : '尚未生成任务与事件，整理后显示。')))
          : null,
        view && builtinActive('importantCharacters')
          ? h('div', { className: 'sj-global' },
              editing === '__characters__' && Array.isArray(charactersDraft)
                ? h(React.Fragment, null,
                    h('div', { className: 'sj-global-title' }, '编辑重要角色表'),
                    charactersDraft.length === 0 ? h('div', { className: 'sj-global-empty' }, '暂无角色，点「添加角色」新增。') : null,
                    charactersDraft.map((row, index) => h('div', { className: 'sj-skill-row', key: index },
                      templateColumnsFor('importantCharacters').map(column => {
                        const key = column.key
                        if (key === 'age_anchor') {
                          return h(React.Fragment, { key },
                            renderAnchorEditor({
                              anchor: row.age_anchor,
                              gender: row.gender,
                              onChangeKind: kind => setCharacterAnchorKind(index, kind),
                              onChangeGender: value => updateCharacterDraft(index, 'gender', value),
                              onChange: changes => updateCharacterAnchor(index, changes),
                            }))
                        }
                        if (key === 'gender' && templateColumnsFor('importantCharacters').some(item => item.key === 'age_anchor')) return null
                        if (key === 'is_absent') {
                          return h('select', { key, className: 'sj-input', value: row.is_absent ?? '否', disabled: saving, onChange: event => updateCharacterDraft(index, key, event.target.value) },
                            h('option', { value: '否' }, '未离场'), h('option', { value: '是' }, '已离场'))
                        }
                        const placeholders = {
                          name: '姓名（必填）', brief_intro: '一句话介绍（≤15字）', appearance: '外貌特征',
                          key_items: '持有重要物品（分号分隔）', past_experience: '过往经历（≤300字）',
                        }
                        const placeholder = key === 'gender_age'
                          ? (row.age_anchor ? `${column.name}（由年龄锚点自动计算）` : column.name)
                          : (placeholders[key] || column.name)
                        return h('input', {
                          key, className: 'sj-input', placeholder,
                          value: row[key] ?? '', disabled: saving || (key === 'gender_age' && Boolean(row.age_anchor)),
                          onChange: event => updateCharacterDraft(index, key, event.target.value),
                        })
                      }),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: () => setCharactersDraft(prev => prev.filter((_, i) => i !== index)) }, '移除'))),
                    h('div', { className: 'sj-actions', style: { gridColumn: '1 / -1' } },
                      h('button', {
                        type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving,
                        onClick: () => setCharactersDraft(prev => [...prev, Object.fromEntries(templateColumnsFor('importantCharacters').map(column => [column.key, column.key === 'is_absent' ? '否' : '']))]),
                      }, '添加角色'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                      h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                : h(React.Fragment, null,
                    h('div', { className: 'sj-global-title', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                      h('span', null, tableTitle(displayTitleFor('importantCharacters', '重要角色表'), characters)),
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                        characters && characters.rows.length
                          ? h('button', {
                              type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                              disabled: !!editing,
                              onClick: copyCharacterIndex,
                            }, '复制角色索引')
                          : null,
                        h('button', {
                          type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                          disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                          onClick: startCharactersEdit,
                        }, characters ? '编辑' : '新建'))),
                    characters && characters.rows.length
                      ? h(React.Fragment, null, characters.rows.map((character, index) => h(React.Fragment, { key: `${character.name}-${index}` },
                          ...(index > 0 ? [h('div', { className: 'sj-view-sep', key: 'sep' })] : []),
                          ...templateColumnsFor('importantCharacters').flatMap(column => fieldView(column.name, column.key, displayCell(column.key, character[column.key]))))))
                      : h('div', { className: 'sj-global-empty' }, characters ? '当前没有记录重要角色。' : '尚未生成重要角色，整理后显示。')))
          : null,
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'notes', role: 'tabpanel', style: { display: activeTab === 'notes' ? 'flex' : 'none' } },
        loading
          ? h('div', { className: 'sj-empty' }, '读取中…')
          : rows.length === 0
            ? h('div', { className: 'sj-empty' }, coveredThrough > 0
                ? `本局纪要已清空，整理进度${coveredFloor > 0 ? `保留至第 ${coveredFloor} 楼` : '已保留'}。如需重新整理，请到「设置」页使用「重置本局纪要」。`
                : '还没有纪要。请在「设置」页点击「整理数据」，按当前剧情生成。')
            : h('div', { className: 'sj-list' }, rows.map(row => {
                const isEditing = editing === row.code_index && !!draft
                return h('div', { className: 'sj-card', key: row.code_index },
                  isEditing
                    ? h('div', { className: 'sj-edit' },
                        h('div', { className: 'sj-rowhead' },
                          h('span', { className: 'sj-code' }, row.code_index),
                          h('span', { className: 'sj-time' }, '编辑纪要')),
                        renderField('time_span', '时间跨度', false),
                        renderField('location', '地点', false),
                        renderField('summary', '概览', false),
                        renderField('chronicle_text', '纪要', true),
                        h('div', { className: 'sj-actions' },
                          h('button', { type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: saving, onClick: cancelEdit }, '取消'),
                          h('button', { type: 'button', className: 'sj-btn sj-btn-small', disabled: saving, onClick: saveEdit }, saving ? '保存中…' : '保存')))
                    : h(React.Fragment, null,
                        h('div', { className: 'sj-rowhead' },
                          h('span', { className: 'sj-code' }, row.code_index),
                          h('span', { className: 'sj-time' }, row.time_span),
                          hiddenRowSet.has(row.code_index) ? h('span', { className: 'sj-time' }, '已归纳') : null),
                        h('div', { className: 'sj-line' }, h('span', { className: 'sj-label' }, '地点'), row.location),
                        h('div', { className: 'sj-line' }, h('span', { className: 'sj-label' }, '概览'), row.summary),
                        h('div', { className: 'sj-body' }, row.chronicle_text),
                        h('div', { className: 'sj-actions' },
                          h('button', {
                            type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                            disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                            onClick: () => copyRow(row),
                          }, '复制'),
                          h('button', {
                            type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                            disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                            onClick: () => startEdit(row),
                          }, '编辑'),
                          h('button', {
                            type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain',
                            disabled: summarizing || saving || resetting || deleting || confirmReset || !!editing || !!deletingCode,
                            onClick: () => requestDelete(row),
                          }, '删除')),
                        deletingCode === row.code_index
                          ? h('div', { className: 'sj-box sj-confirm' },
                              h('div', null, '确定删除这条纪要吗？其余纪要的编号和整理进度不变；删除后不可恢复。'),
                              h('div', { className: 'sj-actions', style: { marginTop: '8px' } },
                                h('button', {
                                  type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: deleting, onClick: cancelDelete,
                                }, '取消'),
                                h('button', {
                                  type: 'button', className: 'sj-btn sj-btn-small sj-btn-danger', disabled: deleting, onClick: () => onDelete(row.code_index),
                                }, deleting ? '删除中…' : '确认删除')))
                          : null))
              })),
        ),
        h('div', { className: 'sj-tab-panel', 'data-tab-panel': 'logs', role: 'tabpanel', style: { display: logsOpen ? 'flex' : 'none' } },
        h('div', { className: 'sj-inject' },
          h('div', { className: 'sj-logs-head' },
            h('div', { className: 'sj-inject-title' }, `调试日志（${logs.length}）`),
            h('div', { className: 'sj-actions' },
                  h('button', {
                    type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: logsBusy,
                    onClick: loadLogs,
                  }, logsBusy ? '刷新中…' : '刷新日志'),
                  h('button', {
                    type: 'button', className: 'sj-btn sj-btn-small sj-btn-plain', disabled: !filteredLogs.length,
                    onClick: copyLogs,
                  }, '复制筛选结果'))),
          h('div', { className: 'sj-log-filters' },
            h('label', { className: 'sj-field' },
              h('span', { className: 'sj-label' }, '级别'),
              h('select', {
                className: 'sj-input', 'aria-label': '日志级别', value: logLevel,
                onChange: event => setLogLevel(event.target.value),
              },
                h('option', { value: 'all' }, '全部级别'),
                h('option', { value: 'error' }, '错误'),
                h('option', { value: 'warn' }, '警告'),
                h('option', { value: 'info' }, '信息'))),
            h('label', { className: 'sj-field' },
              h('span', { className: 'sj-label' }, '搜索'),
              h('input', {
                className: 'sj-input', type: 'search', placeholder: '搜索日志内容',
                'aria-label': '搜索日志内容', value: logQuery,
                onChange: event => setLogQuery(event.target.value),
              }))),
          h('div', { className: 'sj-inject-hint', 'data-log-count': '1' }, `显示 ${filteredLogs.length} / ${logs.length} 条`),
          logs.length === 0
            ? h('div', { className: 'sj-empty' }, '暂无日志。')
            : filteredLogs.length === 0
              ? h('div', { className: 'sj-empty' }, '没有匹配的日志。')
              : h('div', { className: 'sj-log-list' },
                  filteredLogs.slice().reverse().map(entry => h('details', {
                    className: `sj-log-item sj-log-${entry.level || 'info'}`,
                    key: entry.seq,
                  },
                    h('summary', { className: 'sj-log-summary' },
                      `[${formatLogTime(entry)}] [${entry.level || 'info'}] ${entry.stage || ''}: ${entry.message || ''}`),
                    entry.detail ? h('pre', { className: 'sj-log-detail' }, entry.detail) : null))),
        )))
    }

    return {
      name: PLUGIN,
      inject: ['tavernUi'],
      apply(ctx) {
        const ui = ctx?.tavernUi
        if (!ui || Number(ui.apiVersion) < 2) return
        if (typeof ui.registerPanel !== 'function') return
        try {
          ui.registerPanel({
            id: PANEL_ID,
            title: '数据库',
            render: ({ gameId }) => h(Panel, { ui, gameId }),
          })
        } catch (error) {
          try { console.warn('[shujuku] 注册面板失败:', error?.message || error) } catch { /* ignore */ }
        }
      },
      __test: { PANEL_ID, Panel, makeDraft, formatLogEntry },
    }
  },
})
