import {
  addressKey,
  buildMatchTable,
  generateTrayKey,
  looksLikeRecoveryCode,
  makeStamp,
  mergeTrayRecords,
  newMatchSalt,
  openTrayItems,
  openVault,
  pruneHistory,
  sameMatchTable,
  sealVault,
  setBookmarkIcons,
  trayItemId,
  trayPublicKey,
  unlockWithPassphrase,
  unlockWithRecoveryCode,
  type MatchTable,
  type StoredVault,
  type TrayVisit,
  type VaultData
} from '@nightstand/core'
import {findMissingIcons} from '@/platform/favicon'
import {sendToBackground} from '@/platform/messages'
import {loadIndex, loadStamp, loadTray, saveIndex, saveShelfAndIndex, saveStamp} from '@/platform/storage'

/**
 * An unlocked vault. Lives only in the popup's memory: closing the popup
 * destroys it, which is the lock. Never pass `dek` to storage or messaging.
 */
export interface Session {
  stored: StoredVault
  dek: CryptoKey
  data: VaultData
  /** Match-table salt, kept stable across rebuilds. */
  salt: string
  /** The match table as stored (null: none, or unreadable), to skip writes that change nothing. */
  index: MatchTable | null
}

export async function openSession(stored: StoredVault, dek: CryptoKey): Promise<Session> {
  const [data, index] = await Promise.all([openVault(stored, dek), loadIndex()])
  return {stored, dek, data, salt: index?.salt ?? newMatchSalt(), index}
}

/** The match table for `data`, and whether it differs from what is stored. */
async function rebuildIndex(session: Session, data: VaultData): Promise<{index: MatchTable; changed: boolean}> {
  const index = await buildMatchTable(data.rules, session.salt, data.keywords)
  return {index, changed: !session.index || !sameMatchTable(session.index, index)}
}

/**
 * Encrypts `data` and writes it, together with the rebuilt match table when
 * that changed. Most commits (opening an entry, a setting) don't change it,
 * and rewriting it would drop the background's matcher cache for nothing.
 */
export async function commit(session: Session, data: VaultData): Promise<Session> {
  const [stored, {index, changed}] = await Promise.all([
    sealVault(session.stored, session.dek, data),
    rebuildIndex(session, data)
  ])
  await saveShelfAndIndex(stored, changed ? index : null)
  return {...session, stored, data, index}
}

/** Same as `commit` but for a vault whose key wraps changed (passphrase or recovery code). */
export async function commitStored(session: Session, stored: StoredVault): Promise<Session> {
  return commit({...session, stored}, session.data)
}

/**
 * Brings the stored match table in line with the vault (on unlock). It can
 * only be rebuilt while unlocked, so one that is missing, unreadable or
 * hashed under older rules would otherwise stay until the next edit.
 */
export async function syncIndex(session: Session): Promise<Session> {
  const {index, changed} = await rebuildIndex(session, session.data)
  if (changed) await saveIndex(index)
  return {...session, index}
}

/**
 * Everything unlocking catches up on, in one commit before the list shows (so
 * no edit can race it):
 * - a tray key for a vault that has none yet (one from an older build);
 * - the visits the background sealed into the tray while locked, merged into
 *   the history (which is pruned too); the background then drops them, and
 *   until it has, `trayMerged` keeps them from being merged again;
 * - icons for bookmarks saved without one, cached by a visit since.
 * Then the stored public key (`stamp`) is made to match the vault's, and the
 * match table is synced (see `syncIndex`).
 */
export async function catchUpOnUnlock(session: Session): Promise<Session> {
  let data = session.data
  const trayKey = data.trayKey ?? (await generateTrayKey())
  let changed = data.trayKey === undefined
  data = {...data, trayKey}

  const tray = await loadTray()
  const records = await openTrayItems(trayKey, tray)
  const opened = tray.flatMap((item, i): TrayVisit[] => {
    const r = records[i]
    return r ? [{id: trayItemId(item), visit: {url: r.url, title: r.title, at: r.at}}] : []
  })
  const now = Date.now()
  const merged = mergeTrayRecords(data, opened, now)
  if (merged) {
    data = merged
    changed = true
  }
  // Items may have aged out since the last unlock, whatever the tray held.
  const pruned = pruneHistory(data.history, now)
  if (pruned.length !== data.history.length) {
    data = {...data, history: pruned}
    changed = true
  }

  const icons = await findMissingIcons(data.bookmarks)
  if (icons.size > 0) {
    data = setBookmarkIcons(data, icons)
    changed = true
  }

  // A failure up to here leaves nothing written: the caller goes on with `session`.
  let current = changed ? await commit(session, data) : session
  // From here on the committed session is returned whatever fails: going on
  // with the one from before would write the vault back without the merged
  // visits (already drained) or without the tray key the stamp names.
  try {
    // Every record goes, the ones that don't open too: no key will ever open them.
    if (tray.length > 0) sendToBackground({type: 'drained', ids: tray.map(trayItemId)}).catch(console.error)
    // After the commit: the stamp must never name a key the stored vault lacks.
    if ((await loadStamp()) !== trayPublicKey(trayKey)) await saveStamp(makeStamp(trayKey))
    current = await syncIndex(current)
  } catch (error) {
    console.error(error)
  }
  return current
}

/**
 * After history was deleted (`url`: one address; null: all of it): asks the
 * background to drop the tray records of those visits, so the next unlock
 * doesn't bring them back. Those are the records sealed since this unlock's
 * catch-up read the tray: a protected tab that settled, or got its title,
 * while the popup was open. Records that don't open are left for the next
 * unlock, which drops them anyway.
 */
export async function dropTrayVisits(data: VaultData, url: string | null): Promise<void> {
  if (!data.trayKey) return
  const tray = await loadTray()
  if (tray.length === 0) return
  const key = url === null ? null : addressKey(url)
  const records = await openTrayItems(data.trayKey, tray)
  const ids = tray.flatMap((item, i) => {
    const r = records[i]
    return r && (key === null || addressKey(r.url) === key) ? [trayItemId(item)] : []
  })
  if (ids.length > 0) await sendToBackground({type: 'drained', ids})
}

export interface UnlockResult {
  dek: CryptoKey
  via: 'passphrase' | 'recovery'
}

/**
 * One unlock attempt. Returns null for a wrong secret; the caller shows
 * nothing either way. There is deliberately no back-off: it would also
 * swallow the owner's correct passphrase after a few stray Enters in the
 * filter box, while a bystander guessing by hand gains little from it.
 */
export async function attemptUnlock(
  stored: StoredVault,
  input: string
): Promise<UnlockResult | null> {
  if (looksLikeRecoveryCode(input)) {
    const dek = await unlockWithRecoveryCode(stored, input)
    if (dek) return {dek, via: 'recovery'}
  }
  const dek = await unlockWithPassphrase(stored, input)
  return dek ? {dek, via: 'passphrase'} : null
}
