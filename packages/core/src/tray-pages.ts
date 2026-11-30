import {trayItemId, type TrayItem} from './crypto/tray.ts'

/**
 * How the tray (see `crypto/tray.ts`) is laid out in storage: in pages of at
 * most `TRAY_PAGE_SIZE` records, each under its own key, plus a list of the
 * page numbers, oldest first. Adding a record writes only the last page (and
 * the list when a page is started or dropped). Every storage write is handed,
 * old and new value, to every `storage.onChanged` listener, the page script
 * in every open tab included: one array rewritten whole would cost each tab
 * up to a megabyte per protected page load.
 */

/** Records per page (a record is under 1 KB). */
export const TRAY_PAGE_SIZE = 25

/**
 * Most pages kept. Past it the oldest page goes: a vault left locked for very
 * long loses its earliest visits rather than growing storage without bound.
 */
export const TRAY_MAX_PAGES = 80

export interface TrayPage {
  n: number
  items: TrayItem[]
}

/** What to write: the new page list (null: unchanged), pages to write, page numbers to remove. */
export interface TrayWrite {
  pages: number[] | null
  set: TrayPage[]
  remove: number[]
}

/** The stored page list: non-negative integers, each once, in order (anything else is dropped). */
export function parseTrayPages(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  return raw.filter((n): n is number => {
    if (!Number.isSafeInteger(n) || (n as number) < 0 || seen.has(n as number)) return false
    seen.add(n as number)
    return true
  })
}

/** Adds `item` after the last page `last` (the items stored under `pages`' last number). */
export function planTrayAppend(pages: readonly number[], last: readonly TrayItem[], item: TrayItem): TrayWrite {
  const lastN = pages.at(-1)
  if (lastN !== undefined && last.length < TRAY_PAGE_SIZE) {
    return {pages: null, set: [{n: lastN, items: [...last, item]}], remove: []}
  }
  const n = lastN === undefined ? 0 : Math.max(...pages) + 1
  const next = [...pages, n]
  const remove = next.length > TRAY_MAX_PAGES ? next.splice(0, next.length - TRAY_MAX_PAGES) : []
  return {pages: next, set: [{n, items: [item]}], remove}
}

/** Drops the records whose `trayItemId` is in `ids`; a page left empty goes. */
export function planTrayDrop(pages: readonly TrayPage[], ids: ReadonlySet<string>): TrayWrite {
  const kept: number[] = []
  const set: TrayPage[] = []
  const remove: number[] = []
  for (const page of pages) {
    const rest = page.items.filter((item) => !ids.has(trayItemId(item)))
    if (rest.length === 0) {
      remove.push(page.n)
      continue
    }
    kept.push(page.n)
    if (rest.length !== page.items.length) set.push({n: page.n, items: rest})
  }
  return {pages: remove.length > 0 ? kept : null, set, remove}
}
