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
const { context, resetCompactState, row } = await import('./__fixtures__/compact-setup.js')
const { mkdir, writeFile } = await import('node:fs/promises')
const { join } = await import('node:path')
const { workspaceDir } = await import('../../config/paths.js')

afterEach(() => resetCompactState(state))

// What the stored turns become in the history sent to the model.
describe('prepareRunHistory', () => {
    // A page read in an earlier turn is saved whole: the model reads it again from there when it needs
    // it, rather than every later call paying for it. A result with no copy stays as it came.
    it('sends the saved results of earlier turns as their pointer, and a result with no copy whole', async () => {
        const page = `[200] https://example.com\nSaved whole: .rerun/pages/example.md (read or grep it for anything this result leaves out)\n\n${'p'.repeat(5_000)}`
        await mkdir(join(workspaceDir('compact-agent'), '.rerun/pages'), { recursive: true })
        await writeFile(join(workspaceDir('compact-agent'), '.rerun/pages/example.md'), 'the page')
        state.rows = [
            row(0, 'user', 'read the page'),
            row(1, 'assistant', [{ type: 'tool-call', toolCallId: 'c1', toolName: 'web_fetch', input: { url: 'https://example.com' } }, { type: 'tool-call', toolCallId: 'c2', toolName: 'db_query', input: { sql: 'select 1' } }]),
            row(2, 'tool', [
                { type: 'tool-result', toolCallId: 'c1', toolName: 'web_fetch', output: { type: 'text', value: page } },
                { type: 'tool-result', toolCallId: 'c2', toolName: 'db_query', output: { type: 'text', value: 'r'.repeat(5_000) } },
            ]),
            row(3, 'assistant', 'Read.'),
        ]
        const history = JSON.stringify(await prepareRunHistory(context().ctx, 'system'))

        expect(history).not.toContain('p'.repeat(100))
        expect(history).toContain('the whole page is saved at .rerun/pages/example.md')
        expect(history).toContain('r'.repeat(5_000))
    })

    it('strips the reasoning of stored turns', async () => {
        state.rows = [row(0, 'assistant', [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: 'answer' }])]
        const { ctx } = context('no-such-model')

        expect(await prepareRunHistory(ctx, 'system')).toEqual([{ role: 'assistant', content: [{ type: 'text', text: 'answer' }] }])
    })

    // RER-769: Reflection Beam refuses an earlier turn that comes back without its reasoning.
    it('keeps the reasoning of stored turns for an OpenCode chat model, still drops a turn left with reasoning alone', async () => {
        state.rows = [
            row(0, 'user', [{ type: 'text', text: 'hi' }]),
            row(1, 'assistant', [{ type: 'reasoning', text: 'A greeting.' }, { type: 'text', text: 'Hello!' }]),
            row(2, 'user', [{ type: 'text', text: 'again' }]),
            row(3, 'assistant', [{ type: 'reasoning', text: 'Cut off.' }]),
            row(4, 'assistant', [{ type: 'reasoning', text: 'Offer replies.' }, { type: 'tool-call', toolCallId: 'q1', toolName: 'suggest_replies', input: { replies: ['Go on'] } }]),
        ]
        const { ctx } = context('go/deepseek-v4-pro', { provider: 'opencode' })

        expect(await prepareRunHistory(ctx, 'system')).toEqual([
            { role: 'user', content: [{ type: 'text', text: 'hi' }] },
            { role: 'assistant', content: [{ type: 'reasoning', text: 'A greeting.' }, { type: 'text', text: 'Hello!' }] },
            { role: 'user', content: [{ type: 'text', text: 'again' }] },
        ])
    })

    // A turn cut off while the model was still thinking: replayed empty, Mistral refuses the whole
    // request ("Assistant message must have either content or tool_calls").
    it('drops a stored turn that held nothing but reasoning', async () => {
        state.rows = [row(0, 'user', [{ type: 'text', text: 'hi' }]), row(1, 'assistant', [{ type: 'reasoning', text: 'The user said hi.' }]), row(2, 'user', [{ type: 'text', text: 'again' }])]
        const { ctx } = context('no-such-model')

        expect(await prepareRunHistory(ctx, 'system')).toEqual([
            { role: 'user', content: [{ type: 'text', text: 'hi' }] },
            { role: 'user', content: [{ type: 'text', text: 'again' }] },
        ])
    })

    // The old tool's calls fill stored turns; a model that reads them imitates a call that no
    // longer exists. A call-first turn held nothing but the call, and goes with it.
    it('drops the calls of the old quick replies tool, and the turn that only held one', async () => {
        state.rows = [
            row(0, 'assistant', [{ type: 'tool-call', toolCallId: 'q1', toolName: 'mcp__rerun__suggest_replies', input: { replies: ['Go on'] } }]),
            row(1, 'tool', [{ type: 'tool-result', toolCallId: 'q1', toolName: 'mcp__rerun__suggest_replies', output: { type: 'text', value: 'Shown.' } }]),
            row(2, 'assistant', [{ type: 'text', text: 'answer' }, { type: 'tool-call', toolCallId: 'q2', toolName: 'suggest_replies', input: { replies: ['Go on'] } }, { type: 'tool-call', toolCallId: 'c1', toolName: 'shell_exec', input: {} }]),
        ]
        const { ctx } = context('no-such-model')

        expect(await prepareRunHistory(ctx, 'system')).toEqual([
            { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'q1', toolName: 'mcp__rerun__suggest_replies', output: { type: 'text', value: 'Shown.' } }] },
            { role: 'assistant', content: [{ type: 'text', text: 'answer' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'shell_exec', input: {} }] },
        ])
    })

    it('reads only past the last checkpoint and puts its summary first', async () => {
        const prior = { role: 'user', content: 'EARLIER SUMMARY' }
        state.checkpoint = { summaryJson: JSON.stringify(prior), throughMessageId: 'm-through', throughCreatedAt: '2025-12-31T00:00:00.000Z' } as never
        state.rows = [row(0, 'user', 'next')]
        const { ctx } = context()

        const history = await prepareRunHistory(ctx, 'system')

        expect(state.afterArgs).toEqual([{ id: 'm-through', createdAt: '2025-12-31T00:00:00.000Z' }])
        expect(history).toEqual([prior, { role: 'user', content: 'next' }])
    })
})
