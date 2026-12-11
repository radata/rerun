import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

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
const { CHUNK, context, longHistory, resetCompactState, row } = await import('./__fixtures__/compact-setup.js')

afterEach(() => resetCompactState(state))

// The summary itself: what it reads, the checkpoint it saves, its failures and what it costs.
describe('prepareRunHistory', () => {
    it('summarises everything before the tail, saves a checkpoint and reports progress', async () => {
        state.rows = longHistory()
        const { ctx, writes, logger } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(state.prompts).toHaveLength(1)
        const call = state.prompts[0]
        expect(call.maxOutputTokens).toBe(28_000)
        expect(call.temperature).toBeUndefined()
        const prompt = JSON.stringify(call.prompt)
        expect(prompt).toContain('dense handoff summary')
        expect(prompt).toContain('[user]')
        expect(prompt).toContain('first question')
        expect(prompt).toContain('→ called shell_exec')
        expect(prompt).toContain('← shell_exec result:')
        // Eight messages of 40,000 characters overflow the budget of gpt-4o's 96k threshold on their
        // own: the result of `ls` gives way whole before they do, then each of them keeps its head.
        expect(prompt).not.toContain('[pruned]')
        expect(prompt).not.toContain('y'.repeat(100))
        expect(prompt).toContain(`first question ${'x'.repeat(20_000)}`)
        expect(prompt).toContain('characters cut]')
        const [system, user] = call.prompt as [{ content: string }, { content: Array<{ text: string }> }]
        expect(system.content.length + user.content.map(part => part.text).join('').length).toBeLessThanOrEqual((96_000 - 12_000) * 3)
        expect(prompt).not.toContain('SECRET THOUGHT')
        expect(prompt).not.toContain('RECALLED MEMORY')
        expect(prompt).not.toContain('10....')

        expect(state.saved).toHaveLength(1)
        const saved = state.saved[0] as { summaryMessage: { role: string; content: string }; throughMessageId: string; throughCreatedAt: string }
        expect(saved.throughMessageId).toBe('m9')
        expect(saved.throughCreatedAt).toBe(state.rows[9].createdAt)
        expect(saved.summaryMessage.role).toBe('user')
        expect(saved.summaryMessage.content).toMatch(/^The following is a compacted summary[\s\S]*\n\n## Historical Task Snapshot\nCondensed history\.$/)

        expect(history).toEqual([saved.summaryMessage, { role: 'user', content: '10'.padEnd(CHUNK, '.') }, { role: 'assistant', content: '11'.padEnd(CHUNK, '.') }])

        expect(writes).toHaveLength(2)
        expect(writes[0]).toEqual({ type: 'data-compaction', id: expect.any(String), data: { status: 'running' } })
        expect(writes[1]).toEqual({ type: 'data-compaction', id: writes[0].id, data: { status: 'done', messagesCompacted: 10, tokensRecovered: expect.any(Number) } })
        expect(writes[1].data.tokensRecovered).toBeGreaterThan(0)
        expect(logger.info).toHaveBeenCalledWith(expect.objectContaining({ messagesCompacted: 10 }), 'context compacted')
    })

    // A CLI reads its token at spawn, and the run only refreshed it after the history was prepared:
    // a compaction on a token that lapsed failed with "OAuth access token has expired".
    it('refreshes the CLI login before it summarises', async () => {
        state.rows = longHistory()
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.cliAuth).toEqual([{ provider: 'openai', beforeSummary: 0 }])
        expect(state.prompts).toHaveLength(1)
    })

    it('points the checkpoint at the last row summarised when a stored turn is left out', async () => {
        const [first, ...rest] = longHistory()
        state.rows = [first, { ...row(0, 'assistant', [{ type: 'reasoning', text: 'cut while thinking' }]), id: 'cut' }, ...rest]
        const { ctx, writes } = context()

        await prepareRunHistory(ctx, 'system')

        expect((state.saved[0] as { throughMessageId: string }).throughMessageId).toBe('m9')
        expect(writes[1].data.messagesCompacted).toBe(10)
    })

    it('folds the prior summary into the new one and points the checkpoint at the right row', async () => {
        state.checkpoint = { summaryJson: JSON.stringify({ role: 'user', content: 'EARLIER SUMMARY' }), throughCreatedAt: 't' }
        state.rows = longHistory()
        const { ctx, writes } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(JSON.stringify(state.prompts[0].prompt)).toContain('EARLIER SUMMARY')
        expect((state.saved[0] as { throughMessageId: string }).throughMessageId).toBe('m9')
        expect(writes[1].data.messagesCompacted).toBe(10)
        expect(history).toHaveLength(3)
        expect(JSON.stringify(history[0])).not.toContain('EARLIER SUMMARY')
    })

    it('goes on uncompacted when the summary call fails', async () => {
        state.rows = longHistory()
        state.summary = new Error('model overloaded')
        const { ctx, writes, logger } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(history).toHaveLength(12)
        expect(JSON.stringify(history)).not.toContain('SECRET THOUGHT')
        expect(state.saved).toHaveLength(0)
        expect(writes.map(w => w.data.status)).toEqual(['running', 'error'])
        expect(writes[1].id).toBe(writes[0].id)
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ agent: 'compact-agent', err: expect.objectContaining({ message: expect.stringContaining('model overloaded') }) }), 'compaction failed')
    })

    // RER-719: MiniMax-M4 thought for 15,000 tokens before writing its summary, and the 12,000 it was
    // given went to the thought alone.
    it('lets a model that reasons past 12,000 tokens still write its summary', async () => {
        state.rows = longHistory()
        state.reasoningTokens = 15_000
        const { ctx, writes } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.saved).toHaveLength(1)
        expect(writes.map(w => w.data.status)).toEqual(['running', 'done'])
    })

    it('summarises on a model that refuses a temperature', async () => {
        state.rows = longHistory()
        state.refusesTemperature = true
        const { ctx, writes } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.saved).toHaveLength(1)
        expect(writes.map(w => w.data.status)).toEqual(['running', 'done'])
    })

    it('keeps what the summary reads and writes inside a small window', async () => {
        state.rows = longHistory()
        const connection = { id: 'small', config: { contextWindow: 32_000 } }
        const { ctx } = context('local-model', { provider: 'custom', agent: { id: 'compact-agent', resolved: { provider: 'custom', model: 'local-model', connection } } })

        await prepareRunHistory(ctx, 'system')

        const call = state.prompts[0]
        const [system, user] = call.prompt as [{ content: string }, { content: Array<{ text: string }> }]
        const readTokens = (system.content.length + user.content.map(part => part.text).join('').length) / 3
        expect(call.maxOutputTokens).toBe(16_000)
        expect(readTokens + (call.maxOutputTokens as number)).toBeLessThanOrEqual(32_000 - 32_000 / 8)
    })

    // A model that reads a transcript ending on a tool result may carry it on or answer it. Saved, that
    // text would be all that is left of the conversation.
    it.each([
        ['a tool call', '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="shell_exec">\n<｜｜DSML｜｜ parameter name="command" string="true">ls</｜｜DSML｜｜ parameter>\n</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>'],
        ['a tool call in another markup', '<shell_exec command="ls">'],
        ['an answer to the user', "Yes, it's possible. Here's how it works."],
        ['nothing', '   '],
    ])('goes on uncompacted when the model wrote %s instead of a summary', async (_, text) => {
        state.rows = longHistory()
        state.summary = text
        const { ctx, writes, logger } = context('gpt-4o', { runId: 'run-1' })

        const history = await prepareRunHistory(ctx, 'system')

        expect(history).toHaveLength(12)
        expect(state.saved).toHaveLength(0)
        expect(writes.map(w => w.data.status)).toEqual(['running', 'error'])
        expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ err: expect.objectContaining({ message: expect.stringContaining(`not a summary, starting ${JSON.stringify(text.trim().slice(0, 100))}`) }) }), 'compaction failed')
        expect(state.steps).toEqual([expect.objectContaining({ runId: 'run-1', finishReason: 'compaction' })])
    })

    it('closes the transcript and asks for the summary after it', async () => {
        state.rows = longHistory()
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        const messages = state.prompts[0].prompt as Array<{ role: string; content: Array<{ text: string }> }>
        const text = messages.at(-1)!.content[0].text
        expect(text.startsWith('<transcript>\n[user]')).toBe(true)
        expect(text.slice(text.lastIndexOf('</transcript>'))).toContain('## Historical Task Snapshot')
    })

    it('gives up at once on a run that was already stopped', async () => {
        state.rows = longHistory()
        const controller = new AbortController()
        controller.abort(new Error('stopped'))
        const { ctx, writes } = context('gpt-4o', { abortSignal: controller.signal })

        const history = await prepareRunHistory(ctx, 'system')

        expect(history).toHaveLength(12)
        expect(state.saved).toHaveLength(0)
        expect(writes.map(w => w.data.status)).toEqual(['running', 'error'])
    })

    it('records what the summary cost as a step of the run', async () => {
        state.rows = longHistory()
        const { ctx } = context('gpt-4o', { runId: 'run-1' })

        await prepareRunHistory(ctx, 'system')

        expect(state.steps).toEqual([expect.objectContaining({ runId: 'run-1', agentId: 'compact-agent', stepNumber: 0, finishReason: 'compaction', inputTokens: 1, outputTokens: 1, toolCallCount: 0 })])
    })

    it('adds what the summary cost to the cost of the run', async () => {
        state.rows = longHistory()
        state.providerMetadata = { openrouter: { usage: { cost: 0.0042 } as never } }
        const { ctx } = context('gpt-4o', { runId: 'run-1' })

        await prepareRunHistory(ctx, 'system')

        expect((ctx as { compactionCostMicros?: number }).compactionCostMicros).toBe(4200)
        expect(state.steps).toEqual([expect.objectContaining({ costMicros: 4200 })])
    })

    it('records nothing for a compaction outside a run', async () => {
        state.rows = longHistory()
        const { ctx } = context()

        await prepareRunHistory(ctx, 'system')

        expect(state.steps).toHaveLength(0)
    })

    it('compacts without a writer attached', async () => {
        state.rows = longHistory()
        const { ctx } = context('gpt-4o', { writer: undefined })

        expect(await prepareRunHistory(ctx, 'system')).toHaveLength(3)
        expect(state.saved).toHaveLength(1)
    })
})