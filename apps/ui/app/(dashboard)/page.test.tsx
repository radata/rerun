import { Children, isValidElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const TEAM_MEMBER = 'u-team'
const CLIENT_WORKSPACE = 7

const mocks = vi.hoisted(() => ({
    scope: null as { organizationId: string | null } | null,
    requested: null as number | null,
    cookies: new Map<string, string>(),
    membership: null as { role: string; box_scope: string; organization_staff: boolean } | null,
    inTeam: vi.fn(),
}))

vi.mock('@/components/layout/HomeContent', () => ({ HomeContent: () => null }))
vi.mock('@/components/layout/home/ConsoleUnlessTabPinned', () => ({ ConsoleUnlessTabPinned: () => null }))
vi.mock('@/app/api/_auth/ownership', () => ({ requireWorkspaceContext: async () => null }))
vi.mock('@/lib/onboarding/welcome.server', () => ({ readWelcomeState: async () => ({ needed: false }) }))
vi.mock('@/lib/brand/host-scope', () => ({ requestHostScope: async () => mocks.scope }))
vi.mock('@/lib/desktop-shell/server', () => ({ requestDesktopShell: async () => false }))
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: async () => ({ appUrl: null }) }))
vi.mock('@/supabase/server', () => ({ createClient: async () => ({}), getRequestWorkspaceId: async () => mocks.requested }))
vi.mock('@/supabase/session/getServerSession', () => ({
    getSessionIdentity: async () => ({ id: TEAM_MEMBER }),
    getSessionWorkspace: async () => ({ user: { id: TEAM_MEMBER, workspace_id: mocks.requested ?? CLIENT_WORKSPACE }, membership: mocks.membership }),
}))
vi.mock('@/supabase/supabase-helpers', () => ({
    selectMaybeSingle: async () => ({ data: { workspace_id: CLIENT_WORKSPACE } }),
    selectMany: async () => ({ data: [] }),
}))
vi.mock('@rerun/cloud/organizations.server', () => ({ isInOrganizationTeam: mocks.inTeam }))
vi.mock('next/headers', () => ({ cookies: async () => ({ has: (name: string) => mocks.cookies.has(name) }) }))
vi.mock('next/navigation', () => ({
    redirect: (to: string) => {
        throw new Error(`REDIRECT ${to}`)
    },
}))

const { default: Home } = await import('./page')
const { ConsoleUnlessTabPinned } = await import('@/components/layout/home/ConsoleUnlessTabPinned')

const staff = { role: 'admin', box_scope: 'all', organization_staff: true }
const ordinary = { ...staff, organization_staff: false }

async function open(search: Record<string, string> = {}) {
    const page = await Home({ searchParams: Promise.resolve(search) })
    if (!isValidElement(page)) throw new Error('no page')
    return page
}

function leavesTheChoiceToTheTab(node: ReactNode): boolean {
    if (!isValidElement<{ children?: ReactNode }>(node)) return false
    return node.type === ConsoleUnlessTabPinned || Children.toArray(node.props.children).some(leavesTheChoiceToTheTab)
}

beforeEach(() => {
    mocks.scope = { organizationId: 'nordlys' }
    mocks.requested = null
    mocks.cookies.clear()
    mocks.membership = staff
    mocks.inTeam.mockReset().mockResolvedValue(true)
})

describe("the home page on an organization's address", () => {
    it('sends its team to the console when they sign in, whatever client they last opened from it', async () => {
        await expect(open()).rejects.toThrow('REDIRECT /organization')
        expect(mocks.inTeam).toHaveBeenCalledWith('nordlys', TEAM_MEMBER)
    })

    it('opens the workspace a link or the console names', async () => {
        mocks.cookies.set('rerun-last-workspace', String(CLIENT_WORKSPACE))
        expect(leavesTheChoiceToTheTab(await open({ workspace: String(CLIENT_WORKSPACE) }))).toBe(false)
        mocks.requested = CLIENT_WORKSPACE
        expect(leavesTheChoiceToTheTab(await open())).toBe(false)
    })

    // A reload and a new tab, `/auth` or a sign-in link with the session still open reach the server alike:
    // only the tab knows whether it was already in that client.
    it('leaves it to the tab once a client was opened here, without sending a reload away', async () => {
        mocks.cookies.set('rerun-last-workspace', String(CLIENT_WORKSPACE))
        expect(leavesTheChoiceToTheTab(await open())).toBe(true)
    })

    it('opens a workspace the person is an ordinary member of', async () => {
        mocks.cookies.set('rerun-last-workspace', String(CLIENT_WORKSPACE))
        mocks.membership = ordinary
        expect(leavesTheChoiceToTheTab(await open())).toBe(false)
    })

    it('opens a staff row left behind for someone no longer in the team', async () => {
        mocks.inTeam.mockResolvedValue(false)
        await expect(open()).resolves.toBeTruthy()
    })

    it("leaves Rerun's own address as it is", async () => {
        mocks.scope = { organizationId: null }
        await expect(open()).resolves.toBeTruthy()
        expect(mocks.inTeam).not.toHaveBeenCalled()
    })
})
