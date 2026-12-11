import { vi } from 'vitest'

// The fakes shared by the tests of `prepareRunHistory`: each test file hoists its own `vi.mock` calls and
// builds them from these factories, so the mocks live once while every file keeps its own module graph.

export type Row = { id: string; role: string; contentJson: string; createdAt: string }

export const SUMMARY = '## Historical Task Snapshot\nCondensed history.'

export const CHUNK = 40_000

export function createCompactState() {
    return {
        rows: [] as Row[],
        checkpoint: null as null | { summaryJson: string; throughCreatedAt: string },
        afterArgs: [] as Array<{ id: string; createdAt: string } | undefined>,
        saved: [] as unknown[],
        summary: `  ${SUMMARY}  ` as string | Error,
        prompts: [] as Array<Record<string, unknown>>,
        cliAuth: [] as Array<{ provider: string; beforeSummary: number }>,
        steps: [] as Array<Record<string, unknown>>,
        providerMetadata: undefined as Record<string, Record<string, never>> | undefined,
        reasoningTokens: 0,
        refusesTemperature: false,
        lastRun: undefined as undefined | { id: string; model: string; provider: string; finishedAt: string; usageJson: string | null },
        lastStep: undefined as undefined | { inputTokens: number; outputTokens: number },
    }
}

export type CompactState = ReturnType<typeof createCompactState>

export function resetCompactState(state: CompactState) {
    Object.assign(state, createCompactState())
}

// These tests size their histories at four characters to the token; what each model really counts
// is checked against real requests in estimate.calibration.test.ts.
export async function estimateMock(importOriginal: () => Promise<typeof import('../estimate.js')>) {
    return { ...(await importOriginal()), modelCharsPerToken: () => 4 }
}

export async function providersMock(state: CompactState) {
    const { MockLanguageModelV3 } = await import('ai/test')
    return {
        modelFor: () =>
            new MockLanguageModelV3({
                doGenerate: async options => {
                    state.prompts.push(options as unknown as Record<string, unknown>)
                    if (state.summary instanceof Error) throw state.summary
                    if (state.refusesTemperature && options.temperature !== undefined) throw new Error("Unsupported parameter: 'temperature' is not supported with this model.")
                    // A reasoning model counts its thought in the output: past the ceiling, it never gets to write.
                    if (state.reasoningTokens && (options.maxOutputTokens ?? Infinity) <= state.reasoningTokens) {
                        return {
                            content: [{ type: 'reasoning', text: 'thinking…' }],
                            finishReason: { unified: 'length', raw: 'length' },
                            usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: options.maxOutputTokens, text: 0, reasoning: options.maxOutputTokens } },
                            warnings: [],
                        }
                    }
                    return {
                        content: [{ type: 'text', text: state.summary }],
                        finishReason: { unified: 'stop', raw: 'stop' },
                        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } },
                        warnings: [],
                        ...(state.providerMetadata ? { providerMetadata: state.providerMetadata } : {}),
                    }
                },
            }),
    }
}

export function cliAuthMock(state: CompactState) {
    return {
        ensureCliAuth: async (provider: string) => {
            state.cliAuth.push({ provider, beforeSummary: state.prompts.length })
            return () => {}
        },
    }
}

export function messagesMock(state: CompactState) {
    return {
        listMessagesAfter: async (_agentId: string, _sessionId: string, after?: { id: string; createdAt: string }) => {
            state.afterArgs.push(after)
            return state.rows
        },
    }
}

export function telemetryMock(state: CompactState) {
    return {
        insertRunStep: async (_agentId: string, row: Record<string, unknown>) => {
            state.steps.push(row)
        },
        lastConversationStep: async () => state.lastStep,
    }
}

export function runsMock(state: CompactState) {
    return { latestFinishedRun: async () => state.lastRun }
}

export function checkpointsMock(state: CompactState) {
    return {
        getLatestCheckpoint: async () => state.checkpoint,
        saveCheckpoint: async (_agentId: string, _sessionId: string, input: unknown) => {
            state.saved.push(input)
            return input
        },
    }
}

export function row(index: number, role: string, content: unknown): Row {
    return { id: `m${index}`, role, contentJson: JSON.stringify(content), createdAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z` }
}

export function longHistory(): Row[] {
    const rows = [
        row(0, 'user', [
            { type: 'text', text: 'first question ' + 'x'.repeat(CHUNK) },
            { type: 'text', text: '<relevant_memories>\n- (fact) RECALLED MEMORY\n</relevant_memories>', providerOptions: { rerun: { context: true } } },
        ]),
        row(1, 'assistant', [
            { type: 'text', text: 'Listing files.' },
            { type: 'tool-call', toolCallId: 'c1', toolName: 'shell_exec', input: { command: 'ls' } },
        ]),
        row(2, 'tool', [{ type: 'tool-result', toolCallId: 'c1', toolName: 'shell_exec', output: { type: 'json', value: 'y'.repeat(CHUNK) } }]),
        row(3, 'assistant', [
            { type: 'reasoning', text: 'SECRET THOUGHT' },
            { type: 'text', text: 'z'.repeat(CHUNK) },
        ]),
    ]
    for (let i = 4; i < 12; i++) rows.push(row(i, i % 2 ? 'assistant' : 'user', `${i}`.padEnd(CHUNK, '.')))
    return rows
}

export function context(model = 'gpt-4o', extra: Record<string, unknown> = {}) {
    const writes: Array<{ type: string; id: string; data: Record<string, unknown> }> = []
    const logger = { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }
    const ctx = { agent: { id: 'compact-agent', resolved: { provider: 'openai', model, connection: null } }, sessionId: 'sess', provider: 'openai', model, logger, writer: { write: (chunk: never) => writes.push(chunk) }, ...extra } as never
    return { ctx, writes, logger }
}
