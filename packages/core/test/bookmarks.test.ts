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
  it('decodes what it can of an escaped run that holds an invalid byte, as the browser does', () => {
    const url = 'https://example.com/a%20%E0%A4%28b%29'
    expect(isUntitled({url, title: 'example.com/a %E0%A4%28b%29'})).toBe(true)
    expect(isUntitled({url, title: 'example.com/a %E0%A4(b)'})).toBe(true)
    expect(isUntitled({url: 'https://example.com/%E4%BE%8B%E5', title: 'example.com/例%E5'})).toBe(true)
  })
  it('matches an internationalized host shown in Unicode', () => {
    const url = 'https://xn--fsqu00a.xn--0zwm56d/a%20b'
    expect(isUntitled({url, title: '例子.测试/a b'})).toBe(true)
    expect(isUntitled({url, title: 'https://例子.测试/a b'})).toBe(true)
    expect(isUntitled({url: 'https://xn--fsqu00a.xn--0zwm56d/', title: '例子.测试'})).toBe(true)
    expect(isUntitled({url: 'https://www.xn--fsqu00a.xn--0zwm56d:8443/', title: 'www.例子.测试:8443/'})).toBe(true)
    expect(isUntitled({url: 'https://xn--fsqu00a.xn--0zwm56d:80/a', title: '例子.测试:80/a'})).toBe(true)
    expect(isUntitled({url, title: '例子'})).toBe(false)
  })
  it('is false for a real title that matches the host only when lowercased', () => {
    expect(isUntitled({url: 'http://nas/', title: 'NAS'})).toBe(false)
    expect(isUntitled({url: 'http://jenkins/', title: 'Jenkins'})).toBe(false)
    expect(isUntitled({url: 'http://nas/', title: 'nas'})).toBe(true)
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
  it('matches the title the UI shows when given one', () => {
    const list = [createBookmark({url: 'example.com/a', title: 'Secret plan'}, NOW, 'a'), createBookmark({url: 'example.org', title: 'Docs'}, NOW, 'b')]
    const shown = (b: {id: string; title: string}) => (b.id === 'a' ? 'Untitled' : b.title)
    expect(searchByText(list, 'untitled', shown).map((b) => b.id)).toEqual(['a'])
    expect(searchByText(list, 'secret', shown)).toEqual([])
    expect(searchByText(list, 'example.com', shown).map((b) => b.id)).toEqual(['a'])
  })
})
