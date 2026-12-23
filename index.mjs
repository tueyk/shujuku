// shujuku（龙血玄黄·数据库 DSH Tavern 移植）宿主侧入口。
// 当前仅为最小插件骨架，尚未移植任何功能；只使用 DSH Tavern 公开插件接口。
export const name = 'shujuku'
export const inject = ['tavern']

export function apply(ctx) {
  const tavern = ctx?.tavern
  if (!tavern || typeof tavern !== 'object' || !(Number(tavern.apiVersion) >= 1)) {
    return
  }
}
