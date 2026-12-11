import { RERUN_BRAND } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceBrand } from '@/lib/brand/workspace'

const foremanEngineFilesAction = vi.fn()

vi.mock('@/app/api/_actions/foreman-file.actions', () => ({ foremanEngineFilesAction: () => foremanEngineFilesAction() }))
vi.mock('@/app/api/_auth/ownership', async importOriginal => ({
    ...(await importOriginal<typeof import('@/app/api/_auth/ownership')>()),
    requireWorkspaceContext: async () => ({ userId: 'user-1', authUser: { id: 'user-1' }, workspace: { id: 7 }, supabase: {} }),
}))

vi.mock('@/lib/brand/workspace', async () => ({ workspaceBrand: vi.fn(async () => (await import('@rerun/contracts')).RERUN_BRAND) }))

const { GET } = await import('./route')

const segment = { params: Promise.resolve({}) }
const request = () => new Request('https://app.rerun.build/api/v1/foreman/files')

describe('GET /api/v1/foreman/files', () => {
    beforeEach(() => {
        foremanEngineFilesAction.mockReset()
        vi.mocked(workspaceBrand).mockResolvedValue(RERUN_BRAND)
    })

    it('says the foreman takes files when its engine does', async () => {
        foremanEngineFilesAction.mockResolvedValue(true)
        expect(await (await GET(request(), segment)).json()).toEqual({ supported: true })
    })

    it('says it does not on a box that predates foreman files', async () => {
        foremanEngineFilesAction.mockResolvedValue(false)
        expect(await (await GET(request(), segment)).json()).toEqual({ supported: false })
    })

    it('refuses a white label workspace, which has no Chief of Staff', async () => {
        vi.mocked(workspaceBrand).mockResolvedValue({ ...RERUN_BRAND, organizationId: 'org-nordlys', name: 'Nordlys' })
        expect((await GET(request(), segment)).status).toBe(404)
        expect(foremanEngineFilesAction).not.toHaveBeenCalled()
    })
})
