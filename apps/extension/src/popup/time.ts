import {t} from '@/platform/i18n'

const MINUTE = 60_000

/**
 * When a history item was last visited, short and in the catalog's language
 * (`listLocale`, not the browser's, which may have no catalog): "5 min. ago",
 * "yesterday", then a date after a week.
 */
export function visitedAgo(at: number, now: number = Date.now()): string {
  const locale = t('listLocale')
  const rtf = new Intl.RelativeTimeFormat(locale, {numeric: 'auto', style: 'short'})
  const minutes = Math.round((at - now) / MINUTE)
  if (minutes > -1) return rtf.format(0, 'minute')
  if (minutes > -60) return rtf.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (hours > -24) return rtf.format(hours, 'hour')
  const days = Math.round(minutes / 1440)
  if (days > -7) return rtf.format(days, 'day')
  return new Intl.DateTimeFormat(locale, {month: 'short', day: 'numeric'}).format(at)
}
