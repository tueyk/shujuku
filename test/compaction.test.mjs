import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createDefaultCompactionControl,
  defaultGameCompactionEnabled,
  disableMasterCompaction,
  effectiveGameCompactionEnabled,
  enableMasterCompaction,
  gameCompactionSetting,
  normalizeCompactionControl,
} from '../lib/compaction.mjs'

test('压缩开关：默认总开关关，所有对局默认不接管', () => {
  const control = createDefaultCompactionControl()
  assert.deepEqual(control, { version: 1, masterEnabled: false, intervals: [] })
  assert.equal(defaultGameCompactionEnabled(control, 5000), false)
  assert.equal(defaultGameCompactionEnabled(control, null), false)
  assert.equal(effectiveGameCompactionEnabled(control, { explicit: true, createdAt: 5000 }), false)
  assert.equal(gameCompactionSetting(control, { explicit: true, createdAt: 5000 }), true)
})

test('压缩开关：开着期间新建默认开，既存与关闭期间新建默认关，关闭再开保留默认结果', () => {
  let control = enableMasterCompaction(createDefaultCompactionControl(), 5000)
  assert.equal(control.masterEnabled, true)
  assert.deepEqual(control.intervals, [{ from: 5000, to: null }])
  assert.equal(defaultGameCompactionEnabled(control, 4000), false)
  assert.equal(defaultGameCompactionEnabled(control, 5000), true)
  assert.equal(defaultGameCompactionEnabled(control, 6000), true)
  // 无从判断创建时间时不能当作新局，避免误声明接管策略
  assert.equal(defaultGameCompactionEnabled(control, null), false)
  assert.equal(defaultGameCompactionEnabled(control, undefined), false)
  assert.equal(defaultGameCompactionEnabled(control, 'bad'), false)
  assert.equal(defaultGameCompactionEnabled(control, NaN), false)

  control = disableMasterCompaction(control, 7000)
  assert.equal(control.masterEnabled, false)
  assert.deepEqual(control.intervals, [{ from: 5000, to: 7000 }])
  assert.equal(defaultGameCompactionEnabled(control, 6000), true)
  assert.equal(defaultGameCompactionEnabled(control, 8000), false)
  assert.equal(defaultGameCompactionEnabled(control, null), false)
  assert.equal(effectiveGameCompactionEnabled(control, { createdAt: 6000, explicit: null }), false)
  assert.equal(effectiveGameCompactionEnabled(control, { createdAt: 6000, explicit: true }), false)

  control = enableMasterCompaction(control, 9000)
  assert.deepEqual(control.intervals, [{ from: 5000, to: 7000 }, { from: 9000, to: null }])
  assert.equal(defaultGameCompactionEnabled(control, 6000), true)
  assert.equal(defaultGameCompactionEnabled(control, 8000), false)
  assert.equal(defaultGameCompactionEnabled(control, 9500), true)
})

test('压缩开关：手动单局设置优先于默认，并由总开关硬闸决定是否生效', () => {
  let control = enableMasterCompaction(createDefaultCompactionControl(), 5000)
  assert.equal(gameCompactionSetting(control, { createdAt: 6000, explicit: false }), false)
  assert.equal(gameCompactionSetting(control, { createdAt: 4000, explicit: true }), true)
  assert.equal(effectiveGameCompactionEnabled(control, { createdAt: 6000, explicit: false }), false)
  assert.equal(effectiveGameCompactionEnabled(control, { createdAt: 4000, explicit: true }), true)
  control = disableMasterCompaction(control, 7000)
  assert.equal(gameCompactionSetting(control, { createdAt: 4000, explicit: true }), true)
  assert.equal(effectiveGameCompactionEnabled(control, { createdAt: 4000, explicit: true }), false)
})

test('压缩开关：开关幂等，异常或损坏的存储被归一化到安全状态', () => {
  let control = enableMasterCompaction(createDefaultCompactionControl(), 5000)
  assert.deepEqual(enableMasterCompaction(control, 6000), control)
  const disabled = disableMasterCompaction(control, 7000)
  assert.deepEqual(disableMasterCompaction(disabled, 8000), disabled)

  const normalized = normalizeCompactionControl({
    masterEnabled: true,
    intervals: [
      { from: 'bad', to: 10 },
      { from: 100, to: 50 },
      { from: 1000, to: null },
      { from: 2000, to: 3000 },
      { from: 3000, to: null },
      null,
    ],
  })
  // 前一个未闭合段在下一段开始时闭合；最后一段未闭合且 masterEnabled true
  assert.deepEqual(normalized.intervals, [{ from: 1000, to: 2000 }, { from: 2000, to: 3000 }, { from: 3000, to: null }])
  assert.equal(normalized.masterEnabled, true)

  const closedButClaimedOn = normalizeCompactionControl({ masterEnabled: true, intervals: [{ from: 1000, to: 2000 }] })
  assert.equal(closedButClaimedOn.masterEnabled, false)
  assert.deepEqual(closedButClaimedOn.intervals, [{ from: 1000, to: 2000 }])

  const noOpenButOn = normalizeCompactionControl({ masterEnabled: false, intervals: [{ from: 1000, to: null }] })
  assert.equal(noOpenButOn.masterEnabled, false)
  assert.deepEqual(noOpenButOn.intervals, [{ from: 1000, to: 1000 }])

  assert.deepEqual(normalizeCompactionControl(null), createDefaultCompactionControl())
  assert.deepEqual(normalizeCompactionControl({ masterEnabled: 'yes', intervals: 'bad' }), createDefaultCompactionControl())
})
