import test from 'node:test'
import assert from 'node:assert/strict'
import { CHARACTERS_KIND, currentImportantCharactersFromHost, normalizeImportantCharacters, renderImportantCharactersSection, validateImportantCharacters } from '../lib/characters.mjs'
import { packTurnData } from '../lib/storage.mjs'

const legacy = { version: 1, kind: 'chronicle-delta', throughTurn: 2, rows: [] }
function characters() {
  return [
    {
      name: '林默', gender_age: '男/32', brief_intro: '城东诊所医师', appearance: '短发戴眼镜，穿浅灰外套',
      key_items: '旧药箱;诊所钥匙', is_absent: '否', past_experience: '长期在城东行医。',
    },
    { name: '周伯', brief_intro: '茶馆掌柜' },
  ]
}

test('重要角色校验：姓名必填唯一、离场枚举默认否、介绍不超过 15 字、可选字段可空、最多 100 项', () => {
  const normalized = normalizeImportantCharacters(characters())
  assert.equal(normalized.version, 1)
  assert.equal(normalized.kind, CHARACTERS_KIND)
  assert.deepEqual(normalized.rows[0], characters()[0])
  assert.deepEqual(normalized.rows[1], {
    name: '周伯', is_absent: '否', gender_age: '', brief_intro: '茶馆掌柜', appearance: '', key_items: '', past_experience: '',
  })
  assert.deepEqual(normalizeImportantCharacters([]).rows, [])
  assert.deepEqual(validateImportantCharacters(normalized), normalized)
  assert.throws(() => normalizeImportantCharacters(null), /必须是一个数组/)
  assert.throws(() => normalizeImportantCharacters([null]), /第 1 项角色必须是对象/)
  assert.throws(() => normalizeImportantCharacters([{ name: '  ' }]), /第 1 项角色姓名不能为空/)
  assert.throws(() => normalizeImportantCharacters([{ name: '周伯' }, { name: '周伯' }]), /角色姓名不能重复/)
  assert.throws(() => normalizeImportantCharacters([{ name: '周伯', is_absent: '可能' }]), /只能是“是”或“否”/)
  assert.throws(() => normalizeImportantCharacters([{ name: '周伯', brief_intro: '甲'.repeat(16) }]), /一句话介绍不能超过 15 字/)
  assert.throws(() => normalizeImportantCharacters([{ name: '周伯', appearance: '甲'.repeat(501) }]), /外貌特征不能超过 500 字/)
  assert.throws(() => normalizeImportantCharacters([{ name: '周伯', past_experience: '甲'.repeat(301) }]), /过往经历不能超过 300 字/)
  assert.throws(() => normalizeImportantCharacters(Array.from({ length: 101 }, (_, i) => ({ name: `角色${i}` }))), /不能超过 100 项/)
  assert.throws(() => validateImportantCharacters({ ...normalized, kind: 'other' }), /重要角色记录格式无效/)
})

test('当前重要角色取当前剧情线最高轮次快照，没有时为 null', () => {
  assert.equal(currentImportantCharactersFromHost([]), null)
  assert.equal(currentImportantCharactersFromHost([{ turn: 2, textVersion: 'v1', data: legacy }]), null)
  const first = normalizeImportantCharacters(characters())
  const second = normalizeImportantCharacters([{ ...characters()[0], is_absent: '是', past_experience: '协助主角脱险后暂离城东。' }])
  const records = [
    { turn: 2, textVersion: 'v1', data: packTurnData({ chronicle: legacy, importantCharacters: first }) },
    { turn: 4, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 4 }, importantCharacters: second }) },
    { turn: 5, textVersion: 'v1', data: packTurnData({ chronicle: { ...legacy, throughTurn: 5 } }) },
  ]
  const current = currentImportantCharactersFromHost(records)
  assert.equal(current.turn, 4)
  assert.equal(current.rows.length, 1)
  assert.equal(current.rows[0].is_absent, '是')
  assert.equal(current.rows[0].past_experience, '协助主角脱险后暂离城东。')
})

test('重要角色注入段落：标题、在离场与字段渲染，最多 20 名与 2000 字并标注未列条数', () => {
  assert.equal(renderImportantCharactersSection([]), '')
  assert.equal(renderImportantCharactersSection(null), '')
  const rows = normalizeImportantCharacters(characters()).rows
  const text = renderImportantCharactersSection(rows)
  assert.ok(text.includes('【龙血玄黄·重要角色表】'))
  assert.ok(text.includes('- 林默｜城东诊所医师｜男/32｜外貌：短发戴眼镜，穿浅灰外套｜持有：旧药箱;诊所钥匙｜经历：长期在城东行医。'))
  assert.ok(text.includes('- 周伯｜茶馆掌柜'))
  assert.ok(!text.includes('（另有'))
  assert.ok(text.length <= 2000)
  const many = Array.from({ length: 25 }, (_, i) => ({ name: `角色${i}`, brief_intro: `简介${i}` }))
  const truncated = renderImportantCharactersSection(many)
  assert.ok(truncated.length <= 2000)
  assert.ok(truncated.includes('（另有 '))
  assert.ok(truncated.includes('名重要角色未列出'))
  assert.ok(!truncated.includes('角色24'))
  const long = Array.from({ length: 8 }, (_, i) => ({ name: `长名${i}`, past_experience: '甲'.repeat(300) }))
  const longText = renderImportantCharactersSection(long)
  assert.ok(longText.length <= 2000)
  assert.ok(longText.includes('（另有 '))
  assert.equal(renderImportantCharactersSection([{ name: '过长的角色', past_experience: '甲'.repeat(3000) }]), '')
})
