# shujuku（龙血玄黄·数据库 DSH Tavern 移植）

DSH Tavern 独立插件：把《龙血玄黄·数据库》的八张默认表移入酒馆，随剧情整理或手工维护，并把当前可见剧情线的最新数据与记忆索引直接注入正文请求（不写宿主世界书）。当前为开发版（`0.0.0-dev.0`）；持久世界书导出、召回、续写、推演、正文优化等未纳入。

## 使用

- 安装/更新：酒馆插件管理填写 `https://github.com/tueyk/shujuku/tree/test`；宿主侧代码更新后需重启/重载酒馆。固定分支安装下“更新”按钮一直显示（重新拉取 `test`），不是故障。
- 面板：侧栏「数据库」。顶部有复制数据、下载数据、导入表格、刷新、重置本局纪要、重置数据库、整理数据；底部为可折叠调试日志。表卡显示“第 N 楼更新”；时间记录、提示也只用可见楼层号，不显示内部轮次编号。重置二次确认紧贴顶部操作栏下方。
- 八张表：纪要、全局数据、主角、选项、主角技能、背包物品、任务与事件、重要角色。「整理数据」在后台模型的同一次 `chronicle_submit` 调用中一并整理全部八张表。首次整理或重置数据库后没有旧表快照时，八项都必须显式提交：多行表无内容交空数组 `[]`，对象字段按必填项填写，漏交或传 null 会被校验拒绝并退回模型重试；已有旧快照的表才可在后续整理中省略并沿用上一条，显式空数组清空多行表。任一表校验失败整次不写入。面板均可手工编辑/新建（整表替换），编辑/删除单条纪要与重置纪要不改其它表。
- 重置：`重置本局纪要` 只清当前线纪要与进度；`重置数据库` 先二次确认，再清空当前线全部八表、时间记录/基线与年龄锚点，保留聊天正文、其它对局/分支、自动整理设置与按人物卡的注入设置。重置数据库后可重新整理全部可见剧情并重新提交首次基线。两者只作用于当前可见剧情线，逐记录覆盖、非跨轮事务。
- 自动整理（默认关，按局保存）：开启时若已有非开场白剧情且空闲会立即补整理；之后回合结算触发，进行中再有回合结束会排队，失败不重试、不影响正文。开启后每次整理完自动刷新视图（5 秒静默轮询；编辑、确认、保存、校准期间暂停）。
- 复制/下载/导入：`复制数据` 输出 `shujuku-data-export` v1 JSON（当前视图/八表快照）；`下载数据` 存为 `shujuku-<gameId>-t<turn>.json`；`导入表格` 从剪贴板读取同格式，确认后仅恢复导出中非空的七张非纪要表到当前轮次，保留纪要/进度，空表不覆盖。角色卡可复制角色索引，单条纪要可复制纯文本。均不写宿主世界书。
- 随正文附带设置：面板展示「随正文附带的数据」，按人物卡保存默认值（同一人物卡的对局共用，不随单局存档走）。纪要表固定附带不可关闭，全局数据表、主角信息表、选项表、主角技能表、背包物品表、任务与事件表与重要角色表可单独取消；取消后只影响正文附带，不影响整理、保存、读取、编辑、复制下载导入或其他功能。未绑定人物卡或宿主不支持按卡插件数据时保持全部注入并禁用开关。
- 注入：每轮按当前可见剧情线重新计算，通过 `turnSection`（`chronicle`、`chronicle-01` … 共 32 段，`writingReference: true`）直接进入正文请求；不生成也不修改宿主世界书条目。单段不超过宿主 8000 字，按完整表块/表行边界装入分段，超过 32 段上限时在末段注明其余文本字数未列出。注入或读取注入设置失败不影响正文生成。
- 注入内容按上游默认导出规则：六张表（全局数据表、主角信息表、选项表、主角技能表、背包物品表、任务与事件表）的最新数据放在 `<最新数据与记录>` 中；纪要表提供常驻 `<已发生的事件概览>` 索引（编码索引、时间跨度、概览）与按编码索引关键词触发的 `<记忆回溯>` 行；重要角色表提供常驻 `<已登场角色>` 索引（姓名、一句话介绍）与按姓名关键词触发的重要角色明细。空表、空行、空数据库不注入；关闭某表时，该表的数据块、对应索引与逐行明细一起不注入；纪要表固定注入。
- 关键词在玩家本轮输入及最近两轮可见正文与输入中匹配（编码索引不区分大小写；姓名按逗号拆分，并支持括号前的简称）。

## 代码托管时间与年龄

- 全局状态记录含 `time_mode:'managed'`、`baseline_time`、`current_location`、`cur_time`、`prev_scene_time`、`elapsed_time`。首次建立时间状态提交 `baseline_time`+地点+经过时间；之后每轮 `global_state` 必填且只提交 `current_location`、`elapsed_time`。代码按 `cur_time = (prev_scene_time || baseline_time) + elapsed_time` 计算并校验；`prev_scene_time` 取上一轮可见快照 `cur_time`。模型不提交/修改 `cur_time`、`prev_scene_time`、`baseline_time`。
- 经过时间只接受有序整数 `天→小时→分`（如 `0分`、`3小时20分`、`1天2小时30分`；小时 0–23、分 0–59）。无时间流逝必须写 `0分`；拒绝小数、负数、秒、月/年/周、约数与模糊词。公历式月份/闰年、故事四位纪年 0001–9999，纯整数日期算术。
- 旧式 `global_state`（带 `cur_time`/`prev_scene_time`）仍兼容；未启用的对局接受旧提交；旧状态遇新式提交以旧 `cur_time` 为基线/上轮时间迁移为 managed。已启用后缺 `global_state` 或带旧字段会被拒绝。
- 当前时间/基线校准（`calibrate-time`）：`current` 只改最新快照的当前时间（回推其 `prev_scene_time`，基线/更早记录不变）；`baseline` 将当前线全部 managed 快照的基线/非空上轮/当前时间整体平移同差值；均需二次确认。首次整理前无手动设基线入口；基线校准不移动年龄锚点的绝对时刻。
- 历史经过时间（`update-elapsed`）：面板时间记录可改任意可见轮次；服务从目标轮起重算该轮及之后全部 managed 快照，保留每轮纪要与其它表，不动其它版本/分支；逐条校验后顺序保存，非跨轮事务。
- 年龄：主角/重要角色可选 `gender`（纯性别词）与 `age_anchor`。`{kind:'birth', time}` 按当前时间算精确年龄；`{kind:'age', time, value, unit:'岁'|'个月'|'天', approximate}` 按经过整天数、月 30 天/岁 365 天累加并保留约数。`gender_age` 仍必填；有锚点时展示由代码计算。模型省略锚点或手工改其它字段时沿用已有锚点；手工改 `gender_age`（面板锚点选回“手动填写年龄”）清锚点，此后按手填文本显示。无锚点/仅“青年”等不计算；不推算种族成熟度。
- 暂不做：秒级精度、月/年/周经过时间、任务时限/药效/冷却到期、首次整理前手动基线、逐轮 `time_span` 自动生成（`time_span` 为叙事展示，不参与时钟/年龄计算）。

## 表字段与上限

- 纪要：`time_span`（`YYYY-MM-DD HH:MM ~ YYYY-MM-DD HH:MM`，按故事纪年）、`location`、`chronicle_text`（240–480 字）、`summary`（≤30 字）、`code_index`（`AM0001` 起，服务分配；删后编号不复用，删光需重置纪要才可重整理）。
- 全局：`current_location`（必填 ≤80，只写本级场景名）、时间由代码计算（见上）。
- 主角：`char_name` 必填 ≤80；`gender_age` ≤80；`appearance` ≤500；`occupation` ≤80；`past_experience` ≤300；`personality` ≤500。
- 选项：`option_1..4` 必填各 ≤120；第三人称行动选项，可含策略/中立观察/善意协助/贴合氛围推进等，互不重复。
- 主角技能（≤100，可空）：`skill_name` 必填唯一 ≤80；`skill_type` 主动/被动；`skill_level` ≤80；`effect_desc` ≤500。
- 背包（≤200，可空）：`item_name` 必填唯一 ≤80；`quantity` 正整数；`description` ≤500；`category` ≤40。
- 任务与事件（≤100，可空）：`quest_name` 必填唯一 ≤80；`quest_type` 主线任务/支线任务；`issuer` ≤80；`detail_desc` ≤1000；`current_progress` ≤500；`time_limit` ≤80；`reward`/`penalty` 各 ≤200。
- 重要角色（≤100，可空）：`name` 必填唯一 ≤80（死亡写“（已死亡）”）；`is_absent` 是/否默认否；`gender_age` ≤80；`brief_intro` ≤15；`appearance` ≤500；`key_items` ≤300；`past_experience` ≤300。

## 存储与接口

- 按轮数据：仅纪要时保存旧 `chronicle-delta`；多表保存 `{version:2, kind:'shujuku-data', tables:{...}}`（≤64 KB/轮）。读取按当前可见剧情线重建；支持旧记录迁移。日志仅进程内存 ≤120 条，不写文件。
- 按人物卡保存的注入设置存插件自己的插件数据（`readPluginData` / `savePluginData`，宿主提供 `updatePluginData` 时优先原子更新），保存时保留其它根字段与其它人物卡条目；不写宿主文件或世界书。
- 浏览器面板不依赖 npm：`client.js` 通过 `window.__ModuleLoader__.load` 挂载 React；宿主入口 `index.mjs` 注册 `read/summarize/update/delete/reset/reset-database/settings/set-auto/injection-settings/set-injection/logs`、`update-global/update-protagonist/update-options/update-skills/update-inventory/update-quests/update-characters`、`restore-tables`、`update-elapsed`、`calibrate-time` 与多段 `turnSection`、`onTurnSettled`。宿主 `tavern.handle` 只允许小写字母、数字及 `. _ : / -`。
- 需要宿主插件接口 v8 且开放按轮分页（`turnDataPage`）；按卡注入设置另需 `getGameCardId` 与 `readPluginData` / `savePluginData`（有 `updatePluginData` 时优先），缺失或对局未绑定人物卡时保持全部注入。
- 目录：`lib/chronicle.mjs` 纪要与提示词；`lib/timekeeping.mjs` 时间/年龄纯函数；`lib/injection.mjs` 表级注入开关、渲染与分段；`lib/global-state.mjs`、`protagonist.mjs`、`options.mjs`、`skills.mjs`、`inventory.mjs`、`quests.mjs`、`characters.mjs` 各表；`lib/storage.mjs` 信封；`lib/service.mjs` 业务与宿主接口；`lib/logger.mjs` 日志；`test/` 测试。

## 开发与测试

```sh
node --test test/*.test.mjs
```

- 分支：`main` 与 `test` 从独立骨架 `c73ea3e` 起步；日常开发在 `test`；上游 2.2.2（`AlbusKen/shujuku` `93dde3e`）固定在 `upstream`（`58261de`），只读对照。
- 真实酒馆仅完成基础面板与手动整理验收；其余真机手工核对项见项目文档 `10_设计/20261223-1416-大肥鱼-真实宿主验收清单.md`（不在源码仓内）。
