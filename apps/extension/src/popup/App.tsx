import {useCallback, useEffect, useRef, useState} from 'react'
import {
  activeEntries,
  changePassphrase,
  entrySiteHosts,
  groupOf,
  hostOf,
  joinsPausedGroup,
  protectsNew,
  recordOpen,
  removeEntry,
  addEntry,
  replaceEntry,
  rotateRecoveryCode,
  sameSiteIcon,
  setEntryIcons,
  setGroupPaused,
  updateSettings,
  type DecoyConfig,
  type EntryInput,
  type StoredVault,
  type VaultData,
  type VaultEntry
} from '@nightstand/core'
import {removeBookmarksFor} from '@/platform/bookmarks'
import {findMissingIcons, withIcon} from '@/platform/favicon'
import {t} from '@/platform/i18n'
import {isPopupNotice, sendToBackground} from '@/platform/messages'
import {loadLinks, loadShelf} from '@/platform/storage'
import {getActiveTab, openUrl} from '@/platform/tabs'
import {SaveCheck} from './components/SaveCheck'
import {SettingsLink, SettingsLinks} from './components/SettingsLink'
import {useOpenHelp} from './help'
import {commit, commitStored, openSession, syncIndex, type Session, type UnlockResult} from './session'
import {Backup} from './views/Backup'
import {BookmarkImport} from './views/BookmarkImport'
import {Decoy} from './views/Decoy'
import {DecoySettings} from './views/DecoySettings'
import {EntryForm} from './views/EntryForm'
import {NewPassphrase} from './views/NewPassphrase'
import {Onboarding} from './views/Onboarding'
import {RecoveryCode} from './views/RecoveryCode'
import {Settings} from './views/Settings'
import {VaultList} from './views/VaultList'

type View =
  | {name: 'loading'}
  | {name: 'onboarding'}
  | {name: 'locked'}
  | {name: 'decoySettings'}
  /** `pausedSite`: a new entry joined a paused site, so it was saved paused. */
  | {name: 'vault'; notice?: 'unsupportedTab' | 'saveCheck' | 'saveFailed' | 'pausedSite'}
  /** `currentUrl`: the current tab's address, when it is a web page (see `EntryForm`). */
  | {name: 'entry'; editing?: VaultEntry; prefill?: EntryInput; currentUrl?: string}
  | {name: 'settings'}
  | {name: 'resetPassphrase'}
  | {name: 'changePassphrase'}
  | {name: 'recoveryCode'}
  | {name: 'backup'}
  | {name: 'bookmarkImport'}

interface Boot {
  stored: StoredVault | null
  /** The stored vault exists but can't be read (damaged, or written by a newer build). */
  loadError: boolean
  links: DecoyConfig
}

/** Asks the background to delete existing history for these entries' sites / URLs. */
function purgeFor(...entries: VaultEntry[]) {
  const hosts: string[] = []
  const urls: string[] = []
  for (const entry of entries) {
    if (entry.matchMode === 'exact') urls.push(entry.url)
    hosts.push(...entrySiteHosts(entry))
  }
  if (hosts.length || urls.length) sendToBackground({type: 'purge', hosts, urls}).catch(console.error)
}

/**
 * Wipes what newly protected entries left behind: their history (in the
 * background) and their bookmarks, which would keep them in address-bar
 * suggestions.
 */
async function protect(entries: readonly VaultEntry[]) {
  if (entries.length === 0) return
  purgeFor(...entries)
  await removeBookmarksFor(entries).catch(console.error)
}

/**
 * Show the address-bar check: something is newly protected (`protectsNew`)
 * and the user hasn't opted out. Cleaning has missed suggestions before
 * (redirect hops, other domains), so it asks right away.
 */
function wantsSaveCheck(protectsNew: boolean, data: VaultData): boolean {
  return protectsNew && data.settings.skipSaveCheck !== true
}

export default function App() {
  const [boot, setBoot] = useState<Boot | null>(null)
  const [session, setSessionState] = useState<Session | null>(null)
  const [view, setView] = useState<View>({name: 'loading'})
  const openHelp = useOpenHelp()
  // The latest session, for `update`: a render's `session` is stale as soon
  // as another commit lands.
  const sessionRef = useRef<Session | null>(null)
  const updates = useRef<Promise<unknown>>(Promise.resolve())

  const setSession = useCallback((next: Session | null) => {
    sessionRef.current = next
    setSessionState(next)
  }, [])

  useEffect(() => {
    ;(async () => {
      const links = await loadLinks()
      let stored: StoredVault | null = null
      let loadError = false
      try {
        stored = await loadShelf()
      } catch (error) {
        // Damaged or from a newer build. Never fall back to onboarding here:
        // that would overwrite the user's data.
        console.error(error)
        loadError = true
      }
      setBoot({stored, loadError, links})
      setView(stored || loadError ? {name: 'locked'} : {name: 'onboarding'})
    })().catch(console.error)
  }, [])

  // Panic: the background asks an open popup to close (closing = locking).
  useEffect(() => {
    const listener = (message: unknown) => {
      if (isPopupNotice(message)) window.close()
    }
    chrome.runtime.onMessage.addListener(listener)
    return () => chrome.runtime.onMessage.removeListener(listener)
  }, [])

  const lock = useCallback(() => {
    setSession(null)
    setView({name: 'locked'})
  }, [setSession])

  async function handleUnlocked(result: UnlockResult) {
    if (!boot?.stored) return
    let opened: Session
    try {
      opened = await openSession(boot.stored, result.dek)
    } catch (error) {
      // The secret was right but the contents can't be read (damaged, or
      // written by a newer build). Show the unreadable-data notice instead
      // of looking exactly like a wrong passphrase.
      console.error(error)
      setBoot((b) => (b ? {...b, loadError: true} : b))
      return
    }
    // Entries saved without an icon may have one cached by now (a visit
    // since). Done before the list shows, so no edit can race this commit.
    const icons = await findMissingIcons(opened.data.entries)
    if (icons.size > 0) {
      try {
        opened = await commit(opened, setEntryIcons(opened.data, icons))
        setBoot((b) => (b ? {...b, stored: opened.stored} : b))
      } catch (error) {
        console.error(error)
      }
    }
    // The background cleans with the stored match table and can't rebuild it
    // while locked: fix one that is missing, unreadable or out of date now.
    try {
      opened = await syncIndex(opened)
    } catch (error) {
      console.error(error)
    }
    setSession(opened)
    setView(result.via === 'recovery' ? {name: 'resetPassphrase'} : {name: 'vault'})
  }

  /**
   * Runs `step` on the latest session and adopts the session it wrote. Every
   * write of an unlocked vault goes through here, one at a time, each on the
   * result of the one before, so two quick changes (two switches in settings,
   * a new passphrase) can't overwrite each other. Resolves to the new
   * session, or null when the vault was locked meanwhile.
   */
  function enqueue(step: (current: Session) => Promise<Session>): Promise<Session | null> {
    const run = updates.current.then(async () => {
      const current = sessionRef.current
      if (!current) return null
      const saved = await step(current)
      // Locked (or replaced) while this was being written: don't bring it back.
      if (sessionRef.current !== current) return null
      setSession(saved)
      setBoot((b) => (b ? {...b, stored: saved.stored} : b))
      return saved
    })
    updates.current = run.catch(() => undefined)
    return run
  }

  /** Applies `change` to the latest vault data and commits it (see `enqueue`). */
  function update(change: (data: VaultData) => VaultData): Promise<Session | null> {
    return enqueue((current) => commit(current, change(current.data)))
  }

  async function openEntry(entry: VaultEntry) {
    if (!session) return
    // Only bookkeeping: failing to record it must not keep the site from opening.
    await update((data) => recordOpen(data, entry.id, Date.now())).catch(console.error)
    await openUrl(entry.url)
    window.close()
  }

  /** Replaces the passphrase wrap; true once written. */
  async function setPassphrase(passphrase: string): Promise<boolean> {
    const saved = await enqueue(async (current) =>
      commitStored(current, await changePassphrase(current.stored, current.dek, passphrase))
    )
    return saved !== null
  }

  /**
   * Pauses or resumes the entry's whole site group: an entry alone would
   * still be covered by the others on its site. A paused row resumes its
   * group, an active one pauses it (a backup merge can leave a group partly
   * paused). Pausing only takes the group out of the match table. Resuming
   * protects it again like a save: the history and bookmarks gathered while
   * it was paused are wiped (the button says so), after capturing icons for
   * entries that still have none, and the address-bar check follows if that
   * protects something the active entries didn't already.
   */
  async function togglePause(entry: VaultEntry) {
    const current = sessionRef.current
    if (!current) return
    const resuming = current.data.entries.find((e) => e.id === entry.id)?.paused === true
    if (!resuming) {
      await update((data) => setGroupPaused(data, entry.id, true))
      return
    }
    const group = await Promise.all(groupOf(current.data.entries, entry.id).map(withIcon))
    const widens = group.some((e) => e.paused && protectsNew(current.data.entries, e))
    const icons = new Map(group.flatMap((e) => (e.icon ? [[e.id, e.icon] as const] : [])))
    const saved = await update((data) => setGroupPaused(setEntryIcons(data, icons), entry.id, false))
    if (!saved) return
    await protect(group)
    // Only if the list is still showing: don't pull the user out of another view.
    setView((view) =>
      view.name === 'vault' && wantsSaveCheck(widens, saved.data) ? {name: 'vault', notice: 'saveCheck'} : view
    )
  }

  /** The current tab's address, when it is a web page. */
  async function currentWebUrl(): Promise<string | undefined> {
    const tab = await getActiveTab().catch(() => null)
    return tab && hostOf(tab.url) ? tab.url : undefined
  }

  async function addCurrentTab() {
    const tab = await getActiveTab()
    if (!tab || !hostOf(tab.url)) {
      setView({name: 'vault', notice: 'unsupportedTab'})
      return
    }
    setView({name: 'entry', prefill: {url: tab.url, title: tab.title}, currentUrl: tab.url})
  }

  if (view.name === 'loading' || !boot) return null

  if (view.name === 'onboarding') {
    return (
      <Onboarding
        onDone={(created) => {
          setSession(created)
          setBoot({stored: created.stored, loadError: false, links: boot.links})
          setView({name: 'vault'})
        }}
      />
    )
  }

  if (view.name === 'decoySettings') {
    return (
      <DecoySettings
        config={boot.links}
        onChange={(links) => setBoot({...boot, links})}
        onBack={() => setView({name: 'locked'})}
      />
    )
  }

  if (!session || view.name === 'locked') {
    return (
      <Decoy
        links={boot.links.links}
        stored={boot.stored}
        loadError={boot.loadError}
        onUnlocked={handleUnlocked}
        onSettings={() => setView({name: 'decoySettings'})}
      />
    )
  }

  switch (view.name) {
    case 'vault': {
      return (
        <VaultList
          entries={session.data.entries}
          listView={session.data.settings.listView ?? 'flat'}
          showRules={session.data.settings.showRules === true}
          onChangeView={(patch) => update((data) => updateSettings(data, patch)).then(() => undefined, console.error)}
          notice={
            view.notice === 'unsupportedTab' ? (
              <p role="status" className="bg-accent text-accent-foreground mx-3 mb-2 rounded-[10px] p-3 text-xs">
                {t('currentTabUnsupported')}
              </p>
            ) : view.notice === 'saveFailed' ? (
              <p role="alert" className="text-destructive mx-3 mb-2 text-xs">
                {t('errSaveFailed')}
              </p>
            ) : view.notice === 'saveCheck' ? (
              <SaveCheck
                onDismiss={async (skipFromNow) => {
                  if (skipFromNow) await update((data) => updateSettings(data, {skipSaveCheck: true}))
                  setView((current) => (current.name === 'vault' ? {name: 'vault'} : current))
                }}
              />
            ) : view.notice === 'pausedSite' ? (
              <p role="status" className="bg-accent text-accent-foreground mx-3 mb-2 rounded-[10px] p-3 text-xs">
                {t('savedOnPausedSite')}
              </p>
            ) : undefined
          }
          skipCoverNotice={session.data.settings.skipCoverNotice === true}
          onSkipCoverNotice={(skip) => update((data) => updateSettings(data, {skipCoverNotice: skip})).then(() => undefined, console.error)}
          onOpen={openEntry}
          onEdit={(entry) => {
            setView({name: 'entry', editing: entry})
            // Filled in once known, for the form's "use the current URL".
            void currentWebUrl().then((currentUrl) =>
              setView((v) => (v.name === 'entry' && v.editing?.id === entry.id ? {...v, currentUrl} : v))
            )
          }}
          onTogglePause={(entry) =>
            void togglePause(entry).catch((error) => {
              console.error(error)
              // Not written: the row still shows its old state, and this says why.
              setView((current) => (current.name === 'vault' ? {...current, notice: 'saveFailed'} : current))
            })
          }
          onAddCurrent={addCurrentTab}
          onAddManual={() => setView({name: 'entry'})}
          onSettings={() => setView({name: 'settings'})}
          onLock={lock}
        />
      )
    }
    case 'entry':
      return (
        <EntryForm
          entries={session.data.entries}
          editing={view.editing}
          prefill={view.prefill}
          currentUrl={view.currentUrl}
          skipNotice={session.data.settings.skipSaveNotice === true}
          onCancel={() => setView({name: 'vault'})}
          onSave={async (saved, before, skipNoticeFromNow) => {
            const isNew = before === undefined
            const vaultBefore = (sessionRef.current ?? session).data.entries
            const wasPaused = !isNew && vaultBefore.find((e) => e.id === before.id)?.paused === true
            // An entry that lands on a paused site, new or moved to another
            // host, joins it paused (the site stays paused as a whole).
            const joinsPaused =
              !wasPaused &&
              (isNew || hostOf(before.url) !== hostOf(saved.url)) &&
              joinsPausedGroup(vaultBefore, saved.url, before?.id)
            // Before the purge below: Chrome drops a site's cached icon with its
            // history. Another entry on the same site may have one already, and
            // on a protected site there is no cached one left to capture.
            let entry = saved
            if (!entry.icon) {
              const icon = sameSiteIcon(vaultBefore, entry.url)
              entry = icon ? {...entry, icon} : await withIcon(entry)
            }
            if (joinsPaused) entry = {...entry, paused: true}
            const savedSession = await update((data) => {
              let next = isNew ? addEntry(data, entry) : replaceEntry(data, entry)
              // `replaceEntry` keeps the stored pause state; joining a paused site changes it.
              if (joinsPaused && !isNew) next = setGroupPaused(next, entry.id, true)
              return skipNoticeFromNow ? updateSettings(next, {skipSaveNotice: true}) : next
            })
            if (!savedSession) return
            // As saved: `replaceEntry` keeps a pause or resume that landed while the form was open.
            const stored = savedSession.data.entries.find((e) => e.id === entry.id) ?? entry
            // A paused entry protects nothing yet: resuming its site cleans and
            // asks for the check instead.
            if (stored.paused) return setView(joinsPaused ? {name: 'vault', notice: 'pausedSite'} : {name: 'vault'})
            await protect([stored])
            setView(wantsSaveCheck(protectsNew(vaultBefore, stored, before), savedSession.data) ? {name: 'vault', notice: 'saveCheck'} : {name: 'vault'})
          }}
          onDelete={async (entry) => {
            await update((data) => removeEntry(data, entry.id))
            setView({name: 'vault'})
          }}
        />
      )
    case 'settings':
      return (
        <Settings
          settings={session.data.settings}
          onChange={async (patch) => void (await update((data) => updateSettings(data, patch)))}
          onBack={() => setView({name: 'vault'})}
        >
          <SettingsLinks>
            <SettingsLink onClick={() => setView({name: 'bookmarkImport'})}>{t('bmImportTitle')}</SettingsLink>
            <SettingsLink onClick={() => setView({name: 'backup'})}>{t('backupTitle')}</SettingsLink>
            <SettingsLink onClick={() => setView({name: 'changePassphrase'})}>{t('changePassTitle')}</SettingsLink>
            <SettingsLink onClick={() => setView({name: 'recoveryCode'})}>{t('recoveryTitle')}</SettingsLink>
            <SettingsLink onClick={() => openHelp()}>{t('faqTitle')}</SettingsLink>
          </SettingsLinks>
        </Settings>
      )
    case 'changePassphrase':
      return (
        <NewPassphrase
          title={t('changePassTitle')}
          hint={t('changePassHint')}
          onBack={() => setView({name: 'settings'})}
          onSubmit={async (passphrase) => {
            if (await setPassphrase(passphrase)) setView({name: 'settings'})
          }}
        />
      )
    case 'recoveryCode':
      return (
        <RecoveryCode
          onBack={() => setView({name: 'settings'})}
          onRotate={async () => {
            const issued: {code?: string} = {}
            const saved = await enqueue(async (current) => {
              const rotated = await rotateRecoveryCode(current.stored, current.dek)
              issued.code = rotated.recoveryCode
              return commitStored(current, rotated.stored)
            })
            return saved && issued.code ? issued.code : null
          }}
          onDone={() => setView({name: 'settings'})}
        />
      )
    case 'backup':
      return (
        <Backup
          session={session}
          onBack={() => setView({name: 'settings'})}
          onImported={async (merged) => {
            // Merged against this screen's data; nothing else changes the vault meanwhile.
            await update((data) => ({...data, entries: merged.entries}))
            await protect(activeEntries(merged.changed))
          }}
        />
      )
    case 'bookmarkImport':
      return (
        <BookmarkImport
          data={session.data}
          onBack={() => setView({name: 'settings'})}
          onImport={async (next, added) => {
            // Built from this screen's data; nothing else changes the vault meanwhile.
            await update(() => next)
            // Bookmarks are left alone: the screen has its own "delete originals" choice.
            // Entries added to a paused site protect nothing yet.
            purgeFor(...activeEntries(added))
          }}
        />
      )
    case 'resetPassphrase':
      return (
        <NewPassphrase
          title={t('resetPassTitle')}
          hint={t('resetPassHint')}
          onSubmit={async (passphrase) => {
            if (await setPassphrase(passphrase)) setView({name: 'vault'})
          }}
        />
      )
  }
}
