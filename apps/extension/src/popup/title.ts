import {isUntitled} from '@nightstand/core'
import {t} from '@/platform/i18n'

/** The name the popup shows for a bookmark or history item: never its domain (see `isUntitled`). */
export function itemTitle(item: {url: string; title: string}): string {
  return isUntitled(item) ? t('untitledEntry') : item.title
}
