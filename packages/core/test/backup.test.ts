import {describe, expect, it} from 'vitest'
import {
  addBookmark,
  addRule,
  addVisits,
  createBackup,
  createBookmark,
  createRule,
  createVault,
  emptyVaultData,
  generateTrayKey,
  isCoreError,
  mergeVault,
  openBackup,
  parseBackup,
  ruleKey,
  serializeBackup,
  toPlaintextExport,
  type Bookmark,
  type KeywordRule,
  type Rule,
  type VaultData,
  type Visit
} from '../src/index.ts'

const FAST = {iterations: 1_000}

describe('backup files', () => {
  it('round-trip and open with the passphrase or the recovery code', async () => {
    const data = addBookmark(addRule(emptyVaultData(), createRule('example.com', 'site', 1)), createBookmark({url: 'example.com'}, 1, 'e1'))
    const {stored, recoveryCode} = await createVault('lantern', data, FAST)
    const text = serializeBackup(createBackup(stored, 42))
    expect(text).not.toContain('example')
    const parsed = parseBackup(text)
    expect(parsed.createdAt).toBe(42)
    expect(await openBackup(parsed, 'lantern')).toEqual(data)
    expect(await openBackup(parsed, recoveryCode)).toEqual(data)
    expect(await openBackup(parsed, 'wrong')).toBeNull()
  })

  it('rejects files that are not Nightstand backups', () => {
    const cases: [string, string][] = [
      ['not json', 'backup-invalid'],
      ['{}', 'backup-invalid'],
      ['[]', 'backup-invalid'],
      [JSON.stringify({format: 'other', version: 1}), 'backup-invalid'],
      [JSON.stringify({format: 'nightstand-backup', version: 1, createdAt: 1, vault: {}}), 'backup-invalid'],
      [JSON.stringify({format: 'nightstand-backup', version: 1, createdAt: 'x', vault: {}}), 'backup-invalid'],
      [JSON.stringify({format: 'nightstand-backup', version: 2}), 'unsupported-version'],
      [JSON.stringify({format: 'nightstand-backup', version: 1, createdAt: 1, vault: {version: 9}}), 'unsupported-version']
    ]
    for (const [text, code] of cases) {
      try {
        parseBackup(text)
        expect.unreachable(text)
      } catch (error) {
        expect(isCoreError(error, code as never), text).toBe(true)
      }
    }
  })
})

describe('mergeVault', () => {
  const NOW = 1_700_000_000_000
  const ICON = 'data:image/png;base64,iVBORw0KGgo='
  const bm = (id: string, url: string, extra: Partial<Bookmark> = {}): Bookmark => ({...createBookmark({url}, 100, id), ...extra})
  const vault = (rules: Rule[], bookmarks: Bookmark[] = [], visits: Visit[] = []): VaultData =>
    addVisits({...emptyVaultData(), rules, bookmarks}, visits, NOW)
  const site = (host: string, paused = false): Rule => ({mode: 'site', host, createdAt: 1, ...(paused ? {paused: true as const} : {})})

  it('unions rules: shared ones stay paused only if both copies are; new ones keep their pause', () => {
    const current = vault([site('a.test', true), site('b.test', true), site('c.test')])
    const incoming = vault([site('a.test'), site('b.test', true), site('d.test', true), site('e.test'), site('x.c.test')])
    const result = mergeVault(current, incoming, NOW)
    expect(result.data.rules).toEqual([site('a.test'), site('b.test', true), site('c.test'), site('d.test', true), site('e.test')])
    // x.c.test is left out: the active c.test already covers it.
    expect(result.rules.added).toBe(2)
    expect(result.newlyProtected.map(ruleKey)).toEqual(['site:a.test', 'site:e.test'])
  })

  it('unions keyword rules the same way', () => {
    const kw = (keyword: string, paused = false): KeywordRule => ({keyword, createdAt: 1, ...(paused ? {paused: true as const} : {})})
    const current = {...vault([]), keywords: [kw('diary', true), kw('notes')]}
    const incoming = {...vault([]), keywords: [kw('diary'), kw('my notes'), kw('ledger', true), kw('plans')]}
    const result = mergeVault(current, incoming, NOW)
    // "my notes" is left out: the active "notes" already matches every title it does.
    expect(result.data.keywords).toEqual([kw('diary'), kw('notes'), kw('ledger', true), kw('plans')])
    expect(result.keywords.added).toBe(2)
    expect(result.newlyProtectedKeywords.map((k) => k.keyword)).toEqual(['diary', 'plans'])
  })

    it('adds new bookmarks and merges duplicates by address, keeping the current id', () => {
    const current = vault([site('example.com')], [bm('a', 'https://example.com/', {title: 'Old', openCount: 5, icon: ICON})])
    const incoming = vault(
      [site('example.com')],
      [bm('x', 'https://www.EXAMPLE.com', {title: 'New', lastOpenedAt: 500, openCount: 1}), bm('a', 'https://example.com/other')]
    )
    const result = mergeVault(current, incoming, NOW)
    expect(result.data.bookmarks).toHaveLength(2)
    expect(result.data.bookmarks[0]).toMatchObject({id: 'a', title: 'New', openCount: 5, lastOpenedAt: 500, icon: ICON})
    // The colliding id is replaced.
    expect(result.data.bookmarks[1]?.id).not.toBe('a')
    expect(result.bookmarks).toEqual({added: 1, updated: 1})
    expect(mergeVault(result.data, incoming, NOW).bookmarks).toEqual({added: 0, updated: 0})
  })

  it('merges history per address and keeps the current settings and tray key', async () => {
    const trayKey = await generateTrayKey()
    const current = {...vault([site('example.com')], [], [{url: 'https://example.com/1', title: 'One', at: NOW - 5}]), trayKey, settings: {skipSaveCheck: true}}
    const incoming = {
      ...vault([site('example.com')], [], [{url: 'https://example.com/1', title: 'One', at: NOW - 1}, {url: 'https://example.com/2', title: 'Two', at: NOW - 2}]),
      trayKey: await generateTrayKey()
    }
    const result = mergeVault(current, incoming, NOW)
    expect(result.data.history.map((h) => [h.url, h.lastVisitedAt])).toEqual([
      ['https://example.com/1', NOW - 1],
      ['https://example.com/2', NOW - 2]
    ])
    expect(result.history.added).toBe(1)
    expect(result.data.trayKey).toBe(trayKey)
    expect(result.data.settings).toEqual({skipSaveCheck: true})
  })
})

describe('plaintext export', () => {
  it('holds rules and bookmarks without icons, history or the tray key', async () => {
    let data = addRule(emptyVaultData(), createRule('example.com', 'site', 1))
    data = addBookmark(data, {...createBookmark({url: 'example.com'}, 1, 'e1'), icon: 'data:image/png;base64,iVBORw0KGgo='})
    data = {...addVisits(data, [{url: 'https://example.com/secret-page', title: 'T', at: 5}], 5), trayKey: await generateTrayKey()}
    const text = toPlaintextExport(data, 7)
    const parsed = JSON.parse(text)
    expect(parsed).toMatchObject({format: 'nightstand-plaintext', version: 3, exportedAt: 7})
    expect(parsed.keywords).toEqual([])
    expect(parsed.rules).toEqual([{mode: 'site', host: 'example.com', createdAt: 1}])
    expect(parsed.bookmarks).toEqual([{id: 'e1', url: 'https://example.com/', title: '', createdAt: 1, openCount: 0}])
    expect(text).not.toMatch(/secret-page|trayKey|history|"d"/)
  })
})
