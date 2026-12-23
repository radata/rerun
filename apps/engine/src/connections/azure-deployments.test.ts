import { describe, expect, it, vi } from 'vitest'
import { connectionConfigSchema, createConnectionSchema } from '@rerun/contracts'
import { probeAzureDeployment, withProbedAzureDeployments, withProbedAzurePatch } from './azure-deployments.js'
import { listConnections } from './registry.js'

vi.mock('./registry.js', () => ({ listConnections: vi.fn(async () => []) }))

const HOST = 'https://acme-foundry.services.ai.azure.com'

// Azure's answers to the probe, as measured on a Foundry resource (17/12/2026).
const answers = {
    claude: () => new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'O' }], model: 'claude-sonnet-5-5' }), { status: 200 }),
    notClaude: () => new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'unknown_model', message: 'Unknown model: gpt-5.4-mini' } }), { status: 400 }),
    apiNotSupported: () => new Response(JSON.stringify({ error: { type: 'not_found_error', code: 'api_not_supported', message: 'Requested API is currently not supported' } }), { status: 404 }),
    missing: () => new Response(JSON.stringify({ error: { type: 'invalid_request_error', code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } }), { status: 404 }),
    keyRefused: () => new Response(JSON.stringify({ error: { code: '401', message: 'Access denied due to invalid subscription key or wrong API endpoint.' } }), { status: 401 }),
    chat: (model: string, limits = { requests: '200', tokens: '200000' }) =>
        new Response(JSON.stringify({ model, choices: [{ message: { role: 'assistant', content: 'OK' } }] }), { status: 200, headers: { 'x-ratelimit-limit-requests': limits.requests, 'x-ratelimit-limit-tokens': limits.tokens } }),
}

function fetcherOf(anthropic: () => Response, chat?: () => Response) {
    return vi.fn(async (url: string | URL | Request) => (String(url).includes('/anthropic/') ? anthropic() : chat!())) as unknown as typeof fetch & ReturnType<typeof vi.fn>
}

describe('probeAzureDeployment', () => {
    it('knows a Claude deployment, and the model it serves, by the answer of the Anthropic route', async () => {
        const fetcher = fetcherOf(answers.claude)
        await expect(probeAzureDeployment(HOST, 'k', 'prod-claude', fetcher)).resolves.toEqual({ format: 'anthropic', model: 'claude-sonnet-5-5' })
        const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
        expect(url).toBe(`${HOST}/anthropic/v1/messages`)
        expect(new Headers(init.headers).get('x-api-key')).toBe('k')
    })

    it('reads an OpenAI model, its version dropped, and its limits off chat completions', async () => {
        await expect(probeAzureDeployment(HOST, 'k', 'my-gpt', fetcherOf(answers.notClaude, () => answers.chat('gpt-5.4-mini-2026-03-17')))).resolves.toEqual({ format: 'openai', model: 'gpt-5.4-mini', requestsPerMinute: 200, tokensPerMinute: 200_000 })
    })

    it('takes a model router without Claude behind it to chat completions, not for a refusal', async () => {
        const routerWithoutClaude = () => new Response(JSON.stringify({ error: { code: 'BadRequest', message: 'The Messages API requires a model router deployment that includes Anthropic models.' } }), { status: 400 })
        await expect(probeAzureDeployment(HOST, 'k', 'model-router', fetcherOf(routerWithoutClaude, () => answers.chat('gpt-6.2-sol-2026-11-20')))).resolves.toEqual({ format: 'openai', model: 'gpt-6.2-sol', requestsPerMinute: 200, tokensPerMinute: 200_000 })
    })

    it('takes a bare Not Found of the Anthropic route for no Claude, and asks chat completions', async () => {
        const routeNotFound = () => new Response('{"detail":"Not Found"}', { status: 404 })
        await expect(probeAzureDeployment(HOST, 'k', 'model-router', fetcherOf(routeNotFound, () => answers.chat('gpt-6.2-sol-2026-11-20')))).resolves.toEqual({ format: 'openai', model: 'gpt-6.2-sol', requestsPerMinute: 200, tokensPerMinute: 200_000 })
    })

    it('speaks chat to a model Azure sells that is neither OpenAI nor Anthropic', async () => {
        await expect(probeAzureDeployment(HOST, 'k', 'grok-4.6', fetcherOf(answers.apiNotSupported, () => answers.chat('grok-4.6', { requests: '50', tokens: '50000' })))).resolves.toEqual({ format: 'chat', model: 'grok-4.6', requestsPerMinute: 50, tokensPerMinute: 50_000 })
    })

    it('refuses a deployment the resource does not have, with Azure saying so', async () => {
        await expect(probeAzureDeployment(HOST, 'k', 'gpt-9', fetcherOf(answers.missing, answers.missing))).rejects.toThrow('Azure resource has no deployment `gpt-9`')
    })

    it.each([
        ['a rate limit', () => new Response(JSON.stringify({ error: { code: '429', message: 'Rate limit is exceeded. Try again in 6 seconds.' } }), { status: 429 })],
        ['an outage', () => new Response('Service Unavailable', { status: 503 })],
        ['Claude on a subscription that keeps no data', () => new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Data retention required' } }), { status: 400 })],
    ])('records nothing when the Anthropic route answers %s, and says why', async (_, answer) => {
        const fetcher = fetcherOf(answer, () => answers.chat('gpt-5.4-mini'))
        await expect(probeAzureDeployment(HOST, 'k', 'prod-claude', fetcher)).rejects.toThrow(/Azure could not tell what this deployment is `prod-claude`: /)
        expect(fetcher).toHaveBeenCalledTimes(1)
    })

    it('sends the Anthropic probe of a classic Azure OpenAI host to its Foundry twin, and reads no twin as no Claude', async () => {
        const fetcher = vi.fn(async (url: string | URL | Request) => {
            if (String(url).includes('/anthropic/')) throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })
            return answers.chat('gpt-4.1')
        }) as unknown as typeof fetch & ReturnType<typeof vi.fn>
        await expect(probeAzureDeployment('https://acme.openai.azure.com', 'k', 'gpt-4.1', fetcher)).resolves.toMatchObject({ format: 'openai', model: 'gpt-4.1' })
        expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://acme.services.ai.azure.com/anthropic/v1/messages', 'https://acme.openai.azure.com/openai/v1/chat/completions'])
    })

    it('refuses a key Azure turns away before asking anything else', async () => {
        const fetcher = fetcherOf(answers.keyRefused)
        await expect(probeAzureDeployment(HOST, 'bad', 'gpt-5.4-mini', fetcher)).rejects.toThrow(/Azure refused the key of this resource: Access denied/)
        expect(fetcher).toHaveBeenCalledTimes(1)
    })
})

describe('a new Azure connection', () => {
    const input = (azure?: object) => createConnectionSchema.parse({ name: 'Microsoft Azure', provider: 'azure', baseUrl: HOST, models: ['gpt-5.4-mini', 'grok-4.6'], keys: { AZURE_API_KEY: 'k' }, ...(azure ? { azure } : {}) })

    it('asks each deployment typed by hand what it is', async () => {
        const fetcher = fetcherOf(answers.notClaude, () => answers.chat('gpt-5.4-mini-2026-03-17'))
        const probed = await withProbedAzureDeployments(input(), fetcher)
        expect(Object.keys(probed.azure?.deployments ?? {})).toEqual(['gpt-5.4-mini', 'grok-4.6'])
    })

    // Azure's data-plane listing (api-version 2022-12-01), as a Foundry resource answered it (23/12/2026).
    const listing = (data: object[]) => () => new Response(JSON.stringify({ data, object: 'list' }), { status: 200 })
    const deployment = (id: string, model: string, status = 'succeeded') => ({ scale_settings: { scale_type: 'standard' }, model, owner: 'organization-owner', id, status, object: 'deployment' })
    const listingFetcher = (list: () => Response, anthropic: () => Response, chat: () => Response) =>
        vi.fn(async (url: string | URL | Request) => (String(url).includes('/openai/deployments') ? list() : String(url).includes('/anthropic/') ? anthropic() : chat())) as unknown as typeof fetch & ReturnType<typeof vi.fn>
    const untyped = () => createConnectionSchema.parse({ name: 'Microsoft Azure', provider: 'azure', baseUrl: HOST, models: [], keys: { AZURE_API_KEY: 'k' } })

    it('lists the deployments with the key when none is typed, its chat models only, and asks each what it is', async () => {
        const list = listing([deployment('gpt-6.2-sol-glob-40k', 'gpt-6.2-sol'), deployment('model-router', 'model-router'), deployment('text-embedding-3-large', 'text-embedding-3-large'), deployment('mistral-ocr-4-0', 'mistral-ocr-4-0'), deployment('half-made', 'gpt-6.1-terra', 'creating')])
        const fetcher = listingFetcher(list, answers.notClaude, () => answers.chat('gpt-6.2-sol-2026-11-20'))
        const probed = await withProbedAzureDeployments(untyped(), fetcher)
        expect(probed.models).toEqual(['gpt-6.2-sol-glob-40k', 'model-router'])
        expect(Object.keys(probed.azure?.deployments ?? {})).toEqual(['gpt-6.2-sol-glob-40k', 'model-router'])
        const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
        expect(url).toBe(`${HOST}/openai/deployments?api-version=2022-12-01`)
        expect(new Headers(init.headers).get('api-key')).toBe('k')
    })

    it('asks for the names when Azure does not list the deployments, or lists no chat model', async () => {
        const gone = () => new Response(JSON.stringify({ error: { code: '404', message: 'Resource not found' } }), { status: 404 })
        await expect(withProbedAzureDeployments(untyped(), listingFetcher(gone, answers.notClaude, () => answers.chat('x')))).rejects.toThrow('Azure did not list the deployments of this resource')
        const onlyEmbeddings = listing([deployment('text-embedding-3-large', 'text-embedding-3-large')])
        await expect(withProbedAzureDeployments(untyped(), listingFetcher(onlyEmbeddings, answers.notClaude, () => answers.chat('x')))).rejects.toThrow('Azure did not list the deployments of this resource')
    })

    it('says a key Azure turns away when listing, rather than asking for names', async () => {
        await expect(withProbedAzureDeployments(untyped(), listingFetcher(answers.keyRefused, answers.notClaude, () => answers.chat('x')))).rejects.toThrow(/Azure refused the key of this resource: Access denied/)
    })

    it('does not list anything when deployments are typed', async () => {
        const fetcher = fetcherOf(answers.notClaude, () => answers.chat('gpt-5.4-mini-2026-03-17'))
        await withProbedAzureDeployments(input(), fetcher)
        expect(fetcher.mock.calls.some(([url]) => String(url).includes('/openai/deployments'))).toBe(false)
    })

    it('refuses a resource already connected, under any of its hosts, before asking Azure anything', async () => {
        const config = connectionConfigSchema.parse({ name: 'Azure prod', provider: 'azure', baseUrl: 'https://acme-foundry.openai.azure.com', models: ['gpt-5.4-mini'], createdAt: '2026-12-17T00:00:00.000Z' })
        vi.mocked(listConnections).mockResolvedValueOnce([{ id: 'az', config, env: {} }])
        const fetcher = fetcherOf(answers.claude)
        await expect(withProbedAzureDeployments(input(), fetcher)).rejects.toThrow('This Azure resource is already connected here (Azure prod)')
        expect(fetcher).not.toHaveBeenCalled()
    })

    it('takes another resource of the same subscription', async () => {
        const config = connectionConfigSchema.parse({ name: 'Azure prod', provider: 'azure', baseUrl: 'https://other-foundry.services.ai.azure.com', models: ['gpt-5.4-mini'], createdAt: '2026-12-17T00:00:00.000Z' })
        vi.mocked(listConnections).mockResolvedValueOnce([{ id: 'az', config, env: {} }])
        const described = input({ deployments: { 'gpt-5.4-mini': { format: 'openai' }, 'grok-4.6': { format: 'chat' } } })
        expect(await withProbedAzureDeployments(described, fetcherOf(answers.claude))).toBe(described)
    })

    it('asks nothing of the deployments the hub created and described', async () => {
        const fetcher = fetcherOf(answers.claude)
        const described = input({ deployments: { 'gpt-5.4-mini': { format: 'openai' }, 'grok-4.6': { format: 'chat' } } })
        expect(await withProbedAzureDeployments(described, fetcher)).toBe(described)
        expect(fetcher).not.toHaveBeenCalled()
    })

    it('asks only a deployment added later, with the key the connection holds', async () => {
        const config = connectionConfigSchema.parse({ name: 'Microsoft Azure', provider: 'azure', baseUrl: HOST, models: ['gpt-5.4-mini'], azure: { deployments: { 'gpt-5.4-mini': { format: 'openai' } } }, createdAt: '2026-12-17T00:00:00.000Z' })
        const fetcher = fetcherOf(answers.claude)
        const patch = await withProbedAzurePatch({ id: 'az', config, env: { AZURE_API_KEY: 'held' } }, { models: ['gpt-5.4-mini', 'prod-claude'] }, fetcher)
        expect(patch.azure?.deployments).toEqual({ 'gpt-5.4-mini': { format: 'openai' }, 'prod-claude': { format: 'anthropic', model: 'claude-sonnet-5-5' } })
        expect(new Headers((fetcher.mock.calls[0] as [string, RequestInit])[1].headers).get('x-api-key')).toBe('held')
    })

    it('no longer asks quota for a model deployed since', async () => {
        const config = connectionConfigSchema.parse({ name: 'Microsoft Azure', provider: 'azure', baseUrl: HOST, models: ['gpt-5.4-mini'], azure: { deployments: { 'gpt-5.4-mini': { format: 'openai' } }, unavailable: [{ model: 'claude-sonnet-5-5', reason: 'quota' }, { model: 'gpt-6.2-sol', reason: 'quota' }] }, createdAt: '2026-12-17T00:00:00.000Z' })
        const patch = await withProbedAzurePatch({ id: 'az', config, env: { AZURE_API_KEY: 'held' } }, { models: ['gpt-5.4-mini', 'prod-claude'] }, fetcherOf(answers.claude))
        expect(patch.azure?.unavailable).toEqual([{ model: 'gpt-6.2-sol', reason: 'quota' }])
    })
})
