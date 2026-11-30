import type {ElementHandle, Page} from 'puppeteer-core'

// Helpers that act on the popup by its visible (zh_CN) text, like a user would.

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Clicks the button with this exact label. Retries while React is still
 * re-rendering (a button found a moment ago may be detached when clicked).
 */
export async function clickText(page: Page, text: string): Promise<void> {
  const deadline = Date.now() + 5000
  let lastError: unknown
  while (Date.now() < deadline) {
    for (const button of await page.$$('button')) {
      const label = await button.evaluate((el) => el.textContent?.trim()).catch(() => undefined)
      if (label !== text) continue
      try {
        // Puppeteer only scrolls the window: a button below the edge of a
        // scrolling view body (inside the 600px-high page) would be clicked
        // where it is hidden, so bring it into view within its scroller first.
        await button.evaluate((el) => el.scrollIntoView({block: 'nearest'}))
        await button.click()
        return
      } catch (error) {
        lastError = error
      }
    }
    await sleep(100)
  }
  throw new Error(`button "${text}" not clickable: ${String(lastError ?? 'not found')}`)
}

export async function waitText(page: Page, text: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction((text) => document.body.textContent?.includes(text), {timeout}, text)
}

export function hasText(page: Page, text: string): Promise<boolean> {
  return page.evaluate((text) => document.body.textContent?.includes(text) ?? false, text)
}

export async function clearAndType(page: Page, selector: string, text: string): Promise<void> {
  await page.click(selector, {count: 3})
  await page.keyboard.press('Backspace')
  await page.type(selector, text)
}

/** Waits until every site tile has its icon or letter (Quick Links look icons up as they render). */
export async function waitIcons(page: Page): Promise<void> {
  await page.waitForFunction(() => !document.querySelector('ul li [aria-busy="true"]'))
}

/** The `src` of each list row's site icon, null for a letter tile. */
export async function rowIcons(page: Page): Promise<(string | null)[]> {
  await waitIcons(page)
  return page.$$eval('ul li', (items) => items.map((li) => li.querySelector('img')?.getAttribute('src') ?? null))
}

/**
 * Whether the view spills sideways — what a long unbroken string (file name,
 * URL title) does when it widens a layout past the 360px popup instead of
 * being truncated: either content escapes the 360px body itself (the page is
 * a wider tab here, so the document would not scroll), or a scrolling area
 * inside the view also scrolls sideways.
 */
export function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    if (document.body.scrollWidth > document.body.clientWidth) return true
    return [...document.body.querySelectorAll('*')].some((el) => {
      if (el.scrollWidth <= el.clientWidth) return false
      const {overflowX} = getComputedStyle(el)
      return overflowX === 'auto' || overflowX === 'scroll'
    })
  })
}

export function listItems(page: Page): Promise<string[]> {
  return page.$$eval('ul li', (items) => items.map((li) => li.textContent ?? ''))
}

export async function recoveryCodeOnScreen(page: Page): Promise<string> {
  const groups = await page.$$eval('code span', (spans) => spans.map((s) => s.textContent ?? ''))
  return groups.join('-')
}

/** Runs onboarding to the end and returns the recovery code that was shown. */
export async function onboard(page: Page, passphrase: string): Promise<string> {
  await clickText(page, '开始设置')
  await page.type('#pass', passphrase)
  await page.type('#pass2', passphrase)
  await clickText(page, '下一步')
  await waitText(page, '保存恢复码')
  const code = await recoveryCodeOnScreen(page)
  await page.click('[data-slot=checkbox]')
  await clickText(page, '下一步')
  await clickText(page, '完成')
  await waitText(page, '添加当前页')
  return code
}

/**
 * Adds a bookmark through the form. `mode`: the scope picked for its site,
 * which no rule covers yet; `null` when one already does (the form then asks
 * nothing and shows no notice). `notice: false` when the save notice was
 * turned off.
 */
export async function addBookmark(
  page: Page,
  url: string,
  mode: 'site' | 'exact' | null = 'site',
  {notice = true}: {notice?: boolean} = {}
): Promise<void> {
  await clickText(page, '手动添加')
  await page.type('#url', url)
  if (mode === 'exact') {
    await page.waitForSelector('[data-slot=radio-group-item]')
    const radios = await page.$$('[data-slot=radio-group-item]')
    await radios[1]?.click()
  }
  await clickText(page, '保存')
  if (mode !== null && notice) await clickText(page, '确认保存')
  await waitText(page, '添加当前页')
}

/**
 * Adds a protected site in Settings → Protected sites (opened from the vault
 * list when not there yet) and stays on that view. `notice: false` when the
 * save notice was turned off.
 */
export async function addSite(
  page: Page,
  input: string,
  mode: 'site' | 'exact' = 'site',
  {notice = true}: {notice?: boolean} = {}
): Promise<void> {
  if (!(await hasText(page, '添加网站'))) await openSettings(page, '受保护的网站')
  await clickText(page, '添加网站')
  await page.type('#rule', input)
  if (mode === 'exact') {
    const radios = await page.$$('[data-slot=radio-group-item]')
    await radios[1]?.click()
  }
  await clickText(page, '保存')
  if (notice) await clickText(page, '确认保存')
  await waitText(page, '添加网站')
}

/** Switches the vault list to the bookmarks or the history tab. */
export async function showTab(page: Page, tab: '书签' | '历史'): Promise<void> {
  await page.waitForSelector('[role=radiogroup] [role=radio]')
  for (const button of await page.$$('[role=radiogroup] [role=radio]')) {
    if ((await button.evaluate((el) => el.textContent?.trim())) === tab) await button.click()
  }
  await page.waitForFunction(
    (tab) =>
      [...document.querySelectorAll('[role=radiogroup] [role=radio]')].some(
        (el) => el.textContent?.trim() === tab && el.getAttribute('aria-checked') === 'true'
      ),
    {},
    tab
  )
}

/** Types into the decoy filter box (or classic lock screen), presses Enter, reports whether it unlocked. */
export async function submitUnlock(page: Page, secret: string, settleMs = 1200): Promise<boolean> {
  await clearAndType(page, 'input', secret)
  await page.keyboard.press('Enter')
  await sleep(settleMs)
  return hasText(page, '添加当前页')
}

export async function openSettings(page: Page, link?: string): Promise<void> {
  await page.click('button[aria-label="设置"]')
  if (link) await clickText(page, link)
}

/**
 * Whether the settings switch in the row that mentions `text` is on (each
 * row is a <label> holding its switch). Found by text, not by position: the
 * cover section above renders only once the preferences are read, which
 * shifts every index.
 */
export async function switchOn(page: Page, text: string): Promise<boolean> {
  await page.waitForFunction(
    (text) => [...document.querySelectorAll('label')].some((row) => row.textContent?.includes(text) && row.querySelector('[data-slot=switch]')),
    {},
    text
  )
  return page.evaluate(
    (text) =>
      [...document.querySelectorAll('label')]
        .find((row) => row.textContent?.includes(text))
        ?.querySelector('[data-slot=switch]')
        ?.getAttribute('aria-checked') === 'true',
    text
  )
}

/**
 * Clicks the switch in the row that mentions `text` and waits until it reads
 * `on`. A real mouse click: the cover switch asks for a permission, which
 * needs a user gesture.
 */
export async function setSwitch(page: Page, text: string, on: boolean): Promise<void> {
  await switchOn(page, text)
  const toggle = await page.evaluateHandle(
    (text) =>
      [...document.querySelectorAll('label')]
        .find((row) => row.textContent?.includes(text))
        ?.querySelector<HTMLElement>('[data-slot=switch]') ?? null,
    text
  )
  const element = toggle.asElement() as ElementHandle<HTMLElement> | null
  if (!element) throw new Error(`no switch next to "${text}"`)
  await element.click()
  await toggle.dispose()
  await page.waitForFunction(
    (text, on) =>
      [...document.querySelectorAll('label')]
        .find((row) => row.textContent?.includes(text))
        ?.querySelector('[data-slot=switch]')
        ?.getAttribute('aria-checked') === String(on),
    {},
    text,
    on
  )
}
