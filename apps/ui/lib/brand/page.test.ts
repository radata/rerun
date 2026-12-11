import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RERUN_BRAND, type Brand } from '@rerun/contracts'

const NORDLYS: Brand = { ...RERUN_BRAND, organizationId: 'org-nordlys', name: 'Nordlys' }
const HAVRE: Brand = { ...RERUN_BRAND, organizationId: 'org-havre', name: 'Havre' }

const mocks = vi.hoisted(() => ({ getBrand: vi.fn(), getServerSession: vi.fn(), workspaceBrand: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('react', async importOriginal => ({ ...(await importOriginal<object>()), cache: (read: unknown) => read }))
vi.mock('./server', () => ({ getBrand: mocks.getBrand }))
vi.mock('./workspace', () => ({ workspaceBrand: mocks.workspaceBrand }))
vi.mock('@/supabase/session/getServerSession', () => ({ getServerSession: mocks.getServerSession }))

const { getPageBrand } = await import('./page')

beforeEach(() => {
    mocks.getBrand.mockReset().mockResolvedValue(RERUN_BRAND)
    mocks.getServerSession.mockReset().mockResolvedValue({ workspace: null })
    mocks.workspaceBrand.mockReset().mockResolvedValue(NORDLYS)
})

describe('the brand a page speaks under', () => {
    it('is the organization’s on its own address, without reading the session', async () => {
        mocks.getBrand.mockResolvedValue(HAVRE)
        expect(await getPageBrand()).toBe(HAVRE)
        expect(mocks.getServerSession).not.toHaveBeenCalled()
    })

    it('is the organization’s on Rerun’s address, in a workspace it runs: the desktop app', async () => {
        mocks.getServerSession.mockResolvedValue({ workspace: { id: 7, organization_id: 'org-nordlys' } })
        expect(await getPageBrand()).toBe(NORDLYS)
        expect(mocks.workspaceBrand).toHaveBeenCalledWith(7)
    })

    it('stays Rerun’s in a workspace no organization runs', async () => {
        mocks.getServerSession.mockResolvedValue({ workspace: { id: 3, organization_id: null } })
        expect(await getPageBrand()).toBe(RERUN_BRAND)
        expect(mocks.workspaceBrand).not.toHaveBeenCalled()
    })

    it('stays Rerun’s for someone signed out', async () => {
        expect(await getPageBrand()).toBe(RERUN_BRAND)
    })
})
