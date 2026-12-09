import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-providers-gaps-'))
process.env.RERUN_HUB_BASE_URL = 'https://hub.example.com/'
process.env.RERUN_API_KEY = 'hub-key'
process.env.RERUN_CODEX_PATH = '/opt/codex/bin/codex'
// The provider SDKs read these from the shell, and a developer routing through a gateway has them set.
delete process.env.ANTHROPIC_BASE_URL
delete process.env.OPENAI_BASE_URL

const { vi } = await import('vitest')

const codexAppServerCalls = vi.hoisted(() => [] as Array<{ defaultSettings: Record<string, any> }>)

vi.mock('ai-sdk-provider-codex-cli', async importOriginal => {
    const original = await importOriginal<typeof import('ai-sdk-provider-codex-cli')>()
    return {
        ...original,
        createCodexAppServer: (options: Parameters<typeof original.createCodexAppServer>[0]) => {
            codexAppServerCalls.push(options as { defaultSettings: Record<string, any> })
            return original.createCodexAppServer(options)
        },
    }
})

const codexCli = vi.hoisted(() => ({ hasAgentsSwitch: false }))

vi.mock('../runtime/codex-cli.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../runtime/codex-cli.js')>()),
    codexHasAgentsSwitch: () => codexCli.hasAgentsSwitch,
}))

const claudeCalls = vi.hoisted(() => [] as Array<{ defaultSettings: Record<string, any> }>)

vi.mock('ai-sdk-provider-claude-code', async importOriginal => {
    const original = await importOriginal<typeof import('ai-sdk-provider-claude-code')>()
    return {
        ...original,
        createClaudeCode: (options: Parameters<typeof original.createClaudeCode>[0]) => {
            claudeCalls.push(options as { defaultSettings: Record<string, any> })
            return original.createClaudeCode(options)
        },
    }
})

const { afterEach, beforeEach, describe, expect, it } = await import('vitest')
const { generateText, stepCountIs, streamText, tool } = await import('ai')
const { z } = await import('zod')
const { agentConfigSchema, connectionConfigSchema } = await import('@rerun/contracts')
const { CLAUDE_COMPACTION_ENV, CLAUDE_HARNESS_ENV, CODEX_HARNESS_OVERRIDES, CODEX_ONE_SHOT_INSTRUCTIONS, modelFor, resolveModel } = await import('./providers.js')
const { applyCaching } = await import('./caching.js')
const { codexHomeDir, workspaceDir } = await import('../config/paths.js')

type Provider = import('@rerun/contracts').Provider

function agentOn(provider: Provider, model: string, keys: Record<string, string> | null, connectionExtra: Record<string, unknown> = {}) {
    const connection = keys
        ? { id: `${provider}-cnx`, config: connectionConfigSchema.parse({ name: provider, provider, createdAt: new Date().toISOString(), ...connectionExtra }), env: keys }
        : null
    return {
        id: `agent-${provider}`,
        config: agentConfigSchema.parse({ name: 'p', provider, model }),
        soul: '',
        install: '',
        env: { AGENT_SECRET: 's' },
        resolved: { connection, provider, model },
    } as any
}

const CHAT_COMPLETION = {
    id: 'c1',
    object: 'chat.completion',
    created: 1,
    model: 'm',
    choices: [{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
}

const RESPONSES_ANSWER = {
    id: 'resp_1',
    object: 'response',
    created_at: 1,
    model: 'm',
    status: 'completed',
    incomplete_details: null,
    output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi', annotations: [] }] }],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
}

const ANTHROPIC_MESSAGE = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-4-8',
    content: [{ type: 'text', text: 'hi' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
}

const GEMINI_RESPONSE = {
    candidates: [{ content: { parts: [{ text: 'hi' }], role: 'model' }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
}

const realFetch = globalThis.fetch
let fetchMock: ReturnType<typeof vi.fn>

function respondWith(body: unknown): void {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }))
}

function sent(call = 0) {
    const [url, init] = fetchMock.mock.calls[call] as [string | URL, RequestInit]
    return { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) }
}

beforeEach(() => {
    fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    codexAppServerCalls.length = 0
    claudeCalls.length = 0
    codexCli.hasAgentsSwitch = false
})

afterEach(() => {
    globalThis.fetch = realFetch
    delete process.env.ANTHROPIC_API_KEY
})

describe('resolveModel over the OpenAI chat format', () => {
    it('sends the keyless rerun provider through the hub proxy with the box key and the coworker, asking for reasoning', async () => {
        respondWith(CHAT_COMPLETION)
        const agent = agentOn('rerun', 'rerun-max', null)
        const resolved = resolveModel(agent)

        await generateText({ model: resolved.model, prompt: 'hello' })

        const request = sent()
        expect(request.url).toBe('https://hub.example.com/api/llm/chat/completions')
        expect(request.headers.get('authorization')).toBe('Bearer hub-key')
        expect(request.headers.get('x-rerun-agent')).toBe(agent.id)
        expect(request.body.model).toBe('rerun-max')
        expect(request.body.reasoning).toEqual({ enabled: true })
        await expect(resolved.close()).resolves.toBeUndefined()
        expect(resolved.contextUsage).toBeUndefined()
    })

    it("sends openrouter to the connection's own router with its key, trailing slashes dropped", async () => {
        respondWith(CHAT_COMPLETION)
        const agent = agentOn('openrouter', 'acme/large', { OPENROUTER_API_KEY: 'or-key' }, { baseUrl: 'https://router.example.com/api/v1//' })

        await generateText({ model: resolveModel(agent).model, prompt: 'hello' })

        const request = sent()
        expect(request.url).toBe('https://router.example.com/api/v1/chat/completions')
        expect(request.headers.get('authorization')).toBe('Bearer or-key')
        expect(request.body.model).toBe('acme/large')
    })

    it('hands an API key provider the plain registry model, with nothing to close', async () => {
        respondWith(ANTHROPIC_MESSAGE)
        const resolved = resolveModel(agentOn('anthropic', 'claude-opus-4-8', { ANTHROPIC_API_KEY: 'ant-key' }))

        await generateText({ model: resolved.model, prompt: 'hello' })

        expect(sent().headers.get('x-api-key')).toBe('ant-key')
        expect(sent().body.model).toBe('claude-opus-4-8')
        await expect(resolved.close()).resolves.toBeUndefined()
    })

    it('falls back to openrouter.ai when the connection names no router', async () => {
        respondWith(CHAT_COMPLETION)

        await generateText({ model: resolveModel(agentOn('openrouter', 'acme/large', { OPENROUTER_API_KEY: 'or-key' })).model, prompt: 'hello' })

        expect(sent().url).toBe('https://openrouter.ai/api/v1/chat/completions')
    })
})

describe("resolveModel on OpenAI's own API", () => {
    it('sends the request to the regional host the connection names, trailing slash dropped', async () => {
        respondWith(RESPONSES_ANSWER)
        const agent = agentOn('openai', 'gpt-6.1-terra', { OPENAI_API_KEY: 'sk-proj-eu' }, { baseUrl: 'https://eu.api.openai.com/v1/' })

        await generateText({ model: resolveModel(agent).model, prompt: 'hello' })

        expect(sent().url).toBe('https://eu.api.openai.com/v1/responses')
        expect(sent().headers.get('authorization')).toBe('Bearer sk-proj-eu')
    })

    it('stays on api.openai.com when the connection names no host', async () => {
        respondWith(RESPONSES_ANSWER)

        await generateText({ model: resolveModel(agentOn('openai', 'gpt-6.1-terra', { OPENAI_API_KEY: 'sk-proj' })).model, prompt: 'hello' })

        expect(sent().url).toBe('https://api.openai.com/v1/responses')
    })
})

describe('resolveModel on a custom endpoint', () => {
    it("sends the request to the endpoint's own address, in plain OpenAI chat with none of OpenRouter's fields", async () => {
        respondWith(CHAT_COMPLETION)
        const agent = agentOn('custom', 'llama3.3:70b', { CUSTOM_API_KEY: 'lk-1' }, { baseUrl: 'http://ollama.lan:11434/v1/' })

        await generateText({ model: resolveModel(agent).model, prompt: 'hello', providerOptions: applyCaching('custom', { system: { stable: 's', volatile: '' }, messages: [], sessionId: 's1', model: 'llama3.3:70b' }).providerOptions })

        const request = sent()
        expect(request.url).toBe('http://ollama.lan:11434/v1/chat/completions')
        expect(request.headers.get('authorization')).toBe('Bearer lk-1')
        expect(request.body.model).toBe('llama3.3:70b')
        for (const field of ['reasoning', 'usage', 'provider', 'prompt_cache_key']) expect(request.body).not.toHaveProperty(field)
        expect(JSON.stringify(request.body)).not.toContain('cache_control')
        // A local model can read its prompt for longer than the five minutes Node waits for headers.
        expect((fetchMock.mock.calls[0] as [string, RequestInit & { dispatcher?: unknown }])[1].dispatcher).toBeDefined()
    })

    it('runs a keyless local server, which ignores the placeholder the SDK insists on', async () => {
        respondWith(CHAT_COMPLETION)

        await generateText({ model: resolveModel(agentOn('custom', 'qwen3:4b', {}, { baseUrl: 'http://localhost:11434/v1' })).model, prompt: 'hello' })

        expect(sent().url).toBe('http://localhost:11434/v1/chat/completions')
        expect(sent().headers.get('authorization')).toBe('Bearer none')
    })

    it('serves the one-shot calls from the same endpoint', async () => {
        respondWith(CHAT_COMPLETION)

        await generateText({ model: modelFor(agentOn('custom', 'qwen3:4b', {}, { baseUrl: 'http://localhost:11434/v1' })), prompt: 'summarise' })

        expect(sent().url).toBe('http://localhost:11434/v1/chat/completions')
        expect(sent().body.reasoning).toBeUndefined()
    })
})

// Azure AI Foundry's reasoning models (RER-617): over chat completions they apply their own reasoning
// effort and refuse any tool alongside it, which a run always has. Over Responses they take both.
describe('resolveModel on an Azure endpoint serving a reasoning model', () => {
    const AZURE = 'https://acme.openai.azure.com/openai/v1'
    const AZURE_REFUSAL = "Function tools with reasoning_effort are not supported for gpt-6.2-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."
    const lookup = tool({ description: 'Look a word up', inputSchema: z.object({ word: z.string() }), execute: async () => 'found' })

    beforeEach(() => {
        fetchMock.mockImplementation(async (url: string | URL, init: RequestInit) => {
            const body = JSON.parse(String(init.body)) as { tools?: unknown[] }
            if (String(url).endsWith('/chat/completions') && body.tools?.length) {
                return new Response(JSON.stringify({ error: { message: AZURE_REFUSAL, type: 'invalid_request_error', code: 'unsupported_parameter' } }), { status: 400, headers: { 'Content-Type': 'application/json' } })
            }
            const answer = String(url).endsWith('/responses') ? RESPONSES_ANSWER : CHAT_COMPLETION
            return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })
        })
    })

    // The endpoint remembers by model, so each test below runs a model of its own.
    const urlsSent = () => fetchMock.mock.calls.map(([url]) => String(url))

    it('moves to the Responses API on its own when chat completions refuses the model, and stays there for that model', async () => {
        const agent = agentOn('custom', 'gpt-6.1-terra', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        const { text } = await generateText({ model: resolveModel(agent).model, prompt: 'what day is it?', tools: { lookup }, maxRetries: 0 })

        expect(text).toBe('hi')
        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`, `${AZURE}/responses`])
        expect(sent(1).body).toMatchObject({ model: 'gpt-6.1-terra', store: false })
        expect(sent(1).body.tools).toEqual([expect.objectContaining({ type: 'function', name: 'lookup' })])

        fetchMock.mockClear()
        await generateText({ model: modelFor(agent), prompt: 'summarise', maxRetries: 0 })

        expect(urlsSent()).toEqual([`${AZURE}/responses`])
    })

    it('keeps the other models of the same endpoint on chat completions', async () => {
        await generateText({ model: resolveModel(agentOn('custom', 'gpt-6.2-sol-mini', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })).model, prompt: 'what day is it?', tools: { lookup }, maxRetries: 0 })
        fetchMock.mockClear()

        await generateText({ model: resolveModel(agentOn('custom', 'mistral-large-4-latest', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })).model, prompt: 'hello', maxRetries: 0 })

        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`])
    })

    it('leaves any other refusal as it is, without trying the Responses API', async () => {
        const unsupportedEffort = "reasoning_effort 'low' is not supported, use 'none' or 'high'"
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: unsupportedEffort, type: 'invalid_request_error' } }), { status: 400, headers: { 'Content-Type': 'application/json' } }))
        const agent = agentOn('custom', 'Mistral-Large-3', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        await expect(generateText({ model: resolveModel(agent).model, prompt: 'hello', maxRetries: 0 })).rejects.toThrow(unsupportedEffort)
        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`])
    })

    it('leaves a server error as it is, even one that names /responses', async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'upstream /responses failed' } }), { status: 500, headers: { 'Content-Type': 'application/json' } }))
        const agent = agentOn('custom', 'DeepSeek-V4-Flash', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        await expect(generateText({ model: resolveModel(agent).model, prompt: 'hello', maxRetries: 0 })).rejects.toThrow('upstream /responses failed')
        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`])
    })

    // The Responses API answers whatever the `beforeEach` does not: a stream, or a missing route.
    const responsesAnswers = (answer: () => Response) => {
        const chatOrJson = fetchMock.getMockImplementation() as (url: string | URL, init: RequestInit) => Promise<Response>
        fetchMock.mockImplementation(async (url: string | URL, init: RequestInit) => (String(url).endsWith('/responses') ? answer() : chatOrJson(url, init)))
    }

    it('moves a streamed run to the Responses API, the way a coworker runs', async () => {
        responsesAnswers(() => new Response(readFileSync(resolve(import.meta.dirname, '__fixtures__/opencode/responses-go.sse'), 'utf8'), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
        const agent = agentOn('custom', 'gpt-6.2-sol-stream', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        const result = streamText({ model: resolveModel(agent).model, prompt: 'what day is it?', tools: { lookup }, maxRetries: 0 })

        expect(await result.text).toBe('Hello from Luna.')
        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`, `${AZURE}/responses`])
    })

    it('keeps the refusal of chat and stays on chat when the server has no /responses', async () => {
        responsesAnswers(() => new Response('Not Found', { status: 404 }))
        const agent = agentOn('custom', 'gpt-6.2-sol-gateway', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        await expect(generateText({ model: resolveModel(agent).model, prompt: 'what day is it?', tools: { lookup }, maxRetries: 0 })).rejects.toThrow(AZURE_REFUSAL)
        fetchMock.mockClear()
        await generateText({ model: modelFor(agent), prompt: 'summarise', maxRetries: 0 })

        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`])
    })

    it('also moves on a 404 that points at /responses, as OpenAI answers a Responses-only model', async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'This model is only supported in v1/responses and not in v1/chat/completions.', type: 'invalid_request_error' } }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
        const agent = agentOn('custom', 'gpt-6.2-astra-pro', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE })

        const { text } = await generateText({ model: resolveModel(agent).model, prompt: 'hello', maxRetries: 0 })

        expect(text).toBe('hi')
        expect(urlsSent()).toEqual([`${AZURE}/chat/completions`, `${AZURE}/responses`])
    })

    it('runs with its tools over the Responses API, kept out of the provider store and at the effort the model picks', async () => {
        const agent = agentOn('custom', 'gpt-6.2-sol', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE, wire: 'responses' })

        const { text } = await generateText({ model: resolveModel(agent).model, prompt: 'what day is it?', tools: { lookup } })

        const request = sent()
        expect(text).toBe('hi')
        expect(request.url).toBe(`${AZURE}/responses`)
        expect(request.headers.get('authorization')).toBe('Bearer az-key')
        expect(request.body.model).toBe('gpt-6.2-sol')
        expect(request.body.tools).toEqual([expect.objectContaining({ type: 'function', name: 'lookup' })])
        expect(request.body.store).toBe(false)
        expect(request.body).not.toHaveProperty('reasoning')
    })

    it('serves the one-shot calls over the Responses API too', async () => {
        await generateText({ model: modelFor(agentOn('custom', 'gpt-6.2-sol', { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE, wire: 'responses' })), prompt: 'summarise' })

        expect(sent().url).toBe(`${AZURE}/responses`)
    })

    // A step that called a tool, its thought encrypted or not, then the answer the next step gives.
    const runTwoSteps = async (model: string, encryptedContent: string | null) => {
        const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], ...(encryptedContent ? { encrypted_content: encryptedContent } : {}) }
        const toolStep = { ...RESPONSES_ANSWER, output: [reasoning, { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup', arguments: '{"word":"day"}', status: 'completed' }] }
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(toolStep), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        const agent = agentOn('custom', model, { CUSTOM_API_KEY: 'az-key' }, { baseUrl: AZURE, wire: 'responses' })

        await generateText({ model: resolveModel(agent).model, prompt: 'what day is it?', tools: { lookup }, stopWhen: stepCountIs(2) })

        const [, init] = fetchMock.mock.calls[1] as [string | URL, RequestInit]
        return (JSON.parse(String(init.body)) as { input: Array<Record<string, unknown>> }).input
    }

    it('leaves out of the next step a thought that came back without its encrypted content, with the ids that point at it', async () => {
        const input = await runTwoSteps('model-router', null)

        expect(input.some(item => item.type === 'reasoning')).toBe(false)
        expect(JSON.stringify(input)).not.toContain('rs_1')
        expect(input.find(item => item.type === 'function_call')).not.toHaveProperty('id')
        expect(input.find(item => item.type === 'function_call_output')).toMatchObject({ call_id: 'call_1' })
    })

    it('sends an encrypted thought back to the next step', async () => {
        const input = await runTwoSteps('gpt-6.2-sol', 'enc-1')

        expect(input).toContainEqual(expect.objectContaining({ type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-1' }))
    })
})

describe('modelFor', () => {
    // Reasoning is asked for only where a thought can be shown: a one-shot call has no one to show it to.
    it('reaches the hub without the reasoning request on a one-shot call', async () => {
        respondWith(CHAT_COMPLETION)

        await generateText({ model: modelFor(agentOn('rerun', 'rerun-max', null)), prompt: 'summarise' })

        const request = sent()
        expect(request.url).toBe('https://hub.example.com/api/llm/chat/completions')
        expect(request.body.reasoning).toBeUndefined()
    })

    it('takes the model from the override but always the provider the agent resolved to', async () => {
        respondWith(CHAT_COMPLETION)

        await generateText({ model: modelFor(agentOn('rerun', 'rerun-max', null), { provider: 'openai', model: 'rerun-mini' }), prompt: 'summarise' })

        const request = sent()
        expect(request.url).toBe('https://hub.example.com/api/llm/chat/completions')
        expect(request.body.model).toBe('rerun-mini')
    })

    it('signs an anthropic call with the key of the connection', async () => {
        respondWith(ANTHROPIC_MESSAGE)

        await generateText({ model: modelFor(agentOn('anthropic', 'claude-opus-4-8', { ANTHROPIC_API_KEY: 'ant-key' })), prompt: 'hello' })

        const request = sent()
        expect(request.url).toBe('https://api.anthropic.com/v1/messages')
        expect(request.headers.get('x-api-key')).toBe('ant-key')
    })

    it('signs an openai call with the key of the connection', async () => {
        respondWith({})

        // Only the outgoing request matters here, not parsing a Responses API payload.
        await generateText({ model: modelFor(agentOn('openai', 'gpt-5', { OPENAI_API_KEY: 'oa-key' })), prompt: 'hello', maxRetries: 0 }).catch(() => undefined)

        const request = sent()
        expect(request.url).toBe('https://api.openai.com/v1/responses')
        expect(request.headers.get('authorization')).toBe('Bearer oa-key')
    })

    it('accepts the older GOOGLE_API_KEY name for a google connection', async () => {
        respondWith(GEMINI_RESPONSE)

        await generateText({ model: modelFor(agentOn('google', 'gemini-2.5-pro', { GOOGLE_API_KEY: 'g-key' })), prompt: 'hello' })

        expect(sent().headers.get('x-goog-api-key')).toBe('g-key')
    })

    // The comment on connectionEnv promises an agent with no connection fails rather than borrowing
    // an ambient key. The Anthropic SDK reads ANTHROPIC_API_KEY from process.env when apiKey is
    // undefined, so that promise only holds while the engine process carries no such variable.
    it('lets an agent with no connection fall through to an ambient ANTHROPIC_API_KEY', async () => {
        process.env.ANTHROPIC_API_KEY = 'ambient-key'
        respondWith(ANTHROPIC_MESSAGE)

        await generateText({ model: modelFor(agentOn('anthropic', 'claude-opus-4-8', null)), prompt: 'hello' })

        expect(sent().headers.get('x-api-key')).toBe('ambient-key')
    })

    it('builds the codex exec transport for one-shot calls, in the connection home', () => {
        const model = modelFor(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' })) as any

        expect(model.modelId).toBe('gpt-5.5')
        expect(model.settings).toMatchObject({
            approvalMode: 'never',
            sandboxMode: 'danger-full-access',
            skipGitRepoCheck: true,
            codexPath: '/opt/codex/bin/codex',
            cwd: workspaceDir('agent-codex'),
            configOverrides: { ...CODEX_HARNESS_OVERRIDES, instructions: CODEX_ONE_SHOT_INSTRUCTIONS },
        })
        expect(model.settings.env).toMatchObject({ CODEX_HOME: codexHomeDir('codex-cnx'), AGENT_SECRET: 's', RERUN_WORKSPACE: workspaceDir('agent-codex'), PATH: expect.stringContaining(process.env.PATH!) })
        expect(model.settings.env).toMatchObject({ RERUN_API_KEY: '', RERUN_HUB_BASE_URL: '', RERUN_DATA_DIR: '' })
    })

    it('reopens the named claude built-ins for that call alone', () => {
        const model = modelFor(agentOn('claude', 'opus', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth' }), undefined, undefined, undefined, { claudeTools: ['WebSearch'] }) as any
        expect(model.settings.tools).toEqual(['WebSearch'])
        expect(model.settings).not.toHaveProperty('systemPrompt')
    })
})

describe('resolveModel on the claude subscription', () => {
    it('runs the CLI on the connection token, never on an API key, with the harness switched off', () => {
        resolveModel(agentOn('claude', 'opus', { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token' }), undefined, undefined, undefined, { system: 'You are Rerun.' })
        const settings = claudeCalls[0]!.defaultSettings

        expect(settings.systemPrompt).toBe('You are Rerun.')
        expect(settings.cwd).toBe(workspaceDir('agent-claude'))
        expect(settings.tools).toEqual(['ToolSearch', 'WebSearch'])
        expect(settings.persistSession).toBe(false)
        expect(settings.env).toMatchObject({ ...CLAUDE_HARNESS_ENV, ...CLAUDE_COMPACTION_ENV, CLAUDE_CODE_OAUTH_TOKEN: 'oauth-token', MCP_TOOL_TIMEOUT: '3600000', AGENT_SECRET: 's' })
        expect(settings.env.ANTHROPIC_API_KEY).toBeUndefined()
        expect(settings).not.toHaveProperty('mcpServers')
    })

    it('exposes the bridged tools and reports no context occupancy before the run', () => {
        const tools = { fs_read: tool({ description: 'read', inputSchema: z.object({ path: z.string() }), execute: async () => 'ok' }) }
        const resolved = resolveModel(agentOn('claude', 'opus', { CLAUDE_CODE_OAUTH_TOKEN: 't' }), undefined, tools)
        const settings = claudeCalls[0]!.defaultSettings

        expect(settings.allowedTools).toEqual(['mcp__rerun__fs_read'])
        expect(Object.keys(settings.mcpServers)).toEqual(['rerun'])
        expect(resolved.contextUsage?.()).toBeUndefined()
    })

    it('opens only the tool search for an agent without the web', () => {
        const agent = agentOn('claude', 'opus', { CLAUDE_CODE_OAUTH_TOKEN: 't' })
        agent.config.tools.web = false
        resolveModel(agent)
        expect(claudeCalls[0]!.defaultSettings.tools).toEqual(['ToolSearch'])
    })

    it('sends an empty token rather than none for a claude agent without a connection', () => {
        resolveModel(agentOn('claude', 'opus', null))
        const settings = claudeCalls[0]!.defaultSettings
        expect(settings.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('')
    })
})

describe('resolveModel on the codex subscription', () => {
    it('closes the native sub-agents of a Codex that knows the switch, on both transports', () => {
        codexCli.hasAgentsSwitch = true
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }), {}, {}, [], { system: 'You are Rerun.' })
        const oneShot = modelFor(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' })) as any

        expect(codexAppServerCalls[0]!.defaultSettings.configOverrides['agents.enabled']).toBe(false)
        expect(oneShot.settings.configOverrides['agents.enabled']).toBe(false)
    })

    it('leaves the switch out for an older Codex, which would refuse to start on it', () => {
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }), {}, {}, [], { system: 'You are Rerun.' })
        const oneShot = modelFor(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' })) as any

        expect(codexAppServerCalls[0]!.defaultSettings.configOverrides).not.toHaveProperty('agents.enabled')
        expect(oneShot.settings.configOverrides).not.toHaveProperty('agents.enabled')
    })

    it('streams through the app-server, with the run prompt as its base instructions', async () => {
        const tools = { fs_read: tool({ description: 'read', inputSchema: z.object({ path: z.string() }), execute: async () => 'ok' }) }
        const resolved = resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }), { model: 'gpt-5.5-mini' }, tools, [], { system: 'You are Rerun.' })

        expect((resolved.model as any).modelId).toBe('gpt-5.5-mini')
        expect(codexAppServerCalls).toHaveLength(1)
        const settings = codexAppServerCalls[0]!.defaultSettings
        expect(settings).toMatchObject({ baseInstructions: 'You are Rerun.', approvalPolicy: 'never', threadMode: 'persistent', codexPath: '/opt/codex/bin/codex', minCodexVersion: '0.144.0' })
        expect(settings.env.CODEX_HOME).toBe(codexHomeDir('codex-cnx'))
        expect(settings.configOverrides).not.toHaveProperty('instructions')
        expect(settings.configOverrides).toMatchObject({ ...CODEX_HARNESS_OVERRIDES, web_search: 'live', prefix_mcp_tool_names: true, 'mcp_servers.rerun.tool_timeout_sec': 3600, model_reasoning_summary: 'auto' })
        expect(Object.keys(settings.mcpServers)).toEqual(['rerun'])
        expect(resolved.contextUsage).toBeTypeOf('function')
        await expect(resolved.close()).resolves.toBeUndefined()
    })

    it('runs its own shell with full access in a conversation, and in a sandbox that writes nowhere in a check-in', () => {
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }))
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }), undefined, undefined, [], { readOnly: true })
        expect(codexAppServerCalls.map(call => call.defaultSettings.sandboxPolicy)).toEqual(['danger-full-access', 'read-only'])
    })

    it('lets a check-in call the Rerun tools, and declines anything else Codex asks to do there', async () => {
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }))
        resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }), undefined, undefined, [], { readOnly: true })
        const [conversation, checkin] = codexAppServerCalls.map(call => call.defaultSettings)
        expect(conversation).toMatchObject({ approvalPolicy: 'never', autoApprove: true })
        expect(checkin).toMatchObject({ approvalPolicy: 'on-request', autoApprove: false })
        const elicitation = (kind: string, serverName = 'rerun') => ({ id: 1, method: 'mcpServer/elicitation/request' as const, params: { threadId: 't', serverName, _meta: { codex_approval_kind: kind } } })
        await expect(checkin.serverRequests.onMcpElicitation(elicitation('mcp_tool_call'))).resolves.toEqual({ action: 'accept', content: {} })
        await expect(checkin.serverRequests.onMcpElicitation(elicitation('other'))).resolves.toBeUndefined()
        await expect(checkin.serverRequests.onMcpElicitation(elicitation('mcp_tool_call', 'other'))).resolves.toBeUndefined()
        expect(checkin.serverRequests.onCommandExecutionApproval).toBeUndefined()
    })

    it('runs a read-only coworker in the sandbox that writes nowhere, its relayed apps approved with the Rerun tools', async () => {
        const agent = agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' })
        agent.config.readOnly = true
        const relay = { agentId: agent.id, name: 'github', tools: [], call: async () => ({ content: [] }) }
        resolveModel(agent, undefined, undefined, [{ name: 'github', args: [], env: {}, headers: {}, relay, relayHttp: { url: 'http://127.0.0.1:1/github', bearerToken: 'b' } }])
        const settings = codexAppServerCalls[0]!.defaultSettings
        expect(settings).toMatchObject({ sandboxPolicy: 'read-only', approvalPolicy: 'on-request', autoApprove: false })
        const elicitation = (serverName: string) => ({ id: 1, method: 'mcpServer/elicitation/request' as const, params: { threadId: 't', serverName, _meta: { codex_approval_kind: 'mcp_tool_call' } } })
        await expect(settings.serverRequests.onMcpElicitation(elicitation('github'))).resolves.toEqual({ action: 'accept', content: {} })
        await expect(settings.serverRequests.onMcpElicitation(elicitation('other'))).resolves.toBeUndefined()
    })

    it('keeps the web search off for an agent without the web', () => {
        const agent = agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' })
        agent.config.tools.web = false
        resolveModel(agent)
        expect(codexAppServerCalls[0]!.defaultSettings.configOverrides.web_search).toBe('disabled')
    })

    it("keeps Codex's own instructions when the run passes no prompt", async () => {
        const resolved = resolveModel(agentOn('codex', 'gpt-5.5', { CODEX_OAUTH_TOKEN: 't' }))
        expect(codexAppServerCalls[0]!.defaultSettings).not.toHaveProperty('baseInstructions')
        await resolved.close()
    })

    // Every agent on the keyless box shares the Rerun home rather than one of its own.
    it('falls back to the rerun connection home for a codex agent without a connection', async () => {
        const resolved = resolveModel(agentOn('codex', 'gpt-5.5', null))
        expect(codexAppServerCalls[0]!.defaultSettings.env.CODEX_HOME).toBe(codexHomeDir('rerun'))
        await resolved.close()
    })
})
