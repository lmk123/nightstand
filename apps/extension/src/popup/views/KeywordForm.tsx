import {useState} from 'react'
import {cn} from 'cn'
import {createKeywordRule, findKeywordConflict, isCoreError, KEYWORD_MIN_LENGTH, type KeywordRule, type VaultData} from '@nightstand/core'
import {Button} from '@/components/ui/button'
import {Input} from '@/components/ui/input'
import {t} from '@/platform/i18n'
import {loadPrefs} from '@/platform/storage'
import {Field} from '../components/Field'
import {Header} from '../components/Header'
import {SaveNotice, type PendingProtection} from '../components/SaveNotice'
import {buttonClass, fieldClass, outlineButtonClass} from '../components/styles'
import {HelpLink} from '../help'
import {keywordProtectionCount} from '../protect'

/**
 * Adds a title keyword. Like a new site, saving shows the save notice first:
 * the browser's history of pages with that word in their title moves into
 * the vault.
 */
export function KeywordForm({
  data,
  skipNotice,
  onSave,
  onCancel
}: {
  data: VaultData
  skipNotice: boolean
  onSave: (rule: KeywordRule, skipNoticeFromNow: boolean) => Promise<void>
  onCancel: () => void
}) {
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{rule: KeywordRule; notice: PendingProtection} | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)

  async function save(rule: KeywordRule, skipNoticeFromNow: boolean) {
    setBusy(true)
    setSaveFailed(false)
    try {
      await onSave(rule, skipNoticeFromNow)
    } catch (e) {
      console.error(e)
      setPending(null)
      setSaveFailed(true)
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    let rule: KeywordRule
    try {
      rule = createKeywordRule(input, Date.now())
    } catch (e) {
      if (isCoreError(e, 'keyword-too-short') || isCoreError(e, 'invalid-keyword')) {
        return setError(t('errKeywordTooShort', String(KEYWORD_MIN_LENGTH)))
      }
      throw e
    }
    const conflict = findKeywordConflict(data.keywords, rule)
    if (conflict) {
      const word = conflict.rule.keyword
      return setError(
        conflict.same ? t(conflict.rule.paused ? 'errKeywordExistsPaused' : 'errKeywordExists', word) : t('errKeywordCovered', word)
      )
    }
    if (skipNotice) return save(rule, false)
    setBusy(true)
    let history: number
    let prefs: PendingProtection['prefs']
    try {
      ;[history, prefs] = await Promise.all([keywordProtectionCount([rule]), loadPrefs()])
    } finally {
      setBusy(false)
    }
    setPending({rule, notice: {mode: 'title', history, bookmarks: 0, prefs}})
  }

  return (
    <div className={cn('relative flex flex-col', pending && 'min-h-[460px]')}>
      <Header title={t('keywordAddTitle')} onBack={onCancel} />
      <form className="flex flex-col" onSubmit={submit}>
        <fieldset disabled={!!pending} className="flex min-w-0 flex-col gap-4 p-4">
          <Field label={t('fieldKeyword')} htmlFor="keyword" error={error} hint={t('fieldKeywordHint')}>
            <Input
              id="keyword"
              className={fieldClass}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                setError(null)
              }}
            />
            <HelpLink topic="keywords" label="faqKeywordsLink" />
          </Field>
        </fieldset>
        {saveFailed && (
          <p role="alert" className="text-destructive px-4 pb-3 text-xs">
            {t('errSaveFailed')}
          </p>
        )}
        <footer className="border-line flex items-center justify-end gap-2 border-t p-3">
          <Button type="button" variant="outline" className={cn(buttonClass, outlineButtonClass)} onClick={onCancel}>
            {t('cancel')}
          </Button>
          <Button type="submit" className={cn(buttonClass, 'px-5')} disabled={busy || !input.trim() || !!pending}>
            {t('save')}
          </Button>
        </footer>
      </form>
      {pending && (
        <SaveNotice pending={pending.notice} busy={busy} onBack={() => setPending(null)} onConfirm={(skip) => save(pending.rule, skip)} />
      )}
    </div>
  )
}
