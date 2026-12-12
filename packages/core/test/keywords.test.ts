import {describe, expect, it} from 'vitest'
import {
  createKeywordRule,
  findKeywordConflict,
  isCoreError,
  keywordCoversTitle,
  keywordsCovering,
  newlyProtectedKeywords,
  normalizeKeywords,
  normalizeTitleText,
  setKeywordsPaused,
  type KeywordRule
} from '../src/index.ts'

const kw = (keyword: string, extra: Partial<KeywordRule> = {}): KeywordRule => ({keyword, createdAt: 1, ...extra})

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
  } catch (error) {
    return isCoreError(error) ? error.code : 'other'
  }
  return undefined
}

describe('createKeywordRule', () => {
  it('normalizes case and full-width forms and trims', () => {
    expect(createKeywordRule('  ＤｉａＲＹ ', 5)).toEqual({keyword: 'diary', createdAt: 5})
    expect(createKeywordRule('ｶﾀｶﾅ', 5).keyword).toBe('カタカナ')
    expect(createKeywordRule('日记', 5).keyword).toBe('日记')
  })

  it('needs at least two characters, counted in code points', () => {
    expect(codeOf(() => createKeywordRule('   ', 1))).toBe('invalid-keyword')
    expect(codeOf(() => createKeywordRule('a', 1))).toBe('keyword-too-short')
    expect(codeOf(() => createKeywordRule('密', 1))).toBe('keyword-too-short')
    // One astral character is two UTF-16 units but one character.
    expect(codeOf(() => createKeywordRule('😀', 1))).toBe('keyword-too-short')
    expect(codeOf(() => createKeywordRule('ab', 1))).toBeUndefined()
  })
})

describe('matching titles', () => {
  it('ignores case and full-/half-width differences', () => {
    const rule = createKeywordRule('Secret', 1)
    for (const title of ['A secret page', 'SECRET', 'ｓｅｃｒｅｔ diary', 'topsecretstuff']) {
      expect(keywordCoversTitle(rule, title), title).toBe(true)
    }
    for (const title of ['', 'secre t', 'Secre']) {
      expect(keywordCoversTitle(rule, title), title).toBe(false)
    }
    expect(normalizeTitleText('ＡＢＣ１２３')).toBe('abc123')
  })

  it('keywordsCovering lists every rule matching, paused ones too', () => {
    const rules = [kw('diary'), kw('notes', {paused: true}), kw('ledger')]
    expect(keywordsCovering(rules, 'Diary Notes').map((k) => k.keyword)).toEqual(['diary', 'notes'])
    expect(keywordsCovering(rules, '')).toEqual([])
  })
})

describe('normalizing and conflicts', () => {
  it('merges copies and drops keywords an active shorter one already matches', () => {
    expect(
      normalizeKeywords([kw('diary', {createdAt: 3, paused: true}), kw('my diary'), kw('diary', {createdAt: 2}), kw('ledger', {paused: true}), kw('old ledger')])
    ).toEqual([kw('diary', {createdAt: 2}), kw('ledger', {paused: true}), kw('old ledger')])
  })

  it('findKeywordConflict reports the same keyword or an active one it contains', () => {
    const rules = [kw('diary'), kw('ledger', {paused: true})]
    expect(findKeywordConflict(rules, kw('diary'))).toEqual({rule: rules[0], same: true})
    expect(findKeywordConflict(rules, kw('ledger'))).toEqual({rule: rules[1], same: true})
    expect(findKeywordConflict(rules, kw('my diary'))).toEqual({rule: rules[0], same: false})
    expect(findKeywordConflict(rules, kw('old ledger'))).toBeUndefined()
  })

  it('newlyProtectedKeywords and pausing', () => {
    expect(newlyProtectedKeywords([kw('diary')], [kw('diary'), kw('notes'), kw('ledger', {paused: true})]).map((k) => k.keyword)).toEqual(['notes'])
    const paused = setKeywordsPaused([kw('diary'), kw('my diary', {paused: true})], 'diary', true)
    expect(paused).toEqual([kw('diary', {paused: true}), kw('my diary', {paused: true})])
    // Resumed, the wider keyword makes the narrower one redundant (as with URL rules).
    expect(setKeywordsPaused(paused, 'diary', false)).toEqual([kw('diary')])
  })
})
