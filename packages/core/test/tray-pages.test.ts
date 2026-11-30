import {describe, expect, it} from 'vitest'
import {
  parseTrayPages,
  planTrayAppend,
  planTrayDrop,
  TRAY_MAX_PAGES,
  TRAY_PAGE_SIZE,
  type TrayItem,
  type TrayPage
} from '../src/index.ts'

const item = (id: string): TrayItem => ({e: 'e', iv: id, ct: 'c'})
const items = (prefix: string, count: number) => Array.from({length: count}, (_, i) => item(`${prefix}${i}`))

describe('tray pages', () => {
  it('parses the page list, dropping anything malformed', () => {
    expect(parseTrayPages([0, 1, 3])).toEqual([0, 1, 3])
    expect(parseTrayPages([2, 2, -1, 1.5, '4', null, 5])).toEqual([2, 5])
    expect(parseTrayPages({0: 1})).toEqual([])
    expect(parseTrayPages(undefined)).toEqual([])
  })

  it('appends to the last page while it has room, writing only that page', () => {
    expect(planTrayAppend([0, 1], [item('a')], item('b'))).toEqual({
      pages: null,
      set: [{n: 1, items: [item('a'), item('b')]}],
      remove: []
    })
  })

  it('starts the first page of an empty tray', () => {
    expect(planTrayAppend([], [], item('a'))).toEqual({pages: [0], set: [{n: 0, items: [item('a')]}], remove: []})
  })

  it('starts a new page when the last one is full', () => {
    expect(planTrayAppend([3, 4], items('x', TRAY_PAGE_SIZE), item('a'))).toEqual({
      pages: [3, 4, 5],
      set: [{n: 5, items: [item('a')]}],
      remove: []
    })
  })

  it('drops the oldest page past the limit', () => {
    const pages = Array.from({length: TRAY_MAX_PAGES}, (_, i) => i + 10)
    const write = planTrayAppend(pages, items('x', TRAY_PAGE_SIZE), item('a'))
    expect(write.remove).toEqual([10])
    expect(write.pages).toHaveLength(TRAY_MAX_PAGES)
    expect(write.pages?.at(-1)).toBe(10 + TRAY_MAX_PAGES)
  })

  it('drops records by id, rewriting only the pages that change and removing emptied ones', () => {
    const pages: TrayPage[] = [
      {n: 0, items: [item('a'), item('b')]},
      {n: 1, items: [item('c'), item('d')]},
      {n: 2, items: [item('e')]}
    ]
    expect(planTrayDrop(pages, new Set(['a', 'b', 'c']))).toEqual({
      pages: [1, 2],
      set: [{n: 1, items: [item('d')]}],
      remove: [0]
    })
    expect(planTrayDrop(pages, new Set(['d']))).toEqual({pages: null, set: [{n: 1, items: [item('c')]}], remove: []})
    expect(planTrayDrop(pages, new Set(['zz']))).toEqual({pages: null, set: [], remove: []})
  })

  it('removes a listed page with no records (its key was missing)', () => {
    expect(planTrayDrop([{n: 0, items: []}, {n: 1, items: [item('a')]}], new Set())).toEqual({pages: [1], set: [], remove: [0]})
  })
})
