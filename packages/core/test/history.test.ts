import {describe, expect, it} from 'vitest'
import {HISTORY_MAX_AGE_MS, HISTORY_MAX_ITEMS, historyAsVisits, mergeVisits, pruneHistory, type Visit} from '../src/index.ts'

const NOW = 1_700_000_000_000

describe('mergeVisits', () => {
  it('keeps one item per address, newest first, counting visits', () => {
    const history = mergeVisits([], [
      {url: 'https://example.com/1', title: 'One', at: NOW},
      {url: 'https://example.com/2', title: 'Two', at: NOW + 1},
      {url: 'http://www.example.com/1#top', title: 'One again', at: NOW + 2}
    ])
    expect(history).toEqual([
      {url: 'http://www.example.com/1#top', title: 'One again', lastVisitedAt: NOW + 2, visitCount: 2},
      {url: 'https://example.com/2', title: 'Two', lastVisitedAt: NOW + 1, visitCount: 1}
    ])
  })

  it('is idempotent: merging the same records twice changes nothing', () => {
    const visits: Visit[] = [
      {url: 'https://example.com/1', title: '', at: NOW},
      {url: 'https://example.com/1', title: 'One', at: NOW + 5},
      {url: 'https://example.com/2', title: 'Two', at: NOW + 1, count: 7}
    ]
    const once = mergeVisits([], visits)
    expect(mergeVisits(once, visits)).toEqual(once)
    expect(once.find((h) => h.url.endsWith('/1'))?.visitCount).toBe(2)
    expect(once.find((h) => h.url.endsWith('/2'))?.visitCount).toBe(7)
  })

  it('an empty title never replaces a known one; a late title fills a missing one', () => {
    let history = mergeVisits([], [{url: 'https://example.com/', title: 'Home', at: NOW}])
    history = mergeVisits(history, [{url: 'https://example.com/', title: '', at: NOW + 1}])
    expect(history[0]).toMatchObject({title: 'Home', lastVisitedAt: NOW + 1, visitCount: 2})
    history = mergeVisits([], [{url: 'https://example.com/', title: '', at: NOW + 1}])
    history = mergeVisits(history, [{url: 'https://example.com/', title: 'Home', at: NOW}])
    expect(history[0]).toMatchObject({title: 'Home', lastVisitedAt: NOW + 1, visitCount: 1})
  })

  it("a second record of the same visit gives its title, without counting a visit", () => {
    let history = mergeVisits([], [{url: 'https://example.com/', title: 'Old', at: NOW}])
    // Recorded untitled (covered), then again with the title it has now.
    const visit = [
      {url: 'https://example.com/', title: '', at: NOW + 1},
      {url: 'https://example.com/', title: 'New', at: NOW + 1}
    ]
    history = mergeVisits(history, visit)
    expect(history[0]).toMatchObject({title: 'New', lastVisitedAt: NOW + 1, visitCount: 2})
    expect(mergeVisits(history, visit)).toEqual(history)
  })

  it('a browser count is taken as a maximum', () => {
    let history = mergeVisits([], [{url: 'https://example.com/', title: 'A', at: NOW, count: 3}])
    history = mergeVisits(history, [{url: 'https://example.com/', title: 'A', at: NOW + 1}])
    expect(history[0]?.visitCount).toBe(4)
    history = mergeVisits(history, [{url: 'https://example.com/', title: 'A', at: NOW, count: 2}])
    expect(history[0]?.visitCount).toBe(4)
  })

  it('round-trips through historyAsVisits', () => {
    const history = mergeVisits([], [{url: 'https://example.com/', title: 'A', at: NOW, count: 3}])
    expect(mergeVisits([], historyAsVisits(history))).toEqual(history)
  })
})

describe('pruneHistory', () => {
  it('drops items older than the maximum age', () => {
    const history = mergeVisits([], [
      {url: 'https://example.com/old', title: '', at: NOW - HISTORY_MAX_AGE_MS - 1},
      {url: 'https://example.com/edge', title: '', at: NOW - HISTORY_MAX_AGE_MS},
      {url: 'https://example.com/new', title: '', at: NOW}
    ])
    expect(pruneHistory(history, NOW).map((h) => h.url)).toEqual(['https://example.com/new', 'https://example.com/edge'])
  })
  it('keeps at most the newest HISTORY_MAX_ITEMS', () => {
    const visits = Array.from({length: HISTORY_MAX_ITEMS + 3}, (_, i) => ({url: `https://example.com/${i}`, title: '', at: NOW + i}))
    const pruned = pruneHistory(mergeVisits([], visits), NOW)
    expect(pruned).toHaveLength(HISTORY_MAX_ITEMS)
    expect(pruned[0]?.url).toBe(`https://example.com/${HISTORY_MAX_ITEMS + 2}`)
    expect(pruned.at(-1)?.url).toBe('https://example.com/3')
  })
})
