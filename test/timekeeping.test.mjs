import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addMinutesToStoryTime,
  applyAgesToImportantCharacters,
  applyAgesToProtagonist,
  computeAgeText,
  daysInMonth,
  formatElapsedMinutes,
  minutesBetweenStoryTimes,
  normalizeAgeAnchor,
  normalizeManagedElapsed,
  normalizeStoryTime,
  parseStoryTime,
} from '../lib/timekeeping.mjs'
import {
  GLOBAL_STATE_MODE_MANAGED,
  buildManagedGlobalState,
  normalizeGlobalState,
  validateGlobalState,
} from '../lib/global-state.mjs'

test('公历式日期校验：月份天数、闰年、无效日期与 0407 纪年', () => {
  assert.equal(daysInMonth(407, 2), 28)
  assert.equal(daysInMonth(408, 2), 29)
  assert.equal(daysInMonth(400, 2), 29)
  assert.equal(daysInMonth(500, 2), 28)
  assert.equal(daysInMonth(407, 4), 30)
  assert.equal(daysInMonth(407, 10), 31)
  assert.equal(normalizeStoryTime('0407-10-20 15:40'), '0407-10-20 15:40')
  assert.throws(() => parseStoryTime('0407-02-29 10:00'), /不是有效的公历式日期时间/)
  assert.throws(() => parseStoryTime('0407-13-01 10:00'), /不是有效的公历式日期时间/)
  assert.throws(() => parseStoryTime('0407-10-20 24:00'), /不是有效的公历式日期时间/)
  assert.throws(() => parseStoryTime('407-10-20 15:40'), /格式必须为 YYYY-MM-DD HH:MM/)
})

test('时间加减：精确到分钟，跨月/跨年/闰日，0000 禁止与 9999 溢出', () => {
  const baseline = normalizeStoryTime('0407-10-20 16:00')
  assert.equal(addMinutesToStoryTime(baseline, 20), '0407-10-20 16:20')
  assert.equal(addMinutesToStoryTime(baseline, 33 * 1440 + 18 * 60), '0407-11-23 10:00')
  assert.equal(addMinutesToStoryTime('0408-02-28 23:50', 20), '0408-02-29 00:10')
  assert.equal(addMinutesToStoryTime('0407-12-31 23:50', 20), '0408-01-01 00:10')
  assert.equal(minutesBetweenStoryTimes('0407-10-20 16:00', '0407-11-23 10:00'), 33 * 1440 + 18 * 60)
  assert.throws(() => addMinutesToStoryTime('9999-12-31 23:59', 1), /超出可表示的故事时间范围/)
  assert.throws(() => parseStoryTime('0000-01-01 00:00'), /不是有效的公历式日期时间/)
})

test('经过时间解析：只接受天/小时/分有序整数，规范化并拒绝取整或模糊写法', () => {
  assert.equal(normalizeManagedElapsed('0分'), '0分')
  assert.equal(normalizeManagedElapsed('33天18小时'), '33天18小时')
  assert.equal(normalizeManagedElapsed('3小时20分'), '3小时20分')
  assert.equal(normalizeManagedElapsed('1天2小时30分'), '1天2小时30分')
  assert.equal(normalizeManagedElapsed('1天0小时5分'), '1天5分')
  assert.equal(formatElapsedMinutes(0), '0分')
  for (const bad of ['', ' ', '约3天', '34天左右', '3 小时', '1.5小时', '1个月', '1年', '2周', '60分', '30天2小时70分', '1天2天', '-1天', '3小时20']) {
    assert.throws(() => normalizeManagedElapsed(bad), /经过的时间/, `应拒绝 ${JSON.stringify(bad)}`)
  }
})

test('代码计时全局状态：基线+经过时间计算当前时间与上轮时间，校验不一致与篡改', () => {
  const first = buildManagedGlobalState({
    baseline_time: '0407-10-20 15:40',
    prev_scene_time: null,
    current_location: '村西溪畔农家小屋',
    elapsed_time: '20分',
  })
  assert.deepEqual(first, {
    version: 1, kind: 'global-state', time_mode: GLOBAL_STATE_MODE_MANAGED,
    baseline_time: '0407-10-20 15:40', current_location: '村西溪畔农家小屋',
    cur_time: '0407-10-20 16:00', prev_scene_time: null, elapsed_time: '20分',
  })
  assert.deepEqual(validateGlobalState({ ...first, turn: 2, textVersion: 'v1' }), first)
  const second = buildManagedGlobalState({
    baseline_time: first.baseline_time,
    prev_scene_time: first.cur_time,
    current_location: '格雷拉特家宅邸',
    elapsed_time: '33天18小时',
  })
  assert.equal(second.cur_time, '0407-11-23 10:00')
  assert.equal(second.prev_scene_time, '0407-10-20 16:00')
  assert.equal(second.elapsed_time, '33天18小时')
  assert.equal(normalizeGlobalState(second).cur_time, '0407-11-23 10:00')
  assert.throws(() => validateGlobalState({ ...second, cur_time: '0407-11-23 10:01' }), /应等于基线\/上轮时间加经过时间/)
  assert.throws(() => buildManagedGlobalState({ baseline_time: '0407-10-20 15:40', prev_scene_time: null, current_location: '  ', elapsed_time: '0分' }), /当前地点不能为空/)
})

test('年龄锚点：出生时刻按公历算年月日；基线约数按月/岁/天累加并保留约数', () => {
  assert.equal(computeAgeText({ kind: 'birth', time: '0407-10-20 15:45' }, '0407-11-23 10:00'), '1个月2天')
  assert.equal(computeAgeText({ kind: 'birth', time: '0407-11-23 09:00' }, '0407-11-23 10:00'), '0天')
  assert.equal(computeAgeText({ kind: 'birth', time: '0407-10-20 16:00' }, '0408-10-20 16:00'), '1岁')
  assert.equal(computeAgeText({ kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true }, '0407-11-23 10:00'), '约3个月')
  assert.equal(computeAgeText({ kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: false }, '0407-11-23 10:00'), '3个月')
  assert.equal(computeAgeText({ kind: 'age', time: '0407-10-20 16:00', value: 19, unit: '岁', approximate: false }, '0407-11-23 10:00'), '19岁')
  assert.equal(computeAgeText({ kind: 'age', time: '0407-10-20 16:00', value: 19, unit: '岁', approximate: false }, '0408-10-20 16:00'), '20岁')
  assert.deepEqual(normalizeAgeAnchor({ kind: 'birth', time: '0407-10-20 15:45' }), { kind: 'birth', time: '0407-10-20 15:45' })
  assert.deepEqual(normalizeAgeAnchor({ kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月' }), { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true })
  assert.throws(() => normalizeAgeAnchor({ kind: 'age', time: '0407-10-20 16:00', value: -1, unit: '岁' }), /0–100000 的整数/)
  assert.throws(() => normalizeAgeAnchor({ kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '年' }), /单位只能是/)
  const protagonist = applyAgesToProtagonist({ gender_age: '男，0岁', gender: '男', age_anchor: { kind: 'birth', time: '0407-10-20 15:45' } }, '0407-11-23 10:00')
  assert.equal(protagonist.gender_age, '男·1个月2天')
  const characters = applyAgesToImportantCharacters({ rows: [{ name: '希露菲叶特', gender_age: '女·两个月', gender: '女', age_anchor: { kind: 'age', time: '0407-10-20 16:00', value: 2, unit: '个月', approximate: true } }] }, '0407-11-23 10:00')
  assert.equal(characters.rows[0].gender_age, '女·约3个月')
})
