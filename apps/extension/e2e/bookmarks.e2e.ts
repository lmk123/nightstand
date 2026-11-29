import type {Page} from 'puppeteer-core'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {addEntry, clearAndType, clickText, hasText, listItems, onboard, submitUnlock, waitText} from './support/popup'
import {startTestServer} from './support/server'
import {cleanupTemp} from './support/temp'

// A page of a site already in the list is saved into that entry (new main URL
// or bookmark), not refused as a duplicate.

/** Selects the list row whose text contains `text` (a click only selects). */
async function selectRow(page: Page, text: string): Promise<void> {
  await page.waitForFunction((text) => [...document.querySelectorAll('ul li')].some((li) => li.textContent?.includes(text)), {}, text)
  await page.evaluate((text) => {
    const li = [...document.querySelectorAll('ul li')].find((el) => el.textContent?.includes(text))
    li?.querySelector('button')?.click()
  }, text)
}

function selectedRow(page: Page): Promise<string | null> {
  return page.evaluate(() => document.querySelector('ul li[aria-current="true"]')?.textContent ?? null)
}

describe.skipIf(!hasChrome)('bookmarks (Chrome)', () => {
  let s: ChromeSession
  let server: Awaited<ReturnType<typeof startTestServer>>
  let p: Page

  beforeAll(async () => {
    server = await startTestServer()
    s = await launchChrome({serverPort: server.port})
    p = await openPopup(s)
    await onboard(p, 'notes')
  })
  afterAll(async () => {
    await s?.browser.close()
    await server?.close()
    cleanupTemp()
  })

  it('a page of a saved site replaces its main URL by default, or is added as a bookmark', async () => {
    await clickText(p, '手动添加')
    await p.type('#url', 'http://example.com/')
    await p.type('#title', 'Novel')
    await clickText(p, '保存')
    await clickText(p, '确认保存')
    await waitText(p, '添加当前页')
    await p.click('button[title="知道了"]')

    await clickText(p, '手动添加')
    await p.type('#url', 'http://example.com/book/5')
    await waitText(p, '这个网址已在“Novel”的范围内。')
    // Only the choice of how: no match mode or extra hosts for an existing entry.
    expect(await hasText(p, '附加域名')).toBe(false)
    await clickText(p, '保存')
    // What it protects is unchanged: no notice, no address-bar check.
    await waitText(p, '添加当前页')
    expect(await hasText(p, '请马上检查一下地址栏')).toBe(false)
    expect(await listItems(p)).toEqual(['NNovel'])
    await p.click('button[title="编辑"]')
    expect(await p.$eval('#url', (el) => (el as HTMLInputElement).value)).toBe('http://example.com/book/5')
    await clickText(p, '取消')

    await clickText(p, '手动添加')
    await p.type('#url', 'http://example.com/book/9')
    await (await p.$$('[data-slot=radio-group-item]'))[1]!.click()
    await p.type('#title', 'Chapter 9')
    await clickText(p, '保存')
    await waitText(p, '添加当前页')
    // Bookmarks show only under the selected entry.
    expect(await hasText(p, 'Chapter 9')).toBe(false)
    await selectRow(p, 'Novel')
    await waitText(p, 'Chapter 9')
    expect(await hasText(p, 'example.com')).toBe(false)
  })

  it('search finds a bookmark and selects it', async () => {
    await p.type('input[aria-label="搜索…"]', 'chapter')
    await p.waitForFunction(() => document.querySelector('ul li[aria-current="true"]')?.textContent?.includes('Chapter 9'))
    await p.click('input[aria-label="搜索…"]', {count: 3})
    await p.keyboard.press('Backspace')
    expect(await selectedRow(p)).toBeNull()
  })

  it('a bookmark opens after selecting it, and its visit is cleaned', async () => {
    await selectRow(p, 'Novel')
    await selectRow(p, 'Chapter 9')
    expect(await selectedRow(p)).toContain('Chapter 9')
    const opened = s.browser.waitForTarget((t) => t.url() === 'http://example.com/book/9')
    await clickText(p, '打开')
    const page = await (await opened).page()
    await page?.waitForNetworkIdle()
    await page?.close()
    expect((await historyUrls(s, 1500)).filter((url) => url.includes('example.com'))).toEqual([])
  })

  it('an edit renames or deletes bookmarks and may not leave one out of scope', async () => {
    await p.close().catch(() => undefined)
    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await selectRow(p, 'Novel')
    await p.click('button[title="编辑"]')
    await waitText(p, '书签（1）')
    await clearAndType(p, '#url', 'example.org')
    await clickText(p, '保存')
    await waitText(p, '有 1 个书签不在这个链接的范围内')
    // Its own domain as an extra host is refused instead of silently dropped.
    await clickText(p, '附加域名（0）')
    await p.type('#extra-hosts', 'https://example.org/page')
    await clickText(p, '保存')
    await waitText(p, 'example.org 就是这个链接自己的域名')
    await clearAndType(p, '#extra-hosts', ' ')
    await p.click('button[title="删除书签"]')
    await waitText(p, '书签（0）')
    await clickText(p, '保存')
    await clickText(p, '确认保存')
    await waitText(p, '添加当前页')
    await selectRow(p, 'Novel')
    expect(await hasText(p, 'Chapter 9')).toBe(false)
    await p.close()
  })

  it('adds other sites, or a page of a saved one when asked to, as new entries', async () => {
    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await addEntry(p, 'example.net')
    expect((await listItems(p)).length).toBe(2)
    // "单独建一个链接": e.g. one account of a saved site, to pause on its own.
    await addEntry(p, 'example.org/account', 'exact')
    expect((await listItems(p)).length).toBe(3)
    await p.close()
  })
})
