import {useState} from 'react'
import {cn} from 'cn'
import {createRule, findRuleConflict, isCoreError, ruleLabel, type MatchMode, type Rule, type VaultData} from '@nightstand/core'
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

/**
 * Adds a protected site without a bookmark: typically another domain a site
 * sends you to (a payment page, a video host). Like a bookmark for a new
 * site, saving shows the save notice first.
 */
export function RuleForm({
  data,
  skipNotice,
  onSave,
  onCancel
}: {
  data: VaultData
  skipNotice: boolean
  onSave: (rule: Rule, skipNoticeFromNow: boolean) => Promise<void>
  onCancel: () => void
}) {
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<MatchMode>('site')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{rule: Rule; notice: PendingProtection} | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)

  async function save(rule: Rule, skipNoticeFromNow: boolean) {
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
    let rule: Rule
    try {
      rule = createRule(input, mode, Date.now())
    } catch (e) {
      if (isCoreError(e, 'invalid-url')) return setError(t('errInvalidUrl'))
      throw e
    }
    const conflict = findRuleConflict(data.rules, rule)
    if (conflict) {
      const label = ruleLabel(conflict.rule)
      return setError(conflict.same ? t(conflict.rule.paused ? 'errRuleExistsPaused' : 'errRuleExists', label) : t('errRuleCovered', label))
    }
    if (skipNotice) return save(rule, false)
    setBusy(true)
    let counts: {history: number; bookmarks: number}
    let prefs: PendingProtection['prefs']
    try {
      ;[counts, prefs] = await Promise.all([protectionCounts([rule]), loadPrefs()])
    } finally {
      setBusy(false)
    }
    setPending({rule, notice: {mode: rule.mode, ...counts, prefs}})
  }

  return (
    <div className={cn('relative flex flex-col', pending && 'min-h-[460px]')}>
      <Header title={t('ruleAddTitle')} onBack={onCancel} />
      <form className="flex flex-col" onSubmit={submit}>
        <fieldset disabled={!!pending} className="flex min-w-0 flex-col gap-4 p-4">
          <Field label={t('fieldRule')} htmlFor="rule" error={error} hint={t('fieldRuleHint')}>
            <Input
              id="rule"
              className={cn(fieldClass, 'font-mono')}
              autoFocus
              spellCheck={false}
              aria-invalid={error ? true : undefined}
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                setError(null)
              }}
              placeholder="video.example.net"
            />
            <HelpLink topic="sites" label="faqSitesLink" />
          </Field>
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
