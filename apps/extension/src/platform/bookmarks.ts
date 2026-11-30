import {ruleCoversUrl, type Rule} from '@nightstand/core'

/**
 * Browser bookmarks pointing at anything these rules cover. They would keep
 * showing up in address-bar suggestions, so protecting a site moves them into
 * the vault and deletes them. Bookmarks set by policy (`unmodifiable`) are
 * left out: nothing can delete them.
 */
export async function findBookmarksFor(rules: readonly Rule[]): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  if (rules.length === 0) return []
  const tree = await chrome.bookmarks.getTree()
  const found: chrome.bookmarks.BookmarkTreeNode[] = []
  const walk = (nodes: chrome.bookmarks.BookmarkTreeNode[]) => {
    for (const node of nodes) {
      const url = node.url
      if (url && !node.unmodifiable && rules.some((rule) => ruleCoversUrl(rule, url))) found.push(node)
      if (node.children) walk(node.children)
    }
  }
  walk(tree)
  return found
}

/**
 * Deletes each bookmark on its own, so one that can't go (set by policy, or
 * already deleted elsewhere) doesn't keep the rest. Returns how many went.
 */
export async function removeBookmarks(ids: readonly string[]): Promise<number> {
  let removed = 0
  for (const id of ids) {
    try {
      await chrome.bookmarks.remove(id)
      removed++
    } catch (error) {
      console.error(error)
    }
  }
  return removed
}

export interface BookmarkRow {
  id: string
  title: string
  /** Undefined for folders. */
  url?: string
  depth: number
  /** Ids of every http(s) bookmark at or below this row. */
  urlIds: string[]
}

/**
 * The bookmark tree flattened for a checkbox list: folders (that contain at
 * least one web bookmark) and web bookmarks, in tree order.
 */
export async function bookmarkRows(isWebUrl: (url: string) => boolean): Promise<BookmarkRow[]> {
  const [root] = await chrome.bookmarks.getTree()
  const rows: BookmarkRow[] = []
  const visit = (node: chrome.bookmarks.BookmarkTreeNode, depth: number): string[] => {
    if (node.url) {
      if (!isWebUrl(node.url)) return []
      rows.push({id: node.id, title: node.title, url: node.url, depth, urlIds: [node.id]})
      return [node.id]
    }
    const index = rows.length
    const ids = (node.children ?? []).flatMap((child) => visit(child, depth + 1))
    if (ids.length) rows.splice(index, 0, {id: node.id, title: node.title, depth, urlIds: ids})
    return ids
  }
  for (const child of root?.children ?? []) visit(child, 0)
  return rows
}
