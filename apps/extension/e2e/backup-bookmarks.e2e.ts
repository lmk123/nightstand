import {copyFileSync, readdirSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {afterAll, describe, expect, it} from 'vitest'
import {historyUrls, launchChrome, openPopup, type ChromeSession} from './support/chrome'
import {hasChrome} from './support/env'
import {
  addBookmark,
  clearAndType,
  clickText,
  listItems,
  onboard,
  showTab,
  openSettings,
  recoveryCodeOnScreen,
  scrollsSideways,
  sleep,
  submitUnlock,
  waitText
} from './support/popup'
import {cleanupTemp, tempDir} from './support/temp'

describe.skipIf(!hasChrome)('backup, passphrase management, bookmarks (Chrome)', () => {
  const sessions: ChromeSession[] = []
  let backupFile = ''

  async function start() {
    const s = await launchChrome()
    sessions.push(s)
    return s
  }

  afterAll(async () => {
    for (const s of sessions) await s.browser.close()
    cleanupTemp()
  })

  it('exports an encrypted backup and a plaintext list (after a warning)', async () => {
    const s = await start()
    const p = await openPopup(s)
    await onboard(p, 'notes')
    await addBookmark(p, 'example.com')
    await addBookmark(p, 'https://example.org/p?q=1', 'exact')
    await openSettings(p, '备份与恢复')
    await clickText(p, '导出备份')
    await sleep(1000)
    const [name] = readdirSync(s.downloads)
    expect(name).toMatch(/^nightstand-\d{8}\.nightstand$/)
    backupFile = join(s.downloads, name ?? '')
    const text = readFileSync(backupFile, 'utf8')
    expect(JSON.parse(text).format).toBe('nightstand-backup')
    expect(text).not.toContain('example')

    await clickText(p, '导出未加密的列表…')
    await waitText(p, '导出的文件没有加密')
    await clickText(p, '我了解，仍然导出')
    await sleep(800)
    expect(readdirSync(s.downloads).some((f) => f.startsWith('nightstand-plaintext-'))).toBe(true)
    await p.close()
  })

  it('changes the passphrase and rotates the recovery code', async () => {
    const s = sessions[0]!
    let p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(true)
    await openSettings(p, '修改口令')
    await p.type('#np1', 'harbor')
    await p.type('#np2', 'harbor')
    await clickText(p, '保存')
    await waitText(p, '快速收起快捷键')
    await clickText(p, '重新生成恢复码')
    await clickText(p, '生成新的恢复码')
    await waitText(p, '只显示这一次')
    const newCode = await recoveryCodeOnScreen(p)
    await p.click('[data-slot=checkbox]')
    await clickText(p, '完成')
    await p.close()

    p = await openPopup(s)
    expect(await submitUnlock(p, 'notes')).toBe(false)
    await sleep(1100)
    expect(await submitUnlock(p, 'harbor')).toBe(true)
    await p.close()
    p = await openPopup(s)
    await submitUnlock(p, newCode)
    await waitText(p, '设置新口令')
    await p.close()
  })

  it('imports the backup into another profile, merging duplicates', async () => {
    const s = await start()
    const p = await openPopup(s)
    await onboard(p, 'other')
    await addBookmark(p, 'example.net')
    await addBookmark(p, 'www.example.com/dup')
    await openSettings(p, '备份与恢复')
    // A long file name is truncated instead of widening the view (issue #15).
    const longName = join(tempDir('backup'), `nightstand-${'a-very-long-file-name-'.repeat(4)}20261108.nightstand`)
    copyFileSync(backupFile, longName)
    const [chooser] = await Promise.all([p.waitForFileChooser(), clickText(p, '选择备份文件')])
    await chooser.accept([longName])
    await waitText(p, '备份的口令或恢复码')
    const nameTruncated = await p.evaluate(() => {
      const name = document.querySelector('input[type=file] ~ span')
      return name ? name.scrollWidth > name.clientWidth : null
    })
    expect.soft(nameTruncated).toBe(true)
    expect.soft(await scrollsSideways(p)).toBe(false)
    await p.type('#secret', 'wrong')
    await clickText(p, '导入')
    await waitText(p, '口令或恢复码不正确')
    await clearAndType(p, '#secret', 'notes')
    await clickText(p, '导入')
    // example.com is protected here already (by www.example.com/dup), so only the exact example.org rule is new.
    await waitText(p, '导入完成：书签新增 2 个、更新 0 个，网站新增 1 个，历史新增 0 条。')
    await p.close()

    const q = await openPopup(s)
    expect(await submitUnlock(q, 'other')).toBe(true)
    expect(await listItems(q)).toHaveLength(4)
    await q.close()
  })

  it('tells how much history and how many bookmarks a save moves out of the browser, then moves them into the vault', async () => {
    const s = sessions[1]!
    await s.sw.evaluate(async () => {
      await chrome.bookmarks.create({parentId: '1', title: 'A', url: 'https://www.example.org/a'})
      await chrome.bookmarks.create({parentId: '1', title: 'B', url: 'https://blog.example.org/b'})
      await chrome.bookmarks.create({parentId: '1', title: 'Evil', url: 'https://evil-example.org/'})
      for (const url of ['https://www.example.org/a', 'https://blog.example.org/c', 'https://evil-example.org/x']) {
        await chrome.history.addUrl({url})
      }
    })
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'other')).toBe(true)
    await clickText(p, '手动添加')
    await p.type('#url', 'example.org')
    await clickText(p, '保存')
    await waitText(p, '2 个网页的浏览记录')
    await waitText(p, '2 个书签')
    await clickText(p, '确认保存')
    await waitText(p, '添加当前页')
    const left = await s.sw.evaluate(async () =>
      (await chrome.bookmarks.search({})).flatMap((b) => (b.url ? [b.url] : []))
    )
    expect(left).toEqual(['https://evil-example.org/'])
    const history = await historyUrls(s)
    expect(history).toContain('https://evil-example.org/x')
    expect(history.filter((u) => /\/\/(www\.|blog\.)?example\.org\//.test(u))).toEqual([])
    // Kept in the vault instead: the bookmarks, and the pages (untitled ones show a neutral name).
    expect(await listItems(p)).toEqual(expect.arrayContaining(['AA', 'BB']))
    await showTab(p, '历史')
    expect(await listItems(p)).toEqual(['未未命名', '未未命名'].map(() => expect.stringContaining('未命名')))
    await p.close()
  })

  it('imports a bookmark folder, deletes the originals and purges their history', async () => {
    const s = sessions[1]!
    await s.sw.evaluate(async () => {
      const folder = await chrome.bookmarks.create({parentId: '1', title: 'Reading'})
      await chrome.bookmarks.create({parentId: folder.id, title: 'Alpha', url: 'https://alpha.example/'})
      await chrome.bookmarks.create({parentId: folder.id, title: 'Beta', url: 'https://beta.example/x'})
      await chrome.bookmarks.create({parentId: '1', title: 'https://keep.example/' + 'a-long-path-segment/'.repeat(8), url: 'https://keep.example/'})
      await chrome.history.addUrl({url: 'https://alpha.example/old'})
    })
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'other')).toBe(true)
    await openSettings(p, '从浏览器书签导入')
    await waitText(p, 'Reading')
    // A long unbroken title (a URL used as the title) is truncated instead of widening the list.
    expect.soft(await scrollsSideways(p)).toBe(false)
    const rows = await p.$$('ul li label')
    const titles = await Promise.all(rows.map((r) => r.evaluate((el) => el.textContent)))
    await rows[titles.findIndex((t) => t?.startsWith('Reading'))]?.click()
    await clickText(p, '导入所选（2）')
    await waitText(p, '已导入 2 个书签')
    const left = await s.sw.evaluate(async () =>
      (await chrome.bookmarks.search({})).flatMap((b) => (b.url ? [b.url] : []))
    )
    expect(left.sort()).toEqual(['https://evil-example.org/', 'https://keep.example/'])
    expect(await historyUrls(s)).not.toContain('https://alpha.example/old')
    await p.close()
  })

  it('says when a bookmark is on a paused site, and keeps the original', async () => {
    const s = sessions[1]!
    const p = await openPopup(s)
    expect(await submitUnlock(p, 'other')).toBe(true)
    const rows = await p.$$('ul li')
    const texts = await Promise.all(rows.map((r) => r.evaluate((el) => el.textContent ?? '')))
    const alpha = rows[texts.findIndex((t) => t.includes('Alpha'))]!
    await (await alpha.$('button[aria-label^="暂停"]'))!.click()
    await waitText(p, '已暂停')
    await s.sw.evaluate(() => chrome.bookmarks.create({parentId: '1', title: 'Alpha again', url: 'https://alpha.example/again'}))
    await openSettings(p, '从浏览器书签导入')
    await waitText(p, 'Alpha again')
    const labels = await p.$$('ul li label')
    const titles = await Promise.all(labels.map((r) => r.evaluate((el) => el.textContent)))
    await labels[titles.findIndex((t) => t?.startsWith('Alpha again'))]?.click()
    await clickText(p, '导入所选（1）')
    await waitText(p, '已导入 1 个书签')
    await waitText(p, '其中 1 个所在的网站处于暂停保护状态')
    // "Remove originals" is on by default, but this bookmark's site is paused: it stays.
    const kept = await s.sw.evaluate(() => chrome.bookmarks.search({url: 'https://alpha.example/again'}).then((r) => r.length))
    expect(kept).toBe(1)
    await p.close()
  })
})
