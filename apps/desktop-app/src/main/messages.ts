import { app } from 'electron'
import type { Locale } from '@rerun/i18n'
import { createTranslator } from 'use-intl/core'
import { desktopAppMessages, resolveShellLocale } from '../shared/messages'
import { PRODUCT_NAME } from './identity'
import { serverOrigin } from './server'
import { readSettings, updateSettings } from './settings'

// The language of the menus and dialogs: the one the web app last told (the person's choice in
// Rerun), else the system's.
let locale: Locale = resolveShellLocale(readSettings().locale, ...app.getPreferredSystemLanguages())
let translator = createTranslator({ locale, messages: desktopAppMessages(locale, brandName()) })
const listeners = new Set<() => void>()
// The brand the menus, the tray and the strings were last drawn under: the server may change under them.
let drawn = brandKey()

export function shellLocale(): Locale {
    return locale
}

// What the menus, the tray and the dialogs call the product: the brand the page last told for the
// server it is on (an organization's, in a workspace it runs), else the name the app was built under.
export function brandName(): string {
    return pageBrand() ?? PRODUCT_NAME
}

// An organization's brand: Rerun's own pages (its docs, its site) are not for its clients.
export function underBrand(): boolean {
    return pageBrand() !== null
}

function brandKey(): string {
    return `${underBrand()}:${brandName()}`
}

function pageBrand(): string | null {
    const brand = readSettings().brand
    return brand && brand.server === serverOrigin() ? brand.name : null
}

export function t(key: string, values?: Record<string, string | number>): string {
    return translator(key as never, values as never)
}

function retranslate(): void {
    drawn = brandKey()
    translator = createTranslator({ locale, messages: desktopAppMessages(locale, brandName()) })
    for (const listener of listeners) listener()
}

export function setShellLocale(requested: string): void {
    const next = resolveShellLocale(requested)
    updateSettings({ locale: next })
    if (next === locale) return
    locale = next
    retranslate()
}

export function setShellBrand(name: string | null): void {
    const server = serverOrigin()
    updateSettings({ brand: name && server ? { server, name } : undefined })
    if (brandKey() !== drawn) retranslate()
}

// The menus and the tray are drawn again in the new language or under the new name.
export function onMessagesChange(listener: () => void): void {
    listeners.add(listener)
}
