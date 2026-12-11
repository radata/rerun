import { RERUN_BRAND } from '@rerun/contracts'
import { describe, expect, it, vi } from 'vitest'

import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import { fakeSupabase } from '@/test/supabase-fake'

import { loadMe, messageAuthorOf, readMe } from './me.service'
const getAuthUser = vi.fn()
const workspaceBrand = vi.hoisted(() => vi.fn(async (): Promise<object> => ({ organizationId: 'org-nordlys', name: 'Nordlys', supportEmail: null, links: { docs: null, terms: null, privacy: null, billing: null } })))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand }))
vi.mock('@/supabase/session/getServerSession', () => ({ getAuthUser: () => getAuthUser() }))
vi.mock('@rerun/cloud/billing', async importOriginal => ({ ...(await importOriginal<object>()), ...(await import('@/test/cloud-fakes')).CLOUD_ENTITLEMENTS }))

const contextWith = (workspace: { subscription_status: string | null }) =>
    ({
        userId: 'user-1',
        userEmail: 'ada@example.com',
        authUser: { user_metadata: {} },
        workspace: { id: 7, name: 'Acme', icon_url: null, plan: 'base', ...workspace },
    }) as unknown as WorkspaceContext

describe('readMe', () => {
    it('says the workspace is subscribed while a trial or a paid plan is in force', () => {
        expect(readMe(contextWith({ subscription_status: 'trialing' })).workspace.subscribed).toBe(true)
        expect(readMe(contextWith({ subscription_status: 'past_due' })).workspace.subscribed).toBe(true)
    })

    it('says it is not once the subscription is over, or before there was one', () => {
        expect(readMe(contextWith({ subscription_status: 'canceled' })).workspace.subscribed).toBe(false)
        expect(readMe(contextWith({ subscription_status: null })).workspace.subscribed).toBe(false)
    })
})

describe('loadMe', () => {
    const context = (authUser: object) => ({ ...contextWith({ subscription_status: 'trialing' }), userLocale: 'fr', authUser, supabase: fakeSupabase().client }) as unknown as WorkspaceContext

    it('answers the language and the name the session already holds, with no read of its own', async () => {
        getAuthUser.mockReset()

        const me = await loadMe(context({ user_metadata: { full_name: 'Ada Lovelace' }, app_metadata: {} }))

        expect(me.user).toEqual(expect.objectContaining({ locale: 'fr', name: 'Ada Lovelace' }))
        expect(getAuthUser).not.toHaveBeenCalled()
    })

    it('asks the auth server for a name the token was issued before', async () => {
        getAuthUser.mockReset().mockResolvedValue({ user_metadata: { full_name: 'Ada', first_name: 'Ada' }, app_metadata: {} })

        const me = await loadMe(context({ user_metadata: {}, app_metadata: {} }))

        expect(me.user.name).toBe('Ada')
    })

    it("says whether the workspace has a Chief of Staff: an organization's has none", async () => {
        getAuthUser.mockReset()
        workspaceBrand.mockResolvedValueOnce({ ...RERUN_BRAND })
        expect((await loadMe(context({ user_metadata: { full_name: 'Ada' }, app_metadata: {} }))).workspace.chiefOfStaff).toBe(true)
        workspaceBrand.mockResolvedValueOnce({ ...RERUN_BRAND, organizationId: 'org-nordlys', name: 'Nordlys' })
        expect((await loadMe(context({ user_metadata: { full_name: 'Ada' }, app_metadata: {} }))).workspace.chiefOfStaff).toBe(false)
    })

    it('names the organization that runs the workspace, for the app to speak under it, and nothing for Rerun', async () => {
        getAuthUser.mockReset()
        workspaceBrand.mockResolvedValueOnce({ ...RERUN_BRAND })
        expect((await loadMe(context({ user_metadata: { full_name: 'Ada' }, app_metadata: {} }))).workspace.brand).toBeUndefined()
        workspaceBrand.mockResolvedValueOnce({ ...RERUN_BRAND, organizationId: 'org-nordlys', name: 'Nordlys', supportEmail: 'help@nordlys.example', links: { docs: null, terms: 'https://nordlys.example/terms', privacy: null, billing: null } })
        expect((await loadMe(context({ user_metadata: { full_name: 'Ada' }, app_metadata: {} }))).workspace.brand).toEqual({ name: 'Nordlys', supportEmail: 'help@nordlys.example', privacyUrl: null, termsUrl: 'https://nordlys.example/terms' })
    })

    it('keeps what the token says when the auth server has nothing to add', async () => {
        getAuthUser.mockReset().mockResolvedValue(null)

        const me = await loadMe(context({ user_metadata: {}, app_metadata: {} }))

        expect(me.user.name).toBeNull()
    })
})

describe('messageAuthorOf', () => {
    it('names the member and the zone of their device, and leaves out what is not known', async () => {
        const ctx = { userId: 'user-1', authUser: { user_metadata: { full_name: 'Ada Lovelace' } } } as unknown as WorkspaceContext
        expect(await messageAuthorOf(ctx, 'Europe/Paris')).toEqual({ id: 'user-1', name: 'Ada Lovelace', timezone: 'Europe/Paris' })
        expect(await messageAuthorOf({ ...ctx, authUser: { user_metadata: {} } } as unknown as WorkspaceContext)).toEqual({ id: 'user-1' })
    })

    it('signs the team of the organization with its brand, without a name of their own when it cannot be read', async () => {
        const ctx = { userId: 'user-1', organizationStaff: true, workspace: { id: 7 }, authUser: { user_metadata: { full_name: 'Solveig Staff' } } } as unknown as WorkspaceContext
        expect(await messageAuthorOf(ctx, 'Europe/Paris')).toEqual({ id: 'organization', name: 'Nordlys' })
        workspaceBrand.mockRejectedValueOnce(new Error('down'))
        expect(await messageAuthorOf(ctx)).toEqual({ id: 'organization' })
    })
})
