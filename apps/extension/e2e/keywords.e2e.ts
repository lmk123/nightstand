import type {Page} from 'puppeteer-core'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, storageSnapshot, turnCoverOn, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {clearAndType, clickText, listItems, onboard, openSettings, showTab, sleep, submitUnlock, waitText} from './support/popup'
import {startTestServer} from './support/server'
import {cleanupTemp} from './support/temp'

// Settings → Title keywords: a page whose title contains one is protected
// like a protected site's pages, whatever its address — existing history
// moves into the vault when added, later visits are deleted (and kept in the
// vault's history) while locked, and with covering on the page is covered
// once its title shows up.

const COVER = ':root > dialog:modal'

async function waitCovered(page: Page, expected: boolean, timeout = 8000): Promise<void> {
  await page.waitForFunction((selector, expected) => (document.querySelector(selector) !== null) === expected, {timeout}, COVER, expected)
}

describe.skipIf(!hasChrome)('title keywords (Chrome)', () => {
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

  it('adding a keyword moves the history of pages titled with it into the vault, ignoring case and width', async () => {
    for (const url of [
      'http://example.com/a?title=My%20Diary%202026',
      `http://example.net/b?title=${encodeURIComponent('ＤＩＡＲＹ notes')}`,
      'http://example.org/keep?title=Other'
    ]) {
      await s.browser.newPage().then(async (tab) => {
        await tab.goto(url)
        // Let Chrome store the title with the visit.
        await sleep(300)
        await tab.close()
      })
    }
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await openSettings(p, '标题关键词')
    await waitText(p, '还没有标题关键词')
    await clickText(p, '添加关键词')
    await p.type('#keyword', 'd')
    await clickText(p, '保存')
    await waitText(p, '请至少输入 2 个字。')
    await clearAndType(p, '#keyword', 'Diary')
    await clickText(p, '保存')
    await waitText(p, '开始保护标题含这个词的网页')
    await waitText(p, '2 个网页的浏览记录')
    await clickText(p, '确认保存')
    await waitText(p, '请马上检查一下地址栏')
    await p.click('button[title="知道了"]')
    expect(await listItems(p)).toEqual([expect.stringContaining('diary')])
    expect(await historyUrls(s)).toEqual(['http://example.org/keep?title=Other'])

    // A keyword an active one already matches every title of is refused.
    await clickText(p, '添加关键词')
    await p.type('#keyword', 'my diary')
    await clickText(p, '保存')
    await waitText(p, '已经受保护：含这个词的标题都含有“diary”。')
    await clickText(p, '取消')

    // Stored hashed: the word itself is nowhere in plain text.
    expect(JSON.stringify(await storageSnapshot(s)).toLowerCase()).not.toContain('diary')

    await p.click('button[aria-label="返回"]')
    await p.click('button[aria-label="返回"]')
    await showTab(p, '历史')
    await waitText(p, 'My Diary 2026')
    expect((await listItems(p)).join('\n')).toContain('ＤＩＡＲＹ notes')
    await p.close()
  })

  it('while locked, deletes visits to pages titled with it (also titles set later) and keeps them for the vault', async () => {
    const tab = await s.browser.newPage()
    await tab.goto('http://example.net/c?title=A%20secret%20diary')
    await sleep(2500)
    await tab.goto('http://example.net/d?title=Nothing%20here')
    await sleep(2500)
    await tab.goto('http://example.net/late-title?title=diary%2C%20later&delay=1000')
    await sleep(3500)
    await tab.close()
    expect(await historyUrls(s)).toEqual([
      'http://example.net/d?title=Nothing%20here',
      'http://example.org/keep?title=Other'
    ])

    const p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await showTab(p, '历史')
    await waitText(p, 'A secret diary')
    const items = (await listItems(p)).join('\n')
    expect(items).toContain('diary, later')
    expect(items).not.toContain('Nothing here')
    await p.close()
  })

  it('with covering on, covers a page once its title contains a keyword', async () => {
    await turnCoverOn(s)
    const plain = await s.browser.newPage()
    await plain.goto('http://example.net/plain?title=Plain%20page')
    await sleep(1500)
    expect(await plain.evaluate((selector) => document.querySelector(selector) !== null, COVER)).toBe(false)

    const page = await s.browser.newPage()
    await page.goto('http://example.net/e?title=Diary%20of%20today')
    await waitCovered(page, true)
    expect(await page.title()).toBe('新标签页')

    // A title that arrives later covers the page then.
    const late = await s.browser.newPage()
    await late.goto('http://example.net/late-title?title=late%20diary&delay=1500')
    await sleep(500)
    expect(await late.evaluate((selector) => document.querySelector(selector) !== null, COVER)).toBe(false)
    await waitCovered(late, true)
    for (const t of [plain, page, late]) await t.close()
  })
})
