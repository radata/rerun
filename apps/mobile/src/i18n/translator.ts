import { DEFAULT_BRAND_NAME, DEFAULT_LOCALE, type Locale } from '@rerun/i18n'
import { createTranslator } from 'use-intl'

import { messagesFor, type MobileMessages } from '@/i18n/messages'

let current: Locale = DEFAULT_LOCALE
let currentBrand = DEFAULT_BRAND_NAME

export function setCurrentLocale(locale: Locale, brandName: string = DEFAULT_BRAND_NAME): void {
    current = locale
    currentBrand = brandName
}

export function currentLocale(): Locale {
    return current
}

// What the product is called in the workspace the provider last rendered: the organization's, or Rerun.
export function currentBrandName(): string {
    return currentBrand
}

// For code that runs outside the React tree (an alert raised from a callback, a push handler): the
// strings of the language and the brand the provider last rendered in. Inside a component, `useTranslations`.
export function translatorFor<Namespace extends keyof MobileMessages>(namespace: Namespace) {
    return createTranslator({ locale: current, messages: messagesFor(current, currentBrand), namespace })
}
