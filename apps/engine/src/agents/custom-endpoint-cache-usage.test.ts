import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-custom-cache-usage-'))

const { afterEach, beforeEach, describe, expect, it, vi } = await import('vitest')
const { generateText, streamText } = await import('ai')
const { agentConfigSchema, connectionConfigSchema } = await import('@rerun/contracts')
const { resolveModel } = await import('./providers.js')

type LoadedAgent = import('./types.js').LoadedAgent

// Azure OpenAI caches a long prompt on its own and says so in the usage of every answer (RER-866):
// `prompt_tokens_details` over chat completions, `input_tokens_details` over Responses.
const AZURE = 'https://acme.openai.azure.com/openai/v1'

function agentOn(model: string, wire?: 'responses'): LoadedAgent {
    const config = connectionConfigSchema.parse({ name: 'azure', provider: 'custom', createdAt: new Date().toISOString(), baseUrl: AZURE, ...(wire ? { wire } : {}) })
    return {
        id: 'agent-custom',
        config: agentConfigSchema.parse({ name: 'p', provider: 'custom', model }),
        soul: '',
        install: '',
        env: {},
        resolved: { connection: { id: 'custom-cnx', config, env: { CUSTOM_API_KEY: 'az-key' } }, provider: 'custom', model },
    } as unknown as LoadedAgent
}

function chatStream(promptTokens: number, cachedTokens: number, cacheWriteTokens: number): Response {
    const chunk = (body: Record<string, unknown>) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', ...body })}\n\n`
    const sse = [
        chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: 'hi' }, finish_reason: null }] }),
        chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
        chunk({ choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5, prompt_tokens_details: { cached_tokens: cachedTokens, cache_write_tokens: cacheWriteTokens } } }),
        'data: [DONE]\n\n',
    ].join('')
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function responsesAnswer(inputTokens: number, cachedTokens: number, cacheWriteTokens: number): Response {
    const body = {
        id: 'resp_1',
        object: 'response',
        created_at: 1,
        model: 'm',
        status: 'completed',
        incomplete_details: null,
        output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi', annotations: [] }] }],
        usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: cachedTokens, cache_write_tokens: cacheWriteTokens }, output_tokens: 5, total_tokens: inputTokens + 5 },
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

const realFetch = globalThis.fetch
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
    fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
    globalThis.fetch = realFetch
})

describe('the prompt cache of a custom endpoint reaches the usage of the run', () => {
    it('over streamed chat completions, the way a coworker runs', async () => {
        fetchMock.mockResolvedValueOnce(chatStream(4_200, 0, 4_200))
        const first = streamText({ model: resolveModel(agentOn('gpt-6.2-sol-mini')).model, prompt: 'hello', maxRetries: 0 })
        const firstUsage = await first.totalUsage
        expect(firstUsage).toMatchObject({ inputTokens: 4_200, cachedInputTokens: 0, inputTokenDetails: { cacheWriteTokens: 4_200 } })

        fetchMock.mockResolvedValueOnce(chatStream(4_200, 4_096, 0))
        const second = streamText({ model: resolveModel(agentOn('gpt-6.2-sol-mini')).model, prompt: 'hello', maxRetries: 0 })
        expect(await second.totalUsage).toMatchObject({ inputTokens: 4_200, cachedInputTokens: 4_096, inputTokenDetails: { cacheReadTokens: 4_096 } })
    })

    it('over the Responses API', async () => {
        fetchMock.mockResolvedValueOnce(responsesAnswer(138_000, 118_000, 2_000))

        const { totalUsage } = await generateText({ model: resolveModel(agentOn('gpt-6.2-sol', 'responses')).model, prompt: 'hello', maxRetries: 0 })

        expect(totalUsage).toMatchObject({ inputTokens: 138_000, cachedInputTokens: 118_000, inputTokenDetails: { cacheReadTokens: 118_000, cacheWriteTokens: 2_000 } })
    })
})
