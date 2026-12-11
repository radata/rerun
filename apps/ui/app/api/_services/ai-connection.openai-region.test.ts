import { OPENAI_EU_BASE_URL } from '@rerun/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { BoxConnection, EngineConnection } from '@/lib/engine/types'
import { EngineRequestError } from '@/lib/engine/client'
import { createAiConnection, updateAiConnection } from './ai-connection.service'

type EngineClient = typeof import('@/lib/engine/client')

const engine = vi.hoisted(() => ({
    createConnection: vi.fn<EngineClient['createConnection']>(),
    patchConnection: vi.fn<EngineClient['patchConnection']>(),
    listConnections: vi.fn<EngineClient['listConnections']>(),
    supportsOpenaiBaseUrl: vi.fn<EngineClient['supportsOpenaiBaseUrl']>(),
}))

vi.mock('@/lib/brand/server', () => ({ getBrand: async () => null }))
vi.mock('@/lib/net/public-fetch', () => ({ assertPublicUrl: async () => {} }))
vi.mock('@/lib/engine/verify-provider-key', () => ({ providerKeyProblem: async () => null }))
vi.mock('@/app/api/_services/workspace-engine.service', () => ({ getWorkspaceConnection: async (): Promise<Partial<EngineConnection>> => ({}), findWorkspaceEngine: async () => ({ conn: {} }), ensureWorkspaceEngine: vi.fn() }))
vi.mock('@/lib/engine/client', async importOriginal => ({ ...(await importOriginal<EngineClient>()), ...engine }))

const openai = (overrides: Partial<BoxConnection> = {}): BoxConnection => ({
    id: 'conn-openai',
    name: 'OpenAI',
    provider: 'openai',
    models: ['gpt-6.1-terra'],
    extraModels: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    connected: true,
    credentialRejected: false,
    planLimits: null,
    cliModels: null,
    providerModels: null,
    discoveredModels: null,
    customHeaders: [],
    ...overrides,
})

const create = (baseUrl?: string) => createAiConnection(7, { name: 'OpenAI', provider: 'openai', models: ['gpt-6.1-terra'], extraModels: [], keys: { OPENAI_API_KEY: 'sk-proj-eu' }, ...(baseUrl ? { baseUrl } : {}) })

beforeEach(() => {
    engine.createConnection.mockReset().mockResolvedValue(openai())
    engine.patchConnection.mockReset().mockResolvedValue(openai({ baseUrl: OPENAI_EU_BASE_URL }))
    engine.listConnections.mockReset().mockResolvedValue({ connections: [openai()], default: null, backups: { backups: [], rerunCreditLastResort: false } })
    engine.supportsOpenaiBaseUrl.mockReset().mockResolvedValue(true)
})

// An engine that predates the regional endpoint would keep the address and still call api.openai.com.
describe('a regional endpoint on a machine that cannot use it yet', () => {
    beforeEach(() => engine.supportsOpenaiBaseUrl.mockResolvedValue(false))

    it('is refused when the connection is added, and nothing is created', async () => {
        await expect(create(OPENAI_EU_BASE_URL)).rejects.toMatchObject({ code: 'openaiRegionNeedsUpdate' })
        expect(engine.createConnection).not.toHaveBeenCalled()
    })

    it('is refused when it is switched on later, and nothing is written', async () => {
        await expect(updateAiConnection(7, 'conn-openai', { baseUrl: OPENAI_EU_BASE_URL })).rejects.toMatchObject({ code: 'openaiRegionNeedsUpdate' })
        expect(engine.patchConnection).not.toHaveBeenCalled()
    })

    it('leaves an OpenAI connection without one alone', async () => {
        await create()
        await updateAiConnection(7, 'conn-openai', { baseUrl: '' })
        expect(engine.createConnection).toHaveBeenCalled()
        expect(engine.patchConnection).toHaveBeenCalled()
        expect(engine.supportsOpenaiBaseUrl).not.toHaveBeenCalled()
    })
})

describe('a regional endpoint switched on for an existing OpenAI connection', () => {
    it('says the stored key has no data residency there, naming the host', async () => {
        engine.patchConnection.mockRejectedValue(new EngineRequestError(`rerun-engine PATCH /connections/conn-openai failed: 422 ${JSON.stringify({ error: 'no data residency', notRegional: { host: 'eu.api.openai.com' } })}`, 422))
        await expect(updateAiConnection(7, 'conn-openai', { baseUrl: OPENAI_EU_BASE_URL })).rejects.toMatchObject({ code: 'openaiKeyNotRegional', params: { host: 'eu.api.openai.com' } })
    })

    it('is kept when the machine took it', async () => {
        await expect(updateAiConnection(7, 'conn-openai', { baseUrl: OPENAI_EU_BASE_URL })).resolves.toMatchObject({ baseUrl: OPENAI_EU_BASE_URL })
    })
})
