import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fakeSupabase, type FakeSupabase } from '@/test/supabase-fake'
import { withServiceRole } from '@/test/service-role'

const mocks = vi.hoisted(() => ({
    getAdminEmail: vi.fn(),
    getServerSession: vi.fn(),
    assertSpaceAccess: vi.fn(),
    installTemplate: vi.fn(),
}))

vi.mock('@/lib/auth/admin', () => ({
    getAdminEmail: mocks.getAdminEmail,
    assertAdminUser: async () => {
        if (!(await mocks.getAdminEmail())) throw new Error('Unauthorized')
    },
}))
vi.mock('@/app/api/_auth/access', () => ({ assertSpaceAccess: mocks.assertSpaceAccess }))
vi.mock('@/supabase/session/getServerSession', () => ({ getServerSession: mocks.getServerSession, getSessionWorkspace: mocks.getServerSession }))
vi.mock('@/supabase/serviceRole', () => import('@/test/service-role'))
vi.mock('@/supabase/server', () => ({ createClient: vi.fn() }))
vi.mock('@/lib/templates/install', () => ({ installTemplate: mocks.installTemplate }))
vi.mock('@/lib/templates/library', () => ({ LIBRARY_COLUMNS: ['id', 'slug', 'status'], toLibraryTemplates: (rows: { slug: string }[]) => rows.map(row => ({ slug: row.slug })) }))

const { getSharedTemplateAction, installTemplateAction } = await import('./template.actions')

const WORKSPACE_ID = 7
const SPACE_ID = '11111111-1111-4111-8111-111111111111'
const STRANGER = 'user-stranger'
const ACTOR = { kind: 'user', userId: STRANGER, workspaceId: WORKSPACE_ID, role: 'member', boxScope: 'all' }

type Template = { id: string; slug: string; status: string }

function template(overrides: Partial<Template> = {}): Template {
    return { id: 'template-1', slug: 'crm', status: 'published', ...overrides }
}

function database(row: Template | null, subscriptionStatus: string | null = 'active'): FakeSupabase {
    const db = fakeSupabase(table => {
        if (table === 'templates') return { data: row }
        if (table === 'workspaces') return { data: { subscription_status: subscriptionStatus } }
        return undefined
    })
    withServiceRole(db)
    return db
}

function signedInAs(userId: string | null) {
    mocks.getServerSession.mockResolvedValue({ user: userId ? { id: userId, workspace_id: WORKSPACE_ID } : null })
}

beforeEach(() => {
    vi.clearAllMocks()
    mocks.getAdminEmail.mockResolvedValue(null)
    mocks.assertSpaceAccess.mockResolvedValue({ actor: ACTOR, access: 'manage' })
    mocks.installTemplate.mockResolvedValue({ imported: 1, inactive: 0, agentIds: ['agent-1'], failed: [], warnings: [] })
    signedInAs(STRANGER)
})

describe('installTemplateAction', () => {
    it('refuses a draft to a member who is not an admin', async () => {
        database(template({ status: 'draft' }))

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toEqual({ ok: false, error: 'Unauthorized' })
        expect(mocks.installTemplate).not.toHaveBeenCalled()
    })

    it('lets an admin install a draft', async () => {
        mocks.getAdminEmail.mockResolvedValue('admin@rerun.build')
        database(template({ status: 'draft' }))

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toMatchObject({ ok: true })
    })

    it('refuses a published template on a workspace with no active plan', async () => {
        database(template(), 'canceled')

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toEqual({ ok: false, error: 'This workspace has no active plan.', code: 'noActivePlan' })
        expect(mocks.installTemplate).not.toHaveBeenCalled()
    })

    it('installs a published template on a trialing workspace', async () => {
        database(template(), 'trialing')

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toMatchObject({ ok: true })
    })

    it('refuses a Box of another workspace before reading the template', async () => {
        const db = database(template())
        mocks.assertSpaceAccess.mockRejectedValue(new Error('Box not found'))

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toEqual({ ok: false, error: 'Box not found' })
        expect(db.chainsOn('templates')).toHaveLength(0)
    })

    it('asks for manage on the Box, so a member who only uses it installs nothing', async () => {
        database(template())
        mocks.assertSpaceAccess.mockRejectedValue(new Error('Only an admin or a manager of this Box can do this'))

        await expect(installTemplateAction({ slug: 'crm', spaceId: SPACE_ID })).resolves.toEqual({ ok: false, error: 'Only an admin or a manager of this Box can do this' })
        expect(mocks.assertSpaceAccess).toHaveBeenCalledWith(SPACE_ID, 'manage')
        expect(mocks.installTemplate).not.toHaveBeenCalled()
    })

    it('refuses a space id that is not a uuid', async () => {
        database(template())

        await expect(installTemplateAction({ slug: 'crm', spaceId: 'nope' })).resolves.toMatchObject({ ok: false })
        expect(mocks.assertSpaceAccess).not.toHaveBeenCalled()
    })
})

describe('getSharedTemplateAction', () => {
    it('answers null to a stranger for a draft slug', async () => {
        database(template({ status: 'draft' }))

        await expect(getSharedTemplateAction('crm')).resolves.toBeNull()
    })

    it('answers null to an anonymous visitor for a draft slug', async () => {
        signedInAs(null)
        database(template({ status: 'draft' }))

        await expect(getSharedTemplateAction('crm')).resolves.toBeNull()
    })

    it('opens an unlisted template to anyone holding its link', async () => {
        database(template({ status: 'unlisted' }))

        await expect(getSharedTemplateAction('crm')).resolves.toEqual({ slug: 'crm' })
    })

    it('lets an admin preview a draft', async () => {
        mocks.getAdminEmail.mockResolvedValue('admin@rerun.build')
        database(template({ status: 'draft' }))

        await expect(getSharedTemplateAction('crm')).resolves.toEqual({ slug: 'crm' })
    })

    it('answers null for an unknown or empty slug', async () => {
        database(null)

        await expect(getSharedTemplateAction('missing')).resolves.toBeNull()
        await expect(getSharedTemplateAction('   ')).resolves.toBeNull()
    })
})
