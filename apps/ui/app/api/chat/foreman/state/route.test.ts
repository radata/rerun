import { CLIENT_HEADER, RERUN_BRAND } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ctx = { workspace: { id: 7 }, authUser: { is_anonymous: false } }
const state = { phase: 'discover', firstName: 'Ada', foreman: {}, answers: {} }

vi.mock('@/app/api/_auth/ownership', () => ({ requireWorkspaceContext: vi.fn(async () => ctx) }))
vi.mock('@/lib/foreman/state', () => ({ loadForemanState: vi.fn(async () => state) }))
vi.mock('@/lib/onboarding/welcome.server', () => ({ readWelcomeState: vi.fn(async () => ({ needed: true })) }))
vi.mock('@/lib/foreman/surface.server', () => ({ resolveForemanSurface: vi.fn(async () => 'engine') }))

const { loadForemanState } = await import('@/lib/foreman/state')
const { readWelcomeState } = await import('@/lib/onboarding/welcome.server')
const { GET } = await import('./route')

describe('GET /api/chat/foreman/state', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        vi.mocked(readWelcomeState).mockResolvedValue({ needed: true } as never)
        vi.mocked(loadForemanState).mockResolvedValue(state as never)
    })

    it('sends a workspace that still owes the welcome page there, whatever tab it was opened in', async () => {
        const body = await (await GET(new Request('http://hub.test/api/chat/foreman/state'))).json()
        expect(body).toMatchObject({ welcome: true, surface: 'onboarding', greet: false })
    })

    it('never sends a running workspace to the welcome page', async () => {
        vi.mocked(loadForemanState).mockResolvedValue({ ...state, phase: 'companion' } as never)
        const body = await (await GET(new Request('http://hub.test/api/chat/foreman/state'))).json()
        expect(body.welcome).toBeUndefined()
        expect(body.surface).toBe('engine')
        expect(readWelcomeState).not.toHaveBeenCalled()
    })

    it("tells a white label workspace's app there is no Chief of Staff, and its browser the machine it has", async () => {
        vi.mocked(loadForemanState).mockResolvedValue({ ...state, phase: 'companion', foreman: { name: 'Ada' }, brand: { ...RERUN_BRAND, organizationId: 'org-nordlys', name: 'Nordlys' } } as never)
        const web = await (await GET(new Request('http://hub.test/api/chat/foreman/state'))).json()
        expect(web).toMatchObject({ surface: 'engine', greet: false })
        expect(web.name).toBeUndefined()
        const app = await (await GET(new Request('http://hub.test/api/chat/foreman/state', { headers: { [CLIENT_HEADER]: 'ios/1.4.0 (120)' } }))).json()
        expect(app).toMatchObject({ surface: 'none', greet: false })
    })
})
