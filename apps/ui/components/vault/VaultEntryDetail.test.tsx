import type { VaultEntryView, VaultListing } from '@rerun/contracts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import type { AuthMethodSummary } from '@/lib/services/types'

vi.mock('@/app/api/_actions/vault.actions', () => ({}))
vi.mock('@/app/api/_actions/chat.actions', () => ({}))
vi.mock('@/components/services/service-setup-driver', () => ({ useServiceSetupDriver: () => ({}), ServiceSetupDriverProvider: ({ children }: { children: unknown }) => children }))
vi.mock('@/components/brand/BrandProvider', () => ({ useBrand: () => ({}) }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))

const { VaultEntryDetail } = await import('./VaultEntryDetail')
const { ServiceConfigForm } = await import('@/components/services/ServiceConfigForm')

const LISTING: VaultListing = { entries: [], coworkers: [], canAdd: true, isAdmin: true, canRename: true }

function emailEntry(over: Partial<VaultEntryView> = {}): VaultEntryView {
    return {
        id: 'item-via',
        kind: 'service',
        slug: 'email-imap-smtp',
        name: 'Email (IMAP/SMTP)',
        customLabel: 'Email Via',
        status: 'active',
        authMethodId: 'default',
        config: { EMAIL_USER: 'via@agency.test', IMAP_HOST: 'mail.agency.test', SMTP_HOST: 'mail.agency.test' },
        mcpServers: [{ name: 'email', transport: 'stdio', command: 'npx', args: ['-y', 'mcp-mail-server'], headers: {} }],
        skills: [],
        agentIds: ['triage'],
        sharedWithAll: false,
        envKeys: ['RERUN_SVC_EMAIL_IMAP_SMTP_EMAIL_PASS'],
        coworkers: [{ id: 'c-triage', name: 'Triage' }],
        hiddenCoworkers: 0,
        canChange: true,
        ...over,
    } as unknown as VaultEntryView
}

function detailMarkup(entry: VaultEntryView): string {
    return renderToStaticMarkup(createElement(VaultEntryDetail, { entry, listing: LISTING, signIn: null, onSignIn: () => {}, onTestChange: () => {}, onBack: () => {}, onChanged: async () => {} }))
}

const DISABLED = /\sdisabled=""/
const changeButton = (markup: string) => /<button[^>]*>Change credentials<\/button>/.exec(markup)?.[0] ?? null

describe('VaultEntryDetail', () => {
    it('lets an app connected with a key change its credentials once active (RER-989)', () => {
        const button = changeButton(detailMarkup(emailEntry()))
        expect(button).not.toBeNull()
        expect(button).not.toMatch(DISABLED)
    })

    it('keeps the button off for a member who may not change the entry', () => {
        expect(changeButton(detailMarkup(emailEntry({ canChange: false })))).toMatch(DISABLED)
    })

    it('offers no key to change on an app that signs in, nor on a secret', () => {
        const oauth = emailEntry({ slug: 'notion', name: 'Notion', oauth: { serverName: 'notion', url: 'https://mcp.notion.test/mcp' } } as Partial<VaultEntryView>)
        expect(changeButton(detailMarkup(oauth))).toBeNull()
        expect(changeButton(detailMarkup(emailEntry({ kind: 'secret', slug: null } as Partial<VaultEntryView>)))).toBeNull()
    })
})

describe('ServiceConfigForm initialValues', () => {
    const key: AuthMethodSummary = {
        id: 'default',
        label: '',
        kind: 'key',
        recommended: true,
        requiresSecrets: true,
        inputs: [
            { key: 'EMAIL_USER', label: 'Email address', type: 'text', secret: false, required: true },
            { key: 'EMAIL_PASS', label: 'App password', type: 'password', secret: true, required: true },
        ],
    } as AuthMethodSummary

    it('fills the form back in with what the account kept, never its secret', () => {
        const markup = renderToStaticMarkup(createElement(ServiceConfigForm, { agentId: '', slug: 'email-imap-smtp', instanceKey: 'item-via', name: 'Email (IMAP/SMTP)', authMethods: [key], initialMethodId: 'default', initialValues: { EMAIL_USER: 'via@agency.test', EMAIL_PASS: 'leaked' }, vault: true }))
        expect(markup).toContain('value="via@agency.test"')
        expect(markup).not.toContain('leaked')
    })
})
