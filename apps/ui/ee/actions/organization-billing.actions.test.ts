import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AppError } from '@/lib/i18n/action-error'

const m = vi.hoisted(() => ({ requireActiveOrganization: vi.fn(), resize: vi.fn(async () => {}) }))
vi.mock('@/ee/services/organization-context.service', () => ({ requireActiveOrganization: m.requireActiveOrganization, requireOrganizationContext: vi.fn() }))
vi.mock('@/ee/services/organization-machines.service', () => ({ resizeOrganizationWorkspace: m.resize }))
vi.mock('@/ee/services/organization-billing.service', () => ({}))
vi.mock('@/ee/services/organization-signup.service', () => ({}))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))

const { resizeOrganizationWorkspaceAction } = await import('./organization-billing.actions')

const REQUEST = '00000000-0000-4000-8000-0000000f0003'
const CTX = { organization: { id: 'org' } }

beforeEach(() => {
    vi.clearAllMocks()
    m.requireActiveOrganization.mockResolvedValue(CTX)
})

describe('resizing the machine of a client workspace', () => {
    it('is for the owners of an active organization', async () => {
        expect(await resizeOrganizationWorkspaceAction(20, 'medium', REQUEST)).toEqual({ ok: true })
        expect(m.requireActiveOrganization).toHaveBeenCalledExactlyOnceWith('owner')
        expect(m.resize).toHaveBeenCalledExactlyOnceWith(CTX, 20, 'medium', REQUEST)
    })

    it('answers the refusal of an admin', async () => {
        m.requireActiveOrganization.mockRejectedValue(new AppError('organizationOwnerOnly'))
        expect(await resizeOrganizationWorkspaceAction(20, 'medium', REQUEST)).toMatchObject({ ok: false, code: 'organizationOwnerOnly' })
        expect(m.resize).not.toHaveBeenCalled()
    })

    it.each([
        [0, 'medium', REQUEST],
        [20, 'huge', REQUEST],
        [20, 'medium', 'not-a-uuid'],
    ])('refuses %s / %s / %s', async (workspaceId, size, requestId) => {
        expect(await resizeOrganizationWorkspaceAction(workspaceId, size as 'medium', requestId)).toMatchObject({ ok: false, code: 'invalidRequest' })
        expect(m.resize).not.toHaveBeenCalled()
    })
})
