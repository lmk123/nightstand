import {CoreError} from './errors.ts'
import {isFiniteNumber, isRecord} from './guards.ts'
import {addressKey, combineBookmarks, type Bookmark} from './bookmarks.ts'
import {historyAsVisits, mergeVisits, pruneHistory} from './history.ts'
import type {VaultData} from './model.ts'
import {newlyProtectedRules, normalizeRules, ruleKey, type Rule} from './rules.ts'
import {newlyProtectedKeywords, normalizeKeywords, type KeywordRule} from './keywords.ts'
import {migrateStoredVault, type StoredVault} from './storage-format.ts'
import {openVault, unlockWithPassphrase, unlockWithRecoveryCode} from './crypto/envelope.ts'
import {looksLikeRecoveryCode} from './crypto/recovery-code.ts'

/**
 * `.nightstand` backup files: JSON holding only ciphertext and metadata (the
 * stored vault as is), so a backup opens with the passphrase or the recovery
 * code that were current when it was exported.
 */
export const BACKUP_FORMAT = 'nightstand-backup'
export const BACKUP_VERSION = 1
export const BACKUP_EXTENSION = '.nightstand'

export interface BackupFileV1 {
  format: typeof BACKUP_FORMAT
  version: 1
  createdAt: number
  vault: StoredVault
}

export type BackupFile = BackupFileV1

export function createBackup(stored: StoredVault, now: number): BackupFile {
  return {format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now, vault: stored}
}

export function serializeBackup(backup: BackupFile): string {
  return `${JSON.stringify(backup, null, 2)}\n`
}

/** Parses and upgrades a backup file. Throws `backup-invalid` or `unsupported-version`. */
export function parseBackup(text: string): BackupFile {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new CoreError('backup-invalid', 'not JSON')
  }
  if (!isRecord(raw) || raw.format !== BACKUP_FORMAT) {
    throw new CoreError('backup-invalid', 'not a Nightstand backup')
  }
  switch (raw.version) {
    case 1: {
      if (!isFiniteNumber(raw.createdAt)) throw new CoreError('backup-invalid', 'bad createdAt')
      let vault: StoredVault
      try {
        vault = migrateStoredVault(raw.vault)
      } catch (error) {
        if (error instanceof CoreError && error.code === 'unsupported-version') throw error
        throw new CoreError('backup-invalid', 'bad vault')
      }
      return {format: BACKUP_FORMAT, version: 1, createdAt: raw.createdAt, vault}
    }
    default:
      throw new CoreError('unsupported-version', `backup version ${String(raw.version)}`)
  }
}

/**
 * Decrypts a backup with a passphrase or a recovery code. Returns null when
 * the secret is wrong; throws for a damaged file.
 */
export async function openBackup(backup: BackupFile, secret: string): Promise<VaultData | null> {
  const tryRecoveryFirst = looksLikeRecoveryCode(secret)
  let dek = tryRecoveryFirst ? await unlockWithRecoveryCode(backup.vault, secret) : null
  dek ??= await unlockWithPassphrase(backup.vault, secret)
  if (!dek) return null
  return openVault(backup.vault, dek)
}

export interface MergeResult {
  data: VaultData
  /** Bookmarks added, and current ones a newer imported copy updated. */
  bookmarks: {added: number; updated: number}
  /** Rules that weren't in the vault (paused ones included). */
  rules: {added: number}
  /** Title keyword rules that weren't in the vault (paused ones included). */
  keywords: {added: number}
  /** History addresses that weren't in the vault. */
  history: {added: number}
  /** The active rules that protect something nothing protected before: to clean now. */
  newlyProtected: Rule[]
  /** The same for title keyword rules. */
  newlyProtectedKeywords: KeywordRule[]
}

function sameBookmark(a: Bookmark, b: Bookmark): boolean {
  return (
    a.id === b.id &&
    a.url === b.url &&
    a.title === b.title &&
    a.createdAt === b.createdAt &&
    a.openCount === b.openCount &&
    a.lastOpenedAt === b.lastOpenedAt &&
    a.icon === b.icon
  )
}

/**
 * Merges an imported vault into the current one. The current vault's
 * settings and tray key stay.
 *
 * - Rules: the union by scope. A rule in both stays paused only if both
 *   copies are (a merge never drops protection); a new one keeps its pause.
 *   Then `normalizeRules`.
 * - Title keyword rules: the same, by keyword, then `normalizeKeywords`.
 * - Bookmarks: duplicates are matched by address; the more recently used
 *   copy gives title and icon (see `combineBookmarks`), the current id stays.
 *   New ones are appended in their original order.
 * - History: merged per address and pruned (see `mergeVisits`).
 */
export function mergeVault(current: VaultData, incoming: VaultData, now: number): MergeResult {
  const ruleIndex = new Map(current.rules.map((r, i) => [ruleKey(r), i]))
  const rules = [...current.rules]
  for (const rule of incoming.rules) {
    const at = ruleIndex.get(ruleKey(rule))
    if (at === undefined) {
      ruleIndex.set(ruleKey(rule), rules.length)
      rules.push(rule)
      continue
    }
    const existing = rules[at]!
    if (existing.paused && !rule.paused) {
      const resumed = {...existing}
      delete resumed.paused
      rules[at] = resumed
    }
  }
  const mergedRules = normalizeRules(rules)
  // Counted after `normalizeRules`: an imported rule an active one already covers isn't kept.
  const addedRules = mergedRules.filter((r) => !current.rules.some((c) => ruleKey(c) === ruleKey(r))).length

  const keywordIndex = new Map(current.keywords.map((k, i) => [k.keyword, i]))
  const keywords = [...current.keywords]
  for (const rule of incoming.keywords) {
    const at = keywordIndex.get(rule.keyword)
    if (at === undefined) {
      keywordIndex.set(rule.keyword, keywords.length)
      keywords.push(rule)
      continue
    }
    const existing = keywords[at]!
    if (existing.paused && !rule.paused) {
      const resumed = {...existing}
      delete resumed.paused
      keywords[at] = resumed
    }
  }
  const mergedKeywords = normalizeKeywords(keywords)
  const addedKeywords = mergedKeywords.filter((k) => !current.keywords.some((c) => c.keyword === k.keyword)).length

  const bookmarks = [...current.bookmarks]
  const bookmarkIndex = new Map<string, number>()
  bookmarks.forEach((b, i) => {
    const key = addressKey(b.url)
    if (!bookmarkIndex.has(key)) bookmarkIndex.set(key, i)
  })
  const usedIds = new Set(bookmarks.map((b) => b.id))
  let added = 0
  let updated = 0
  for (const bookmark of incoming.bookmarks) {
    const key = addressKey(bookmark.url)
    const at = bookmarkIndex.get(key)
    if (at === undefined) {
      const id = usedIds.has(bookmark.id) ? crypto.randomUUID() : bookmark.id
      usedIds.add(id)
      bookmarkIndex.set(key, bookmarks.length)
      bookmarks.push({...bookmark, id})
      added++
      continue
    }
    const existing = bookmarks[at]!
    const combined = combineBookmarks(existing, bookmark)
    if (!sameBookmark(combined, existing)) {
      bookmarks[at] = combined
      updated++
    }
  }

  const known = new Set(current.history.map((h) => addressKey(h.url)))
  const history = pruneHistory(mergeVisits(current.history, historyAsVisits(incoming.history)), now)
  const addedHistory = history.filter((h) => !known.has(addressKey(h.url))).length

  return {
    data: {...current, rules: mergedRules, keywords: mergedKeywords, bookmarks, history},
    bookmarks: {added, updated},
    rules: {added: addedRules},
    keywords: {added: addedKeywords},
    history: {added: addedHistory},
    newlyProtected: newlyProtectedRules(current.rules, mergedRules),
    newlyProtectedKeywords: newlyProtectedKeywords(current.keywords, mergedKeywords)
  }
}

/**
 * Unencrypted export: the rules, title keyword rules and bookmarks. The UI must show a prominent
 * warning before offering this. History and the tray key are left out, and
 * so are icons: kilobytes of base64 per bookmark that a person reading the
 * file has no use for.
 */
export function toPlaintextExport(data: VaultData, now: number): string {
  const bookmarks = data.bookmarks.map((bookmark) => {
    const copy = {...bookmark}
    delete copy.icon
    return copy
  })
  return `${JSON.stringify(
    {format: 'nightstand-plaintext', version: 3, exportedAt: now, rules: data.rules, keywords: data.keywords, bookmarks},
    null,
    2
  )}\n`
}
