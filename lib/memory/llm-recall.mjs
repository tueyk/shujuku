// LLM 逻辑召回：把全部纪要目录交给宿主默认模型，只请它选 AM 编码与简短理由。
// 这里只放纯函数（目录/提示词/结果解析）；宿主模型调用与超时回退在服务层处理。
export const LLM_RECALL_DEFAULT_LIMIT = 20
export const LLM_RECALL_TIMEOUT_MS = 25_000

function compactField(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim() || '（无）'
}

function candidateRowsFrom(rows) {
  return (Array.isArray(rows) ? rows : []).filter(row => /^AM\d{4}$/i.test(String(row?.code_index ?? '').trim()))
}

export function buildRecallPrompt({ rows, input, limit = LLM_RECALL_DEFAULT_LIMIT } = {}) {
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : LLM_RECALL_DEFAULT_LIMIT
  const candidateRows = candidateRowsFrom(rows)
  const directory = candidateRows.map(row => {
    const code = String(row?.code_index ?? '').trim().toUpperCase()
    return `- ${code} | 时间：${compactField(row?.time_span)} | 地点：${compactField(row?.location)} | 概要：${compactField(row?.summary)}`
  }).join('\n')
  const prompt = [
    '你是记忆召回助手，只负责从下方纪要目录中选择与本轮剧情相关的纪要编码。',
    '规则：',
    '1. 只能从纪要目录中选择真实存在的 AM 编码，禁止编造。',
    '2. 根据当前玩家输入和上下文剧情的实际关联选择，不要按编号或时间远近机械选择；优先选择能补充相关事件经过、人物关系、线索和细节的旧纪要。',
    `3. 最多选择 ${safeLimit} 条；如果没有相关纪要，输出空的 <recall></recall>。`,
    '4. 只输出一个完整闭合的 <recall>...</recall> 区块，不要输出其他内容。每条写成 AM编码(简短理由)，多条用英文逗号分隔，按编码递增。',
    '示例：<recall>AM0001(初次相遇立约), AM0005(关键线索下落)</recall>',
    '',
    '以下是本局的纪要目录（只包含编码、时间、地点、概要，不含正文）：',
    directory || '（目录为空）',
    '',
    '本轮玩家输入：',
    String(input ?? '').trim() || '（无）',
  ].join('\n')
  return { prompt, candidateCount: candidateRows.length, catalogChars: directory.length }
}

export function parseRecallResponse({ text, rows, limit = LLM_RECALL_DEFAULT_LIMIT } = {}) {
  const sourceText = String(text ?? '')
  const tag = /<recall>([\s\S]*?)<\/recall>/i.exec(sourceText)
  if (!tag) return { ok: false, reason: 'missing_recall_tag' }
  const content = tag[1].trim()
  if (!content) return { ok: true, selected: [] }

  const validCodes = new Set()
  for (const row of candidateRowsFrom(rows)) {
    validCodes.add(String(row.code_index).trim().toUpperCase())
  }
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 ? limit : LLM_RECALL_DEFAULT_LIMIT
  const pattern = /(AM\d{4})\s*(?:[（(]([^）)]*)[）)])?/gi
  const seen = new Set()
  const selected = []
  let match
  while ((match = pattern.exec(content)) !== null) {
    const code = match[1].toUpperCase()
    if (!validCodes.has(code) || seen.has(code)) continue
    seen.add(code)
    const reason = String(match[2] ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    selected.push({ code, reason })
    if (selected.length >= safeLimit) break
  }
  if (selected.length === 0) return { ok: false, reason: 'no_valid_codes' }
  return { ok: true, selected }
}
