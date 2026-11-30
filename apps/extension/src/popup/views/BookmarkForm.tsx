import {useState} from 'react'
import {Trash2} from 'lucide-react'
import {cn} from 'cn'
import {
  coverageOf,
  createBookmark,
  createRule,
  editBookmark,
  findBookmark,
  isCoreError,
  isUntitled,
  parseUserUrl,
  type Bookmark,
  type BookmarkInput,
  type MatchMode,
  type Rule,
  type VaultData
} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {t} from '@/platform/i18n'
import {loadPrefs} from '@/platform/storage'
import {ChoiceCards} from '../components/ChoiceCards'
import {Field} from '../components/Field'
import {Header} from '../components/Header'
import {SaveNotice, type PendingProtection} from '../components/SaveNotice'
import {buttonClass, fieldClass, outlineButtonClass} from '../components/styles'
import {HelpLink} from '../help'
import {protectionCounts} from '../protect'
import {itemTitle} from '../title'

/**
 * Short add/edit form for a bookmark. Unsaved changes are simply dropped when
 * the popup closes — drafts are never persisted (that would put plaintext on
 * disk).
 *
 * A bookmark carries no protection of its own: when no rule covers its URL
 * yet, the form asks how much to protect (the whole site or this URL) and
 * saving adds that rule too, after the save notice says what protecting it
 * moves out of the browser.
 */
export function BookmarkForm({
  data,
  editing,
  prefill,
  skipNotice,
  onSave,
  onDelete,
  onCancel
}: {
  data: VaultData
  editing?: Bookmark
  prefill?: BookmarkInput
  /** The user ticked "don't show again" on the save notice earlier. */
  skipNotice: boolean
  /** `rule`: the rule to add with it (none covers it yet). `skipNoticeFromNow`: the user just ticked "don't show again". */
  onSave: (bookmark: Bookmark, rule: Rule | null, skipNoticeFromNow: boolean) => Promise<void>
  onDelete: (bookmark: Bookmark) => Promise<void>
  onCancel: () => void
}) {
  const initial = editing ?? prefill
  const [url, setUrl] = useState(initial?.url ?? '')
  const [title, setTitle] = useState(editing && isUntitled(editing) ? '' : (initial?.title ?? ''))
  const [mode, setMode] = useState<MatchMode>('site')
  const [error, setError] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  /** Validated bookmark and rule waiting for the user to confirm the notice. */
  const [pending, setPending] = useState<{bookmark: Bookmark; rule: Rule; notice: PendingProtection} | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)

  // As the vault has it now: a pause or resume may have landed since the form opened.
  const parsed = parseUserUrl(url)
  const coverage = parsed ? coverageOf(data.rules, parsed.href) : null

  async function save(bookmark: Bookmark, rule: Rule | null, skipNoticeFromNow: boolean) {
    setBusy(true)
    setSaveFailed(false)
    try {
      await onSave(bookmark, rule, skipNoticeFromNow)
    } catch (e) {
      // Nothing was protected: say so instead of leaving the form as it was.
      console.error(e)
      setPending(null)
      setSaveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    let bookmark: Bookmark
    try {
      bookmark = editing ? editBookmark(editing, {url, title}) : createBookmark({url, title}, Date.now())
    } catch (e) {
      if (isCoreError(e, 'invalid-url')) return setError(t('errInvalidUrl'))
      throw e
    }
    const duplicate = findBookmark(data.bookmarks, bookmark.url, editing?.id)
    if (duplicate) return setError(t('errDuplicate', itemTitle(duplicate)))
    const rule = coverageOf(data.rules, bookmark.url) === 'none' ? createRule(bookmark.url, mode, Date.now()) : null
    if (!rule || skipNotice) return save(bookmark, rule, false)
    setBusy(true)
    let counts: {history: number; bookmarks: number}
    let prefs: PendingProtection['prefs']
    try {
      ;[counts, prefs] = await Promise.all([protectionCounts([rule]), loadPrefs()])
    } finally {
      setBusy(false)
    }
    setPending({bookmark, rule, notice: {mode: rule.mode, ...counts, prefs}})
  }

  return (
    <div className={cn('relative flex flex-col', pending && 'min-h-[460px]')}>
      <Header title={editing ? t('entryEditTitle') : t('entryAddTitle')} onBack={onCancel} />
      <form className="flex flex-col" onSubmit={submit}>
        {/* Locked while the notice is up, so the confirmed bookmark is what was shown. */}
        <fieldset disabled={!!pending} className="flex min-w-0 flex-col gap-4 p-4">
          <Field label={t('fieldUrl')} htmlFor="url" error={error}>
            <Input
              id="url"
              className={fieldClass}
              autoFocus={!initial?.url}
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              value={url}
              onChange={(e) => {
                setUrl(e.target.value)
                setError(null)
              }}
              placeholder="example.com"
            />
          </Field>
          <Field label={t('fieldTitle')} htmlFor="title">
            <Input
              id="title"
              className={fieldClass}
              autoFocus={!!initial?.url}
              placeholder={t('untitledEntry')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          {coverage === 'none' && (
            <Field label={t('fieldMatchMode')}>
              <ChoiceCards
                value={mode}
                onChange={setMode}
                options={[
                  {value: 'site', label: t('matchSite')},
                  {value: 'exact', label: t('matchExact')}
                ]}
              />
              <HelpLink topic="matchMode" label="faqMatchLink" />
            </Field>
          )}
          {coverage === 'paused' && (
            <p role="status" className="bg-accent text-accent-foreground rounded-[10px] p-3 text-xs leading-relaxed">
              {t('bookmarkCoveredPaused')}
            </p>
          )}
          {coverage === 'active' && <p className="text-muted-foreground text-xs">{t('bookmarkCoveredActive')}</p>}
          <div className="-mt-2">
            <HelpLink topic="sites" label="faqSitesLink" />
          </div>
        </fieldset>
        {saveFailed && (
          <p role="alert" className="text-destructive px-4 pb-3 text-xs">
            {t('errSaveFailed')}
          </p>
        )}
        <footer className="border-line flex items-center gap-2 border-t p-3">
          {editing &&
            (confirmingDelete ? (
              <Button
                type="button"
                variant="destructive"
                className={buttonClass}
                onClick={() =>
                  onDelete(editing).catch((e: unknown) => {
                    console.error(e)
                    setSaveFailed(true)
                  })
                }
              >
                <Trash2 />
                {t('confirmDelete')}
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                className={cn(buttonClass, 'text-destructive hover:text-destructive px-3')}
                onClick={() => setConfirmingDelete(true)}
              >
                <Trash2 />
                {t('delete')}
              </Button>
            ))}
          <span className="flex-1" />
          <Button type="button" variant="outline" className={cn(buttonClass, outlineButtonClass)} onClick={onCancel}>
            {t('cancel')}
          </Button>
          <Button type="submit" className={cn(buttonClass, 'px-5')} disabled={busy || !url.trim() || !!pending}>
            {t('save')}
          </Button>
        </footer>
      </form>
      {pending && (
        <SaveNotice
          pending={pending.notice}
          busy={busy}
          onBack={() => setPending(null)}
          onConfirm={(skip) => save(pending.bookmark, pending.rule, skip)}
        />
      )}
    </div>
  )
}
