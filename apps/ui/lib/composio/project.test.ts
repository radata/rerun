import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const brands = vi.hoisted(() => new Map<number, string | null>())
vi.mock('@/lib/brand/workspace', () => ({ workspaceBrand: async (workspaceId: number) => ({ organizationId: brands.get(workspaceId) ?? null }) }))

import { authConfigIdFor } from './client'
import { composioProjectOf, connectionProject, deleteConnectedAccountOf, findConnectedAccount } from './project'

const AGENCY_WORKSPACE = 7
const CLASSIC_WORKSPACE = 8

type Call = { key: string; path: string; method: string }

// Composio answers per project: each key holds the accounts its project made.
function composio(accounts: Record<string, { id: string; userId: string; toolkit: string }[]>) {
    const calls: Call[] = []
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
            const key = (init?.headers as Record<string, string>)['x-api-key']
            const { pathname, searchParams } = new URL(url)
            const path = pathname.replace('/api/v3.1', '')
            calls.push({ key, path, method: init?.method ?? 'GET' })
            const held = accounts[key] ?? []
            if (path === '/connected_accounts') {
                const items = held.filter(account => account.userId === searchParams.get('user_ids') && account.toolkit === searchParams.get('toolkit_slugs'))
                return Response.json({ items })
            }
            const account = held.find(candidate => path === `/connected_accounts/${candidate.id}`)
            if (!account) return new Response('Connected account not found', { status: 404 })
            if (init?.method === 'DELETE') return Response.json({ success: true })
            return Response.json({ id: account.id, user_id: account.userId, status: 'ACTIVE', toolkit: { slug: account.toolkit }, auth_config: { id: 'ac' } })
        }),
    )
    return calls
}

describe('the Composio project of a workspace', () => {
    beforeEach(() => {
        vi.stubEnv('COMPOSIO_API_KEY', 'rerun-key')
        vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', 'neutral-key')
        brands.clear()
        brands.set(AGENCY_WORKSPACE, 'org-1')
    })

    afterEach(() => {
        vi.unstubAllEnvs()
        vi.unstubAllGlobals()
    })

    it('signs a white label workspace in through the unbranded project', async () => {
        expect(await composioProjectOf(AGENCY_WORKSPACE)).toBe('white_label')
        expect(await composioProjectOf(CLASSIC_WORKSPACE)).toBe('rerun')
        expect(await composioProjectOf(undefined)).toBe('rerun')
    })

    it('keeps a white label workspace on Rerun’s project until the unbranded one has its key', async () => {
        vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', '')
        const calls = composio({})
        expect(await composioProjectOf(AGENCY_WORKSPACE)).toBe('rerun')
        expect(await connectionProject(AGENCY_WORKSPACE, 'prod_agent_e', 'gmail')).toBe('rerun')
        expect(calls).toEqual([])
    })

    it('reads the auth config of the project', () => {
        const composio = { toolkit: 'gmail', authConfigId: 'ac_rerun', whiteLabelAuthConfigId: 'ac_neutral' }
        expect(authConfigIdFor(composio, 'rerun')).toBe('ac_rerun')
        expect(authConfigIdFor(composio, 'white_label')).toBe('ac_neutral')
    })

    it('keeps acting with an agency account made in Rerun’s project before it had its own', async () => {
        composio({ 'rerun-key': [{ id: 'ca_old', userId: 'prod_agent_a', toolkit: 'gmail' }] })
        expect(await connectionProject(AGENCY_WORKSPACE, 'prod_agent_a', 'gmail')).toBe('rerun')
    })

    it('uses the workspace’s project once it holds the account', async () => {
        composio({ 'rerun-key': [{ id: 'ca_old', userId: 'prod_agent_b', toolkit: 'gmail' }], 'neutral-key': [{ id: 'ca_new', userId: 'prod_agent_b', toolkit: 'gmail' }] })
        expect(await connectionProject(AGENCY_WORKSPACE, 'prod_agent_b', 'gmail')).toBe('white_label')
    })

    it('asks nothing when only one project is configured', async () => {
        vi.stubEnv('COMPOSIO_WHITE_LABEL_API_KEY', '')
        const calls = composio({})
        expect(await connectionProject(CLASSIC_WORKSPACE, 'prod_agent_c', 'gmail')).toBe('rerun')
        expect(calls).toEqual([])
    })

    it('finds and deletes an account in the project that made it', async () => {
        const calls = composio({ 'rerun-key': [{ id: 'ca_old', userId: 'prod_agent_d', toolkit: 'gmail' }] })
        expect((await findConnectedAccount(AGENCY_WORKSPACE, 'ca_old')).project).toBe('rerun')
        await deleteConnectedAccountOf(AGENCY_WORKSPACE, 'ca_old')
        expect(calls.filter(call => call.method === 'DELETE').map(call => call.key)).toEqual(['neutral-key', 'rerun-key'])
    })

    it('does not look elsewhere when Composio fails for another reason', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })))
        await expect(findConnectedAccount(AGENCY_WORKSPACE, 'ca_x')).rejects.toMatchObject({ status: 503 })
    })
})
