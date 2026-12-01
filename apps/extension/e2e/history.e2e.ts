import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, storageSnapshot, visit, waitStorage, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {addBookmark, clearAndType, clickText, hasText, listItems, onboard, showTab, sleep, submitUnlock, waitText} from './support/popup'
import {startTestServer} from './support/server'
import {cleanupTemp} from './support/temp'

/** Every record in the stored tray: the page list `tray`, each page under `tray.<n>`. */
function trayItems(snap: Record<string, unknown>): unknown[] {
  const pages = Array.isArray(snap.tray) ? (snap.tray as number[]) : []
  // Each write stays one page, not the whole tray (every tab's page script receives it).
  for (const n of pages) expect((snap[`tray.${n}`] as unknown[]).length).toBeLessThanOrEqual(25)
  return pages.flatMap((n) => snap[`tray.${n}`] as unknown[])
}

describe.skipIf(!hasChrome)('history cleanup and panic (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>

  beforeAll(async () => {
    server = await startTestServer()
    s = await launchChrome({serverPort: server.port})
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  it('moves existing history into the vault when sites are protected', async () => {
    const long = 'A chapter title far too long to fit on one row of the list'
    for (const url of [
      'http://example.com/a?title=Alpha',
      'http://www.example.com/b?title=Beta',
      // The test server's default title is the address (host, path): untitled.
      'http://example.com/c',
      `http://example.com/d?title=${encodeURIComponent(long)}`,
      'http://evil-example.com/',
      'http://example.org/x?q=1',
      'http://example.org/y'
    ]) {
      await visit(s, url)
    }
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    expect(await historyUrls(s)).toEqual([
      'http://evil-example.com/',
      'http://example.org/x?q=1',
      'http://example.org/y'
    ])
    // Kept in the vault's own history instead, newest first.
    await showTab(p, '历史')
    await waitText(p, 'Beta')
    expect(await listItems(p)).toEqual([
      expect.stringContaining(long),
      expect.stringContaining('未命名'),
      expect.stringContaining('Beta'),
      expect.stringContaining('Alpha')
    ])
    expect((await listItems(p)).join('\n')).not.toContain('example')
    // Search matches the name the list shows, not the address-like title behind it.
    await clearAndType(p, 'label input', '未命名')
    await p.waitForFunction(() => document.querySelectorAll('ul li').length === 1)
    expect(await listItems(p)).toEqual([expect.stringContaining('未命名')])
    await clearAndType(p, 'label input', '')
    await p.waitForFunction(() => document.querySelectorAll('ul li').length === 4)
    // A tooltip repeats a title the ellipsis cuts off, and only then.
    const rowTitle = () => p.$$eval('ul li > button:first-child', (rows) => rows.map((row) => row.getAttribute('title')))
    await p.hover('ul li:nth-child(1) > button')
    expect((await rowTitle())[0]).toBe(long)
    await p.hover('ul li:nth-child(3) > button')
    expect((await rowTitle())[2]).toBeNull()
    await showTab(p, '书签')
    await addBookmark(p, 'http://example.org/x?q=1', 'exact')
    expect(await historyUrls(s)).toEqual(['http://evil-example.com/', 'http://example.org/y'])
    await p.close()
  })

  it('cleans visits while locked: subdomains, www, case, fragments, exact URLs (with or without a trailing slash) — not look-alikes', async () => {
    for (const url of [
      'http://sub.example.com/c',
      'http://WWW.EXAMPLE.COM/d#frag',
      'http://evil-example.com/again',
      'http://example.org/x?q=1#h',
      'http://example.org/x/?q=1',
      'http://example.org/z'
    ]) {
      await visit(s, url)
    }
    expect(await historyUrls(s)).toEqual([
      'http://evil-example.com/',
      'http://evil-example.com/again',
      'http://example.org/y',
      'http://example.org/z'
    ])
  })

  it('a paused site is not cleaned; resuming it moves what it left into the vault', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    // Newest first: the exact example.org bookmark, then example.com.
    const pause = await p.$$('button[aria-label^="暂停"]')
    expect(pause).toHaveLength(2)
    const index = ((await storageSnapshot(s)).index as {site: string[]}).site
    await pause[1]!.click()
    await waitStorage(s, (snap) => (snap.index as {site: string[]}).site.length < index.length)
    await waitText(p, '已暂停')
    await visit(s, 'http://example.com/paused')
    expect(await historyUrls(s)).toContain('http://example.com/paused')
    const bookmarks = () => s.sw.evaluate(async () => (await chrome.bookmarks.search({url: 'http://example.com/kept'})).length)
    await s.sw.evaluate(() => chrome.bookmarks.create({url: 'http://example.com/kept', title: 'kept'}))

    // Editing a bookmark on a paused site deletes nothing, so no notice and no check.
    const edit = await p.$$('button[aria-label="编辑"]')
    await edit[1]!.click()
    await waitText(p, '这个网站已暂停保护')
    await clearAndType(p, '#title', 'Renamed while paused')
    await clickText(p, '保存')
    await waitText(p, '添加当前页')
    expect(await hasText(p, 'Renamed while paused')).toBe(true)
    expect(await hasText(p, '已暂停')).toBe(true)
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)
    expect(await historyUrls(s)).toContain('http://example.com/paused')
    expect(await bookmarks()).toBe(1)

    // Resuming moves the history and bookmarks left meanwhile into the vault, then asks for the check.
    await p.click('button[aria-label^="恢复"]')
    await waitStorage(s, (snap) => (snap.index as {site: string[]}).site.length === index.length)
    await waitText(p, '请马上检查一下地址栏')
    expect(await historyUrls(s)).not.toContain('http://example.com/paused')
    expect(await bookmarks()).toBe(0)
    await waitText(p, 'kept')
    expect(await hasText(p, '已暂停')).toBe(false)
    await visit(s, 'http://example.com/resumed')
    expect(await historyUrls(s)).not.toContain('http://example.com/resumed')
    await p.close()
  })

  it('pausing one bookmark pauses its whole site, and every bookmark on it', async () => {
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    // Another page of a protected site: no scope to pick, no notice.
    await addBookmark(p, 'http://example.com/page', null)
    type Index = {site: string[]; exact: string[]}
    const pausedRows = () => p.$$eval('ul li', (items) => items.filter((li) => li.textContent?.includes('已暂停')).length)
    // Newest first: example.com/page, kept, example.org (exact), example.com.
    expect(await listItems(p)).toHaveLength(4)
    const [pause] = await p.$$('button[aria-label^="暂停"]')
    await pause!.click()
    await waitStorage(s, (snap) => (snap.index as Index).site.length === 0)
    await p.waitForFunction(() => [...document.querySelectorAll('ul li')].filter((li) => li.textContent?.includes('已暂停')).length === 3)
    expect((await storageSnapshot(s)).index).toMatchObject({exact: [expect.any(String)]})
    // Resuming from another row of the same site resumes it for all of them.
    const resume = await p.$$('button[aria-label^="恢复"]')
    expect(resume).toHaveLength(3)
    await resume[1]!.click()
    await waitStorage(s, (snap) => (snap.index as Index).site.length === 1)
    await p.waitForFunction(() => !document.body.textContent?.includes('已暂停'))
    expect(await pausedRows()).toBe(0)
    await p.close()
  })

  it("keeps visits made while locked in the vault's history, never in the browser's", async () => {
    const tab = await s.browser.newPage()
    await tab.goto('http://example.com/novel/1?title=Chapter%201')
    await sleep(2500)
    await tab.goto('http://example.com/novel/2?title=Chapter%202')
    await sleep(2500)
    // A page a script leaves at once is a redirect hop, not a visit.
    await tab.goto('http://example.com/js-redirect?to=/novel/3%3Ftitle%3DChapter%25203')
    await sleep(2500)
    // A title set only once the page has settled is added afterwards.
    await tab.goto('http://example.com/late-title?title=Late%20chapter')
    await sleep(5000)
    // An unprotected page is not recorded.
    await tab.goto('http://example.net/free?title=Free')
    await sleep(2500)
    await tab.close()

    const before = await storageSnapshot(s)
    const tray = trayItems(before)
    expect(tray.length).toBeGreaterThanOrEqual(4)
    expect(JSON.stringify(tray)).not.toMatch(/example|novel|Chapter/)
    expect((await historyUrls(s)).filter((url) => /^http:\/\/([a-z0-9-]+\.)?example\.com\//.test(url))).toEqual([])

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'Late chapter')
    const titles = (await listItems(p)).join('\n')
    for (const title of ['Chapter 1', 'Chapter 2', 'Chapter 3']) expect(titles).toContain(title)
    expect(titles).not.toContain('js-redirect')
    expect(titles).not.toContain('Free')
    // Merged: the tray is emptied by the background.
    await waitStorage(s, (snap) => Array.isArray(snap.tray) && trayItems(snap).length === 0)

    // Deleting one item, then clearing the rest.
    const [del] = await p.$$('button[aria-label="从历史中删除"]')
    const count = (await listItems(p)).length
    await del!.click()
    await p.waitForFunction((count) => document.querySelectorAll('ul li').length === count - 1, {}, count)
    await clickText(p, '清空历史')
    await clickText(p, '确认清空')
    await waitText(p, '还没有历史记录')
    await p.close()
  })

  it('records a page whose title keeps changing, once; a fragment change is the same visit', async () => {
    const tab = await s.browser.newPage()
    await tab.goto('http://example.com/blink-title?title=Blinking')
    await sleep(4000)
    await tab.goto('http://example.com/novel/9?title=Chapter%209')
    await sleep(2500)
    await tab.evaluate(() => void (location.hash = 'a'))
    await sleep(2500)
    await tab.evaluate(() => void (location.hash = 'b'))
    await sleep(2500)
    await tab.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(2)

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'Blinking')
    expect((await listItems(p)).join('\n')).toContain('Chapter 9')

    // Sealed while unlocked, after unlocking read the tray: clearing the history drops it from the tray too.
    const late = await s.browser.newPage()
    await late.goto('http://example.com/novel/10?title=Chapter%2010')
    await sleep(2500)
    await late.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(1)
    await clickText(p, '清空历史')
    await clickText(p, '确认清空')
    await waitText(p, '还没有历史记录')
    await waitStorage(s, (snap) => trayItems(snap).length === 0)
    await p.close()
  })

  it('records a page still loading as soon as it has a title', async () => {
    const tab = await s.browser.newPage()
    await tab.goto('http://example.com/slow?title=Slow%20chapter&delay=8000', {waitUntil: 'domcontentloaded'})
    await sleep(3000)
    expect(await tab.evaluate(() => document.readyState)).not.toBe('complete')
    await tab.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(1)

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'Slow chapter')
    await p.close()
  })

  it('records a reload still loading, and the title a page settles on while loading', async () => {
    await waitStorage(s, (snap) => trayItems(snap).length === 0)
    const tab = await s.browser.newPage()
    // Recorded at once as "Loading", then retitled before it finishes: the look once loaded replaces it.
    await tab.goto('http://example.com/slow?title=Loading&later=Settled%20chapter&at=2500&delay=4000')
    await sleep(2500)
    await tab.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(2)
    // A reload brings no URL update, nor a new title here; closed before it finishes, it is still a visit.
    const reloaded = await s.browser.newPage()
    await reloaded.goto('http://example.com/slow?title=Reloaded&delay=4000')
    await sleep(2500)
    await reloaded.reload({waitUntil: 'domcontentloaded'})
    await sleep(3000)
    expect(await reloaded.evaluate(() => document.readyState)).not.toBe('complete')
    await reloaded.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(4)

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'Settled chapter')
    expect((await listItems(p)).join('\n')).not.toContain('Loading')
    await p.close()
  })

  it('settles a title taken while loading at the first look once loaded, even with no title then', async () => {
    await waitStorage(s, (snap) => trayItems(snap).length === 0)
    const tab = await s.browser.newPage()
    // Recorded as "Loading" at once, untitled once loaded, then a title the page sets later.
    await tab.goto('http://example.com/slow?title=Loading&later=&at=2500&delay=4000&then=%283%29%20Inbox&thenAt=7000')
    await sleep(9000)
    expect(await tab.title()).toBe('(3) Inbox')
    await sleep(2000)
    await tab.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(1)

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'Loading')
    expect((await listItems(p)).join('\n')).not.toContain('Inbox')
    await p.close()
  })

  it('records an untitled page that loads a frame later, though the tab shows loading again', async () => {
    await waitStorage(s, (snap) => trayItems(snap).length === 0)
    const tab = await s.browser.newPage()
    await tab.goto('http://example.com/framed?title=&src=%2Fstall%3Fdelay%3D8000&after=500')
    await sleep(3000)
    expect(await s.sw.evaluate(async () => (await chrome.tabs.query({url: 'http://example.com/framed*'}))[0]?.status)).toBe('loading')
    await tab.close()
    expect(trayItems(await storageSnapshot(s))).toHaveLength(1)
  })

  it("never leaves the extension's own pages in history", async () => {
    const urls = await historyUrls(s)
    expect(urls.filter((u) => u.startsWith('chrome-extension://'))).toEqual([])
  })

  it('schedules the incremental scan and records full scans', async () => {
    const alarms = await s.sw.evaluate(() => chrome.alarms.getAll())
    expect(alarms.map((a) => [a.name, a.periodInMinutes])).toEqual([['scan', 15]])
    const state = (await storageSnapshot(s)).state as {lastScanAt: number}
    expect(state.lastScanAt).toBeGreaterThan(0)
  })

  it('panic closes protected tabs and the popup, keeps others', async () => {
    for (const url of ['http://example.com/open', 'http://example.org/x?q=1', 'http://example.org/keep']) {
      const tab = await s.browser.newPage()
      await tab.goto(url)
    }
    await openPopup(s)
    // Same event the keyboard shortcut fires.
    await s.sw.evaluate(() => {
      ;(chrome.commands.onCommand as unknown as {dispatch: (c: string) => void}).dispatch('panic')
    })
    await sleep(1500)
    const open = (await s.browser.pages()).map((pg) => pg.url())
    expect(open).toContain('http://example.org/keep')
    expect(open).not.toContain('http://example.com/open')
    expect(open).not.toContain('http://example.org/x?q=1')
    expect(open.some((u) => u.startsWith('chrome-extension://'))).toBe(false)
  })
})
