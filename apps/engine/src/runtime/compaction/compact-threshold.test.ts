import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'
import type { Row } from './__fixtures__/compact-setup.js'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-compact-'))
process.env.RERUN_API_KEY = ''

const state = await vi.hoisted(async () => (await import('./__fixtures__/compact-setup.js')).createCompactState())
vi.mock('./estimate.js', async importOriginal => (await import('./__fixtures__/compact-setup.js')).estimateMock(importOriginal))
vi.mock('../../agents/providers.js', async () => (await import('./__fixtures__/compact-setup.js')).providersMock(state))
vi.mock('../../connections/cli-auth.js', async () => (await import('./__fixtures__/compact-setup.js')).cliAuthMock(state))
vi.mock('../../db/repos/messages.js', async () => (await import('./__fixtures__/compact-setup.js')).messagesMock(state))
vi.mock('../../db/repos/telemetry.js', async () => (await import('./__fixtures__/compact-setup.js')).telemetryMock(state))
vi.mock('../../db/repos/runs.js', async () => (await import('./__fixtures__/compact-setup.js')).runsMock(state))
vi.mock('../../db/repos/checkpoints.js', async () => (await import('./__fixtures__/compact-setup.js')).checkpointsMock(state))

const { afterEach, describe, expect, it } = await import('vitest')
const { prepareRunHistory } = await import('./compact.js')
const { CHUNK, context, longHistory, resetCompactState, row, SUMMARY } = await import('./__fixtures__/compact-setup.js')
const { codexThreadToResume, forgetCodexThread, rememberCodexThread } = await import('../../agents/codex-threads.js')

afterEach(() => resetCompactState(state))

// When a conversation is summarised: the model's window, the estimate and the measure of the last run.
describe('prepareRunHistory', () => {
    it('returns the history as stored when the model window is unknown', async () => {
        state.rows = longHistory()
        const { ctx, writes } = context('no-such-model')

        const history = await prepareRunHistory(ctx, 'system')

        expect(history).toHaveLength(12)
        expect(state.afterArgs).toEqual([undefined])
        expect(state.prompts).toHaveLength(0)
        expect(writes).toHaveLength(0)
    })

    // RER-314: an earlier summary has no copy to read again, a cut tool result does.
    it('keeps the earlier summary whole and cuts the tool results to make room', async () => {
        const prior = `## Historical Task Snapshot\nPRIOR ${'s'.repeat(100_000)} END OF PRIOR`
        state.checkpoint = { summaryJson: JSON.stringify({ role: 'user', content: prior }), throughCreatedAt: 't' }
        state.rows = [
            row(0, 'user', 'go on'),
            ...Array.from({ length: 8 }, (_, i) => [
                row(1 + 2 * i, 'assistant', [{ type: 'tool-call', toolCallId: `c${i}`, toolName: 'shell_exec', input: { command: `step ${i}` } }]),
                row(2 + 2 * i, 'tool', [{ type: 'tool-result', toolCallId: `c${i}`, toolName: 'shell_exec', output: { type: 'text', value: `${i}`.padEnd(CHUNK, '.') } }]),
            ]).flat(),
        ]
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.prompts).toHaveLength(1)
        const prompt = JSON.stringify(state.prompts[0].prompt)
        expect(prompt).toContain(JSON.stringify(prior).slice(1, -1))
        expect(prompt).toContain('characters cut]')
    })

    // 8 rows of 20,000 characters: 40,000 tokens at four to the token, under the 96,000 of gpt-4o.
    function shortHistory(): Row[] {
        return Array.from({ length: 8 }, (_, i) => row(i, i % 2 ? 'assistant' : 'user', `${i}`.padEnd(20_000, '.')))
    }

    // A model that counts denser than the estimate sends more than it says: the previous run's last
    // call is what the model really read.
    it('compacts before the turn when the previous run measured past the threshold the estimate stays under', async () => {
        state.rows = shortHistory()
        state.lastRun = { id: 'run-1', model: 'gpt-4o', provider: 'openai', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: null }
        state.lastStep = { inputTokens: 95_000, outputTokens: 2_000 }
        const { ctx } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(state.prompts).toHaveLength(1)
        expect(state.saved).toHaveLength(1)
        expect(JSON.stringify(history[0])).toContain('Condensed history.')
    })

    // An API has no prompt of its own the engine cannot see: what the measure holds over the estimate
    // is the estimate's error, and the history is summarised all the same.
    it('compacts an API model whose measure runs far past the estimate of its history', async () => {
        state.rows = shortHistory()
        state.lastRun = { id: 'run-1', model: 'gpt-4o', provider: 'openai', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: null }
        state.lastStep = { inputTokens: 98_000, outputTokens: 2_000 }
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.prompts).toHaveLength(1)
        expect(state.saved).toHaveLength(1)
    })

    it('takes the context gauge of a CLI run, never its step, which adds up every call of the turn', async () => {
        state.rows = shortHistory()
        state.lastRun = { id: 'run-1', model: 'gpt-4o', provider: 'codex', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: JSON.stringify({ inputTokens: 900_000, context: { usedTokens: 50_000, maxTokens: 272_000 } }) }
        state.lastStep = { inputTokens: 900_000, outputTokens: 2_000 }
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.prompts).toHaveLength(0)
    })

    // RER-851, the shape of a coworker on the Claude subscription (08/12/2026): its CLI read 402K tokens
    // on a brand-new session, its own prompt and servers, which no summary can shrink.
    const CLI_GAUGE = JSON.stringify({ context: { usedTokens: 402_225, maxTokens: 1_000_000 } })
    const claudeContext = () => context('claude-opus-5-5', { provider: 'claude' })

    it('leaves a short conversation whole when the CLI measures its own prompt past the threshold', async () => {
        state.rows = [
            row(0, 'user', [
                { type: 'text', text: 'hello' },
                { type: 'text', text: `<workspace_state>\n${'s'.repeat(117_000)}\n</workspace_state>`, providerOptions: { rerun: { context: true } } },
            ]),
            row(1, 'assistant', `hi ${'y'.repeat(42_000)}`),
        ]
        state.lastRun = { id: 'run-1', model: 'claude-opus-5-5', provider: 'claude', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: CLI_GAUGE }

        await prepareRunHistory(claudeContext().ctx, 'system')

        expect(state.prompts).toHaveLength(0)
    })

    it('does not summarise again on the turn after a summary when the CLI still measures past the threshold', async () => {
        state.checkpoint = { summaryJson: JSON.stringify({ role: 'user', content: SUMMARY }), throughCreatedAt: 't', createdAt: '2026-01-01T00:00:30.000Z' } as never
        state.rows = Array.from({ length: 4 }, (_, i) => row(20 + i, i % 2 ? 'assistant' : 'user', `${i}`.padEnd(30_000, '.')))
        state.lastRun = { id: 'run-1', model: 'claude-opus-5-5', provider: 'claude', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: CLI_GAUGE }

        await prepareRunHistory(claudeContext().ctx, 'system')

        expect(state.prompts).toHaveLength(0)
        expect(state.saved).toHaveLength(0)
    })

    // RER-954, a Codex coworker of a customer (04/12/2026): a resumed thread replays its whole history and
    // ignores the summary, so five summaries were paid while its context kept climbing to 446K.
    describe('a Codex thread', () => {
        const codexRows = (count: number) => Array.from({ length: count }, (_, i) => row(i, i % 2 ? 'assistant' : 'user', `${i}`.padEnd(CHUNK, '.')))
        const resumable = (count: number) => codexThreadToResume('compact-agent', 'sess', 'conn', `m${count - 1}`)
        const keepThread = (count: number) => rememberCodexThread('compact-agent', 'sess', { threadId: 'thread-1', connectionId: 'conn', throughMessageId: `m${count - 1}` })
        afterEach(() => forgetCodexThread('compact-agent', 'sess'))

        it('is not resumed after a summary, so the run starts a new one from the summary', async () => {
            state.rows = codexRows(18)
            state.lastRun = { id: 'run-1', model: 'gpt-6-sol', provider: 'codex', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: JSON.stringify({ context: { usedTokens: 230_000, maxTokens: 272_000 } }) }
            keepThread(18)

            await prepareRunHistory(context('gpt-6-sol', { provider: 'codex' }).ctx, 'system')

            expect(state.saved).toHaveLength(1)
            expect(resumable(18)).toBeUndefined()
        })

        it('is not resumed when the summary is skipped because the thread alone measures past the threshold', async () => {
            state.rows = codexRows(4)
            state.lastRun = { id: 'run-1', model: 'gpt-6-sol', provider: 'codex', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: JSON.stringify({ context: { usedTokens: 230_000, maxTokens: 272_000 } }) }
            keepThread(4)

            await prepareRunHistory(context('gpt-6-sol', { provider: 'codex' }).ctx, 'system')

            expect(state.prompts).toHaveLength(0)
            expect(resumable(4)).toBeUndefined()
        })

        it('is resumed when nothing was summarised', async () => {
            state.rows = codexRows(4)
            keepThread(4)

            await prepareRunHistory(context('gpt-6-sol', { provider: 'codex' }).ctx, 'system')

            expect(state.saved).toHaveLength(0)
            expect(resumable(4)).toBe('thread-1')
        })
    })

    it('leaves aside a measure taken before the latest summary, or on another model', async () => {
        state.rows = shortHistory()
        state.lastStep = { inputTokens: 200_000, outputTokens: 2_000 }
        state.checkpoint = { summaryJson: JSON.stringify({ role: 'user', content: SUMMARY }), throughCreatedAt: 't', createdAt: '2026-01-01T00:02:00.000Z' } as never
        state.lastRun = { id: 'run-1', model: 'gpt-4o', provider: 'openai', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: null }
        await prepareRunHistory(context().ctx, 'system')

        state.checkpoint = null
        state.lastRun = { id: 'run-1', model: 'gpt-5.5', provider: 'openai', finishedAt: '2026-01-01T00:01:00.000Z', usageJson: null }
        await prepareRunHistory(context().ctx, 'system')

        expect(state.prompts).toHaveLength(0)
    })

    it('leaves a history under 75% of the window alone', async () => {
        state.rows = [row(0, 'user', 'hello'), row(1, 'assistant', 'hi')]
        const { ctx, writes } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(history).toEqual([
            { role: 'user', content: 'hello' },
            { role: 'assistant', content: 'hi' },
        ])
        expect(state.prompts).toHaveLength(0)
        expect(writes).toHaveLength(0)
    })

    it('does not compact when the recent tail already covers every stored message', async () => {
        state.rows = [row(0, 'user', 'short'), row(1, 'assistant', 'reply')]
        const { ctx, writes } = context()

        const history = await prepareRunHistory(ctx, 'x'.repeat(400_000))

        expect(history).toHaveLength(2)
        expect(state.prompts).toHaveLength(0)
        expect(writes).toHaveLength(0)
    })

    it('does not compact a lone prior summary followed by a tail that fits', async () => {
        state.checkpoint = { summaryJson: JSON.stringify({ role: 'user', content: 'S' }), throughCreatedAt: 't' }
        state.rows = [row(0, 'user', 'short')]
        const { ctx } = context()

        expect(await prepareRunHistory(ctx, 'x'.repeat(400_000))).toHaveLength(2)
        expect(state.saved).toHaveLength(0)
    })
})
