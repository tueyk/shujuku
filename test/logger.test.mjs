import test from 'node:test'
import assert from 'node:assert/strict'
import { createLogger, DEFAULT_LOG_LIMIT, MAX_LOG_DETAIL_CHARS, MAX_LOG_MESSAGE_CHARS } from '../lib/logger.mjs'

test('日志环形缓冲：按时间顺序返回、超出容量丢最旧、返回副本', () => {
  let tick = 0
  const logger = createLogger({ limit: 3, now: () => new Date(Date.UTC(2026, 11, 23, 2, 0, tick++)) })
  logger.info('lifecycle', '第一条', { gameId: 'g1', detail: { turn: 1 } })
  logger.warn('tool', '第二条')
  logger.error('save', '第三条', { detail: '详情' })
  logger.info('inject', '第四条')
  const entries = logger.entries()
  assert.equal(entries.length, 3)
  assert.deepEqual(entries.map(entry => entry.seq), [2, 3, 4])
  assert.deepEqual(entries.map(entry => entry.stage), ['tool', 'save', 'inject'])
  assert.equal(entries[0].level, 'warn')
  assert.equal(entries[1].detail, '详情')
  assert.equal(entries[1].at, '2026-12-23T02:00:02.000Z')
  assert.equal(logger.entries({ limit: 2 }).map(entry => entry.seq).join(','), '3,4')
  assert.ok(DEFAULT_LOG_LIMIT >= 50)

  entries[0].message = '被调用方修改'
  assert.equal(logger.entries()[0].message, '第二条')
  entries.length = 0
  logger.clear()
  assert.deepEqual(logger.entries(), [])
})

test('日志保留 gameId，超长消息和详情会被截断', () => {
  const logger = createLogger({ now: () => new Date('2026-12-23T03:00:00.000Z') })
  logger.warn('tool', '长'.repeat(MAX_LOG_MESSAGE_CHARS + 20), {
    gameId: 'game-1',
    detail: { text: '细'.repeat(MAX_LOG_DETAIL_CHARS + 100) },
  })
  const [entry] = logger.entries()
  assert.equal(entry.gameId, 'game-1')
  assert.ok(entry.message.length <= MAX_LOG_MESSAGE_CHARS + 8)
  assert.ok(entry.message.includes('截断'))
  assert.ok(entry.detail.length <= MAX_LOG_DETAIL_CHARS + 8)
  assert.ok(entry.detail.includes('截断'))
})
