// @vitest-environment happy-dom
import type { VaultEntryView, VaultListing } from '@rerun/contracts'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'

import type { ConnectionTestState } from '@/components/services/ConnectionTestSteps'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})
vi.mock('@/app/api/_actions/vault.actions', () => ({ vaultCatalogAction: async () => ({ ok: true, result: [{ slug: 'email-imap-smtp', authMethods: [{ id: 'default', kind: 'key', inputs: [] }] }] }) }))
vi.mock('@/app/api/_actions/chat.actions', () => ({}))
vi.mock('@/components/brand/BrandProvider', () => ({ useBrand: () => ({}) }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))
// The form itself is stood in for: what is checked here is how the entry follows the test it reports.
let reportTest: (state: ConnectionTestState | null) => void = () => {}
vi.mock('@/components/services/ServiceConfigForm', () => ({
    ServiceConfigForm: ({ onTestChange }: { onTestChange: (state: ConnectionTestState | null) => void }) => {
        reportTest = onTestChange
        return createElement('form', { 'data-setup-form': true })
    },
}))

const { VaultEntryDetail } = await import('./VaultEntryDetail')

const LISTING: VaultListing = { entries: [], coworkers: [], canAdd: true, isAdmin: true, canRename: true } as unknown as VaultListing

const ENTRY = {
    id: 'item-via',
    kind: 'service',
    slug: 'email-imap-smtp',
    name: 'Email (IMAP/SMTP)',
    status: 'active',
    authMethodId: 'default',
    config: { EMAIL_USER: 'via@agency.test' },
    mcpServers: [],
    skills: [],
    agentIds: [],
    sharedWithAll: false,
    envKeys: ['RERUN_SVC_EMAIL_IMAP_SMTP_EMAIL_PASS'],
    coworkers: [],
    hiddenCoworkers: 0,
    canChange: true,
} as unknown as VaultEntryView

const REFUSED: ConnectionTestState = { phase: 'done', problem: 'rejected', host: 'mcp.app.test', toolCount: null, params: {} }

let container: HTMLDivElement
let root: Root
let onChanged: Mock<() => Promise<void>>
let onTestChange: Mock<(state: ConnectionTestState | null) => void>

beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    onChanged = vi.fn(async () => {})
    onTestChange = vi.fn()
    await act(async () => root.render(createElement(VaultEntryDetail, { entry: ENTRY, listing: LISTING, signIn: null, onSignIn: () => {}, onTestChange, onBack: () => {}, onChanged })))
})

afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
})

const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label) ?? null

async function openForm() {
    await act(async () => button('Change credentials')!.click())
    expect(container.querySelector('[data-setup-form]')).not.toBeNull()
}

describe('Change credentials (RER-989)', () => {
    it('reads the entry again on Cancel, and clears the test shown in the header', async () => {
        await openForm()
        await act(async () => button('Cancel')!.click())
        expect(onTestChange).toHaveBeenLastCalledWith(null)
        expect(onChanged).toHaveBeenCalledOnce()
        expect(container.querySelector('[data-setup-form]')).toBeNull()
    })

    it('keeps Cancel off while the key is being tested', async () => {
        await openForm()
        await act(async () => reportTest({ phase: 'testing', step: 1 }))
        expect(button('Cancel')!.disabled).toBe(true)
        expect(onTestChange).toHaveBeenLastCalledWith({ phase: 'testing', step: 1 })
    })

    it('reads the entry again once the app refused the key, since the hub emptied it', async () => {
        await openForm()
        await act(async () => reportTest(REFUSED))
        expect(onChanged).toHaveBeenCalledOnce()
        expect(button('Cancel')!.disabled).toBe(false)
    })

    it('reads nothing again on an outage, which keeps the key', async () => {
        await openForm()
        await act(async () => reportTest({ ...REFUSED, problem: 'outage' }))
        expect(onChanged).not.toHaveBeenCalled()
    })
})
