import {describe, expect, it} from 'vitest'
import {
  combineBookmarks,
  createBookmark,
  editBookmark,
  findBookmark,
  isCoreError,
  isSiteIcon,
  isUntitled,
  MAX_SITE_ICON_LENGTH,
  searchByText
} from '../src/index.ts'

const NOW = 1_700_000_000_000
const ICON = 'data:image/png;base64,iVBORw0KGgo='

describe('createBookmark / editBookmark', () => {
  it('normalizes input and fills defaults', () => {
    expect(createBookmark({url: ' example.com/foo ', title: ' Foo '}, NOW, 'id1')).toEqual({
      id: 'id1',
      url: 'https://example.com/foo',
      title: 'Foo',
      createdAt: NOW,
      openCount: 0
    })
    expect(createBookmark({url: 'example.com'}, NOW).title).toBe('')
    try {
      createBookmark({url: 'ftp://example.com'}, NOW)
      expect.unreachable()
    } catch (error) {
      expect(isCoreError(error, 'invalid-url')).toBe(true)
    }
  })
  it('an edit keeps identity, usage and the icon on the same host', () => {
    const b = {...createBookmark({url: 'example.com/a'}, NOW, 'x'), openCount: 4, lastOpenedAt: NOW + 1, icon: ICON}
    expect(editBookmark(b, {url: 'www.example.com/b', title: 'B'})).toEqual({...b, url: 'https://www.example.com/b', title: 'B'})
    expect(editBookmark(b, {url: 'example.org/'})).not.toHaveProperty('icon')
  })
})

describe('isUntitled', () => {
  it('is true for a blank title and for the domain or URL old entries defaulted to', () => {
    expect(isUntitled(createBookmark({url: 'example.com', title: '  '}, NOW))).toBe(true)
    expect(isUntitled({url: 'https://www.example.com/', title: 'example.com'})).toBe(true)
    expect(isUntitled({url: 'https://example.com/a?b=1', title: 'https://example.com/a?b=1'})).toBe(true)
  })
  it('is true for the address a page without a title shows, in any of its forms', () => {
    const url = 'https://mail.example.com/a%20b/%28c%29'
    for (const title of [
      'mail.example.com/a%20b/%28c%29',
      'mail.example.com/a b/%28c%29',
      'mail.example.com/a b/(c)',
      'https://mail.example.com/a b/(c)'
    ]) {
      expect(isUntitled({url, title}), title).toBe(true)
    }
    expect(isUntitled({url: 'https://www.example.com/', title: 'www.example.com'})).toBe(true)
    expect(isUntitled({url: 'https://www.example.com/', title: 'www.example.com/'})).toBe(true)
    expect(isUntitled({url: 'https://example.com/%E0%A4%A', title: 'example.com/%E0%A4%A'})).toBe(true)
  })
  it('is false for a real title, even one that mentions the site', () => {
    expect(isUntitled({url: 'https://example.com/', title: 'Example'})).toBe(false)
    expect(isUntitled({url: 'https://example.com/', title: 'example.com docs'})).toBe(false)
  })
})

describe('isSiteIcon', () => {
  it('accepts only bounded base64 image data URLs', () => {
    expect(isSiteIcon(ICON)).toBe(true)
    expect(isSiteIcon('data:image/webp;base64,AAAA')).toBe(true)
    expect(isSiteIcon('data:image/jpeg;base64,AAAA')).toBe(true)
    for (const bad of [
      undefined,
      42,
      '',
      'https://example.com/favicon.ico',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png,raw',
      'data:image/png;base64,AA AA',
      'data:text/html;base64,PGI+',
      `data:image/png;base64,${'A'.repeat(MAX_SITE_ICON_LENGTH)}`
    ]) {
      expect(isSiteIcon(bad), String(bad).slice(0, 40)).toBe(false)
    }
  })
})

describe('duplicates', () => {
  it('findBookmark matches the normalized address, not the scheme, www, slash or fragment', () => {
    const list = [createBookmark({url: 'https://example.com/a?q=1'}, NOW, 'a')]
    expect(findBookmark(list, 'http://www.example.com/a/?q=1#x')?.id).toBe('a')
    expect(findBookmark(list, 'https://example.com/a?q=2')).toBeUndefined()
    expect(findBookmark(list, 'https://example.com/a?q=1', 'a')).toBeUndefined()
  })
  it('combineBookmarks keeps the id, the most opens and the newer copy’s title and icon', () => {
    const keep = {...createBookmark({url: 'example.com', title: 'Old'}, NOW, 'k'), openCount: 5, icon: ICON}
    const other = {...createBookmark({url: 'example.com', title: 'New'}, NOW - 9, 'o'), lastOpenedAt: NOW + 3}
    expect(combineBookmarks(keep, other)).toEqual({id: 'k', url: 'https://example.com/', title: 'New', createdAt: NOW - 9, openCount: 5, lastOpenedAt: NOW + 3, icon: ICON})
  })
})

describe('searchByText', () => {
  it('matches title and url; all terms must match', () => {
    const list = [createBookmark({url: 'example.com/novel', title: '小说 第一章'}, NOW, 'a'), createBookmark({url: 'example.org', title: 'Docs'}, NOW, 'b')]
    expect(searchByText(list, 'novel 小说').map((b) => b.id)).toEqual(['a'])
    expect(searchByText(list, 'EXAMPLE').map((b) => b.id)).toEqual(['a', 'b'])
    expect(searchByText(list, 'novel docs')).toEqual([])
  })
})
