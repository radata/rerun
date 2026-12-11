// @vitest-environment happy-dom
import type { UIMessage } from 'ai'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// What the Chief of Staff's conversation does, pinned through the hook its column reads before it
// moves onto the conversation hook a coworker's chat uses: sending, stopping, reading the conversation
// back with its failure and its older turns, and the question it stopped on.

vi.mock('@ai-sdk/react', async () => ({ useChat: (await import('@/test/fake-use-chat')).useFakeChat }))
vi.mock('@/hooks/useRunReconnect', () => ({ useRunReconnect: () => false }))
vi.mock('@/hooks/useAgentContext', () => ({ reReadAgentsChangedBy: vi.fn() }))
vi.mock('@/hooks/useTranscriptCatchUp', () => ({ useTranscriptCatchUp: () => {} }))
vi.mock('@/hooks/useWorkspaceConnections', () => ({ refreshWorkspaceConnections: vi.fn() }))
vi.mock('@/components/foreman/useForemanSurface', () => ({ refreshForemanSurface: vi.fn() }))
vi.mock('@/components/foreman/foremanClientTools', () => ({ isForemanClientTool: () => false, runForemanClientTool: vi.fn() }))
vi.mock('@/app/api/_actions/agent.actions', () => ({ getRunAction: vi.fn(async () => null) }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('@/supabase/session/SessionProvider', () => ({ useSession: () => ({ workspace: null, refreshPhoneStep: vi.fn() }), useIsWorkspaceAdmin: () => true }))

const { useForemanChat } = await import('@/components/foreman/useForemanChat')
const { useForemanStore } = await import('@/stores/foreman.store')
const { fakeChat } = await import('@/test/fake-use-chat')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const said = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage
const ASK = { type: 'tool-ask_user', toolCallId: 'call-ask', state: 'input-available', input: { questions: [{ question: 'Which sizes?', options: ['Small', 'Large'] }] } }

let root: Root | null = null

async function settle() {
    for (let i = 0; i < 4; i++) await act(async () => await new Promise(resolve => setTimeout(resolve, 0)))
}

// A thread of the Chief of Staff on screen. A blank one (`draftId`) has nothing to read back.
async function mountThread({ blank, routes = {} }: { blank: boolean; routes?: Record<string, unknown> }) {
    const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        const route = Object.keys(routes).find(prefix => url.startsWith(prefix))
        return route ? Response.json(routes[route]) : Response.json({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    useForemanStore.setState({ surface: 'engine', open: true, generalId: 'general', sessionId: 'thread-1', draftId: blank ? 'thread-1' : null, engineRunId: null })
    const chat = { current: null as ReturnType<typeof useForemanChat> | null }
    function Chat() {
        chat.current = useForemanChat()
        return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root!.render(createElement(Chat)))
    await settle()
    return { chat, fetchMock }
}

const ids = (chat: { current: ReturnType<typeof useForemanChat> | null }) => chat.current!.messages.map(message => message.id)

describe('useForemanChat, the conversation of the Chief of Staff', () => {
    afterEach(() => {
        act(() => root?.unmount())
        root = null
        fakeChat.reset()
        vi.unstubAllGlobals()
    })

    it('sends a typed message as it is, and a queued one flagged as queued', async () => {
        const { chat } = await mountThread({ blank: true })

        act(() => void chat.current!.sendMessage({ text: 'Hi' }))
        expect(fakeChat.sendMessage).toHaveBeenLastCalledWith({ text: 'Hi' }, undefined)

        await act(async () => fakeChat.update({ status: 'streaming' }))
        await act(async () => fakeChat.update({ status: 'ready' }))
        act(() => void chat.current!.sendMessage({ text: 'Later' }, { queued: true }))
        expect(fakeChat.sendMessage).toHaveBeenLastCalledWith({ text: 'Later' }, { body: { queued: true } })
    })

    it('stops the run on the engine with its conversation, and lets go of it', async () => {
        const { chat, fetchMock } = await mountThread({ blank: true })
        act(() => useForemanStore.getState().setEngineRunId('run-1'))

        await act(async () => void (await chat.current!.stop()))

        expect(fakeChat.stop).toHaveBeenCalled()
        expect(fetchMock).toHaveBeenCalledWith('/api/chat/foreman/engine?sessionId=thread-1&runId=run-1', { method: 'DELETE' })
        expect(useForemanStore.getState().engineRunId).toBeNull()
    })

    it('reads the conversation back with the failure of its last run, and its older turns as the person scrolls up', async () => {
        const { chat, fetchMock } = await mountThread({
            blank: false,
            routes: {
                '/api/chat/foreman/engine?sessionId=thread-1&paged=1': { sessionId: 'thread-1', messages: [said('engine-u1', 'user', 'Hi'), said('engine-a1', 'assistant', 'Hello')], olderCursor: 'cursor-1', lastError: 'Provider returned error', activeRunId: null },
                '/api/chat/foreman/engine/messages?sessionId=thread-1&before=engine-u1': { messages: [said('engine-u0', 'user', 'Earlier')], olderCursor: null },
            },
        })

        expect(chat.current!.restoreDone).toBe(true)
        expect(ids(chat)).toEqual(['engine-u1', 'engine-a1'])
        expect(chat.current!.runError).toBe('Provider returned error')
        expect(chat.current!.messageFeed.olderLeft).toBe(true)

        await act(async () => chat.current!.messageFeed.loadOlder())
        await settle()

        expect(fetchMock).toHaveBeenCalledWith('/api/chat/foreman/engine/messages?sessionId=thread-1&before=engine-u1')
        expect(ids(chat)[0]).toBe('engine-u0')
    })

    it('holds the question the conversation stopped on, and closing it ends the run', async () => {
        const { chat, fetchMock } = await mountThread({
            blank: false,
            routes: { '/api/chat/foreman/engine?sessionId=thread-1&paged=1': { sessionId: 'thread-1', messages: [said('engine-u1', 'user', 'Make the pack'), { id: 'engine-a1', role: 'assistant', parts: [ASK] }], olderCursor: null, activeRunId: null } },
        })

        expect(chat.current!.pendingWidget).toMatchObject({ toolCallId: 'call-ask' })

        await act(async () => chat.current!.dismissWidget('call-ask'))
        await settle()

        expect(chat.current!.pendingWidget).toBeNull()
        expect(fetchMock).toHaveBeenCalledWith('/api/chat/foreman/engine?sessionId=thread-1', { method: 'DELETE' })
    })
})
