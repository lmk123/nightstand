import {useCallback, useEffect, useRef, useState} from 'react'
import {
  addBookmark,
  addKeyword,
  addRule,
  changePassphrase,
  clearHistory,
  coverageOf,
  hostOf,
  newlyProtectedKeywords,
  newlyProtectedRules,
  recordOpen,
  removeBookmark,
  removeHistoryItem,
  removeKeyword,
  removeRule,
  replaceBookmark,
  rotateRecoveryCode,
  ruleKey,
  setKeywordPaused,
  setPausedFor,
  setRulePaused,
  updateSettings,
  type Bookmark,
  type BookmarkInput,
  type DecoyConfig,
  type KeywordRule,
  type Rule,
  type StoredVault,
  type VaultData
} from '@nightstand/core'
import {withIcon} from '@/platform/favicon'
import {t} from '@/platform/i18n'
import {isPopupNotice} from '@/platform/messages'
import {loadLinks, loadShelf} from '@/platform/storage'
import {getActiveTab, openUrl} from '@/platform/tabs'
import {SaveCheck} from './components/SaveCheck'
import {SettingsLink, SettingsLinks} from './components/SettingsLink'
import {useOpenHelp} from './help'
import {applyProtection, finishProtection, gatherProtection, type Protection} from './protect'
import {catchUpOnUnlock, commit, commitStored, dropTrayVisits, openSession, syncIndex, type Session, type UnlockResult} from './session'
import {Backup} from './views/Backup'
import {BookmarkForm} from './views/BookmarkForm'
import {BookmarkImport} from './views/BookmarkImport'
import {Decoy} from './views/Decoy'
import {DecoySettings} from './views/DecoySettings'
import {KeywordForm} from './views/KeywordForm'
import {Keywords} from './views/Keywords'
import {NewPassphrase} from './views/NewPassphrase'
import {Onboarding} from './views/Onboarding'
import {RecoveryCode} from './views/RecoveryCode'
import {RuleForm} from './views/RuleForm'
import {Settings} from './views/Settings'
import {Sites} from './views/Sites'
import {VaultList, type VaultTab} from './views/VaultList'

/** A notice shown above a list: after a save, or when one failed. */
type ListNotice = 'saveCheck' | 'saveFailed'

type View =
  | {name: 'loading'}
  | {name: 'onboarding'}
  | {name: 'locked'}
  | {name: 'decoySettings'}
  | {name: 'vault'; tab: VaultTab; notice?: ListNotice | 'unsupportedTab'}
  /** `back`: the tab to return to. */
  | {name: 'bookmark'; editing?: Bookmark; prefill?: BookmarkInput; back: VaultTab}
  | {name: 'sites'; notice?: ListNotice}
  | {name: 'rule'}
  | {name: 'keywords'; notice?: ListNotice}
  | {name: 'keyword'}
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

/**
 * Show the address-bar check: something is newly protected (`protectsNew`)
 * and the user hasn't opted out. Cleaning has missed suggestions before
 * (redirect hops, other domains), so it asks right away.
 */
function wantsSaveCheck(protectsNew: boolean, data: VaultData): boolean {
  return protectsNew && data.settings.skipSaveCheck !== true
}

/** Did a save start protecting anything (a rule or a title keyword)? */
function protectsNew(protection: Protection): boolean {
  return protection.rules.length > 0 || protection.keywords.length > 0
}

function Notice({kind, onDismissCheck}: {kind: ListNotice | undefined; onDismissCheck: (skipFromNow: boolean) => void}) {
  if (kind === 'saveFailed') {
    return (
      <p role="alert" className="text-destructive mx-3 mb-2 text-xs">
        {t('errSaveFailed')}
      </p>
    )
  }
  return kind === 'saveCheck' ? <SaveCheck onDismiss={onDismissCheck} /> : null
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
    // Visits from the tray, missing icons, the tray key, the match table:
    // all before the list shows, so no edit can race this commit.
    try {
      opened = await catchUpOnUnlock(opened)
    } catch (error) {
      // It threw before writing anything (see `catchUpOnUnlock`), so `opened` is still what is stored.
      console.error(error)
      try {
        opened = await syncIndex(opened)
      } catch (err) {
        console.error(err)
      }
    }
    setSession(opened)
    setBoot((b) => (b ? {...b, stored: opened.stored} : b))
    setView(result.via === 'recovery' ? {name: 'resetPassphrase'} : {name: 'vault', tab: 'bookmarks'})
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

  /**
   * Commits `change` and protects what it newly protects (see `protect.ts`):
   * the browser's history and bookmarks for those rules move into the vault
   * in the same commit, then go from the browser. `moveBookmarks` false
   * leaves browser bookmarks alone. Null when the vault was locked meanwhile.
   */
  async function saveProtecting(
    change: (data: VaultData) => VaultData,
    moveBookmarks = true
  ): Promise<{saved: Session; protection: Protection} | null> {
    const current = sessionRef.current
    if (!current) return null
    const changed = change(current.data)
    const rules = newlyProtectedRules(current.data.rules, changed.rules)
    const keywords = newlyProtectedKeywords(current.data.keywords, changed.keywords)
    const protection = await gatherProtection(rules, keywords, changed.bookmarks, moveBookmarks)
    const saved = await update((data) => applyProtection(change(data), protection))
    if (!saved) return null
    await finishProtection(protection)
    return {saved, protection}
  }

  async function openBookmark(bookmark: Bookmark) {
    if (!session) return
    // Only bookkeeping: failing to record it must not keep the site from opening.
    await update((data) => recordOpen(data, bookmark.id, Date.now())).catch(console.error)
    await openUrl(bookmark.url)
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
   * Pausing only takes rules out of the match table. Resuming protects them
   * again like a new rule: what the browser gathered while paused moves into
   * the vault and is deleted (the button says so), icons cached for its
   * bookmarks meanwhile are kept first (see `gatherProtection`), and the address-bar check
   * follows if that protects anything new. Resolves to whether to show it.
   */
  async function setPaused(change: (data: VaultData) => VaultData, resuming: boolean): Promise<boolean> {
    if (!resuming) {
      await update(change)
      return false
    }
    const result = await saveProtecting(change)
    return result !== null && wantsSaveCheck(protectsNew(result.protection), result.saved.data)
  }

  /** Pauses (or resumes) every rule covering a bookmark: its whole site, with every bookmark on it. */
  function toggleBookmarkPause(bookmark: Bookmark) {
    const resuming = session !== null && coverageOf(session.data.rules, bookmark.url) === 'paused'
    setPaused((data) => setPausedFor(data, bookmark.url, !resuming), resuming).then(
      (check) => {
        // Only if the list is still showing: don't pull the user out of another view. A pending check stays.
        setView((current) => (current.name === 'vault' && check ? {...current, notice: 'saveCheck'} : current))
      },
      (error: unknown) => {
        console.error(error)
        // Not written: the row still shows its old state, and this says why.
        setView((current) => (current.name === 'vault' ? {...current, notice: 'saveFailed'} : current))
      }
    )
  }

  function toggleRulePause(rule: Rule) {
    const resuming = rule.paused === true
    setPaused((data) => setRulePaused(data, ruleKey(rule), !resuming), resuming).then(
      (check) => setView((current) => (current.name === 'sites' && check ? {...current, notice: 'saveCheck'} : current)),
      (error: unknown) => {
        console.error(error)
        setView((current) => (current.name === 'sites' ? {...current, notice: 'saveFailed'} : current))
      }
    )
  }

  function toggleKeywordPause(rule: KeywordRule) {
    const resuming = rule.paused === true
    setPaused((data) => setKeywordPaused(data, rule.keyword, !resuming), resuming).then(
      (check) => setView((current) => (current.name === 'keywords' && check ? {...current, notice: 'saveCheck'} : current)),
      (error: unknown) => {
        console.error(error)
        setView((current) => (current.name === 'keywords' ? {...current, notice: 'saveFailed'} : current))
      }
    )
  }

  async function addCurrentTab() {
    const tab = await getActiveTab()
    if (!tab || !hostOf(tab.url)) {
      setView({name: 'vault', tab: 'bookmarks', notice: 'unsupportedTab'})
      return
    }
    setView({name: 'bookmark', prefill: {url: tab.url, title: tab.title}, back: 'bookmarks'})
  }

  /** Dismisses the address-bar check on a list, remembering "don't show again". */
  async function dismissCheck(skipFromNow: boolean) {
    if (skipFromNow) await update((data) => updateSettings(data, {skipSaveCheck: true}))
    setView((current) =>
      current.name === 'vault' || current.name === 'sites' || current.name === 'keywords' ? {...current, notice: undefined} : current
    )
  }

  if (view.name === 'loading' || !boot) return null

  if (view.name === 'onboarding') {
    return (
      <Onboarding
        onDone={(created) => {
          setSession(created)
          setBoot({stored: created.stored, loadError: false, links: boot.links})
          setView({name: 'vault', tab: 'bookmarks'})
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
    case 'vault':
      return (
        <VaultList
          data={session.data}
          tab={view.tab}
          onTab={(tab) => setView({name: 'vault', tab})}
          notice={
            view.notice === 'unsupportedTab' ? (
              <p role="status" className="bg-accent text-accent-foreground mx-3 mb-2 rounded-[10px] p-3 text-xs">
                {t('currentTabUnsupported')}
              </p>
            ) : (
              <Notice kind={view.notice} onDismissCheck={(skip) => void dismissCheck(skip).catch(console.error)} />
            )
          }
          skipCoverNotice={session.data.settings.skipCoverNotice === true}
          onSkipCoverNotice={(skip) => update((data) => updateSettings(data, {skipCoverNotice: skip})).then(() => undefined, console.error)}
          onOpenBookmark={openBookmark}
          onEditBookmark={(bookmark) => setView({name: 'bookmark', editing: bookmark, back: 'bookmarks'})}
          onTogglePause={toggleBookmarkPause}
          onOpenHistory={async (item) => {
            await openUrl(item.url)
            window.close()
          }}
          onBookmarkHistory={(item) => setView({name: 'bookmark', prefill: {url: item.url, title: item.title}, back: 'history'})}
          onDeleteHistory={(item) =>
            void update((data) => removeHistoryItem(data, item.url))
              .then((saved) => saved && dropTrayVisits(saved.data, item.url))
              .catch(console.error)
          }
          onClearHistory={async () => {
            const saved = await update(clearHistory)
            // Deleted either way: a record left in the tray only comes back with the next unlock.
            if (saved) await dropTrayVisits(saved.data, null).catch(console.error)
          }}
          onAddCurrent={addCurrentTab}
          onAddManual={() => setView({name: 'bookmark', back: 'bookmarks'})}
          onSettings={() => setView({name: 'settings'})}
          onLock={lock}
        />
      )
    case 'bookmark': {
      const {editing, back} = view
      return (
        <BookmarkForm
          data={session.data}
          editing={editing}
          prefill={view.prefill}
          skipNotice={session.data.settings.skipSaveNotice === true}
          onCancel={() => setView({name: 'vault', tab: back})}
          onSave={async (bookmark, rule, skipNoticeFromNow) => {
            // Before the purge: Chrome drops a site's cached icon with its history.
            const saved = await withIcon(bookmark)
            const result = await saveProtecting((data) => {
              let next = editing ? replaceBookmark(data, saved) : addBookmark(data, saved)
              if (rule) next = addRule(next, rule)
              return skipNoticeFromNow ? updateSettings(next, {skipSaveNotice: true}) : next
            })
            if (!result) return
            const check = wantsSaveCheck(result.protection.rules.length > 0, result.saved.data)
            setView({name: 'vault', tab: 'bookmarks', notice: check ? 'saveCheck' : undefined})
          }}
          onDelete={async (bookmark) => {
            await update((data) => removeBookmark(data, bookmark.id))
            setView({name: 'vault', tab: back})
          }}
        />
      )
    }
    case 'sites':
      return (
        <Sites
          data={session.data}
          notice={view.notice && <Notice kind={view.notice} onDismissCheck={(skip) => void dismissCheck(skip).catch(console.error)} />}
          onBack={() => setView({name: 'settings'})}
          onAdd={() => setView({name: 'rule'})}
          onTogglePause={toggleRulePause}
          onDelete={async (rule) => void (await update((data) => removeRule(data, ruleKey(rule))))}
        />
      )
    case 'rule':
      return (
        <RuleForm
          data={session.data}
          skipNotice={session.data.settings.skipSaveNotice === true}
          onCancel={() => setView({name: 'sites'})}
          onSave={async (rule, skipNoticeFromNow) => {
            const result = await saveProtecting((data) => {
              const next = addRule(data, rule)
              return skipNoticeFromNow ? updateSettings(next, {skipSaveNotice: true}) : next
            })
            if (!result) return
            const check = wantsSaveCheck(protectsNew(result.protection), result.saved.data)
            setView({name: 'sites', notice: check ? 'saveCheck' : undefined})
          }}
        />
      )
    case 'keywords':
      return (
        <Keywords
          data={session.data}
          notice={view.notice && <Notice kind={view.notice} onDismissCheck={(skip) => void dismissCheck(skip).catch(console.error)} />}
          onBack={() => setView({name: 'settings'})}
          onAdd={() => setView({name: 'keyword'})}
          onTogglePause={toggleKeywordPause}
          onDelete={async (rule) => void (await update((data) => removeKeyword(data, rule.keyword)))}
        />
      )
    case 'keyword':
      return (
        <KeywordForm
          data={session.data}
          skipNotice={session.data.settings.skipSaveNotice === true}
          onCancel={() => setView({name: 'keywords'})}
          onSave={async (rule, skipNoticeFromNow) => {
            const result = await saveProtecting((data) => {
              const next = addKeyword(data, rule)
              return skipNoticeFromNow ? updateSettings(next, {skipSaveNotice: true}) : next
            })
            if (!result) return
            const check = wantsSaveCheck(protectsNew(result.protection), result.saved.data)
            setView({name: 'keywords', notice: check ? 'saveCheck' : undefined})
          }}
        />
      )
    case 'settings':
      return (
        <Settings
          settings={session.data.settings}
          onChange={async (patch) => void (await update((data) => updateSettings(data, patch)))}
          onBack={() => setView({name: 'vault', tab: 'bookmarks'})}
        >
          <SettingsLinks>
            <SettingsLink onClick={() => setView({name: 'sites'})}>{t('sitesTitle')}</SettingsLink>
            <SettingsLink onClick={() => setView({name: 'keywords'})}>{t('keywordsTitle')}</SettingsLink>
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
          // Merged against this screen's data; nothing else changes the vault meanwhile.
          onImported={async (merged) => {
            const result = await saveProtecting(() => merged.data)
            return {history: result?.protection.visits.length ?? 0, bookmarks: result?.protection.browserIds.length ?? 0}
          }}
        />
      )
    case 'bookmarkImport':
      return (
        <BookmarkImport
          data={session.data}
          onBack={() => setView({name: 'settings'})}
          // Built from this screen's data; nothing else changes the vault meanwhile. Browser
          // bookmarks are left alone: the screen has its own "delete originals" choice.
          onImport={async (next) => void (await saveProtecting(() => next, false))}
        />
      )
    case 'resetPassphrase':
      return (
        <NewPassphrase
          title={t('resetPassTitle')}
          hint={t('resetPassHint')}
          onSubmit={async (passphrase) => {
            if (await setPassphrase(passphrase)) setView({name: 'vault', tab: 'bookmarks'})
          }}
        />
      )
  }
}
