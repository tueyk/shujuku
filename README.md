# shujuku（龙血玄黄·数据库 DSH Tavern 移植）

- 状态：仅最小插件骨架，尚未移植任何功能，不能当作可用插件。
- 目标：把龙血玄黄·数据库尽量完整地移植为 DSH Tavern 的独立插件。

## 当前内容

- `package.json`：插件包声明与测试脚本。`name`、`version` 是骨架占位，显示名、包名、版本规则与许可证待定。
- `index.mjs`：宿主侧入口，只做宿主接口版本检查，尚未接入任何功能。
- `test/`：骨架冒烟测试。

## 分支与基线

- 本仓库 `main` 与 `test` 都从独立起点 `c73ea3e` 起步（无父提交、不含上游历史）；`main` 保存正式或已验证内容，日常适配在 `test` 上进行。
- 上游固定基线（`AlbusKen/shujuku` 提交 `93dde3eb09f80099a8a218aa4d68293c09f9da71`，2.2.2）只保留在 `upstream` 分支，作为只读对照与取源码的来源，不在 `test` 工作树中。

## 开发与测试

```sh
node --test test/*.test.mjs
```
