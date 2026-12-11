// @vitest-environment happy-dom
import type { CoworkerDockNote } from '@rerun/contracts'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next-intl', async () => {
    const { createTranslator } = await import('use-intl')
    const { loadMessages } = await import('@rerun/i18n/messages')
    const messages = await loadMessages('en')
    return { useLocale: () => 'en', useTranslations: (namespace: string) => createTranslator({ locale: 'en', messages, namespace: namespace as never }) }
})

vi.mock('motion/react', async () => {
    const { createElement: h, forwardRef } = await import('react')
    const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition'])
    const strip = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_PROPS.has(key)))
    const div = forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => h('div', { ...strip(props), ref }))
    return { AnimatePresence: ({ children }: { children: ReactNode }) => children, motion: { div } }
})

vi.mock('@rerun/ui/inbox', () => ({ AttentionBuddy: () => null }))
vi.mock('./DockChatParts', () => ({ ComposerField: () => null, MARKDOWN: '' }))
vi.mock('@/components/ai-elements/message', () => ({ MessageResponse: ({ children }: { children: string }) => createElement('div', null, children) }))
vi.mock('@/components/chat/HitlReceipt', () => ({ HitlReceipt: () => null }))
vi.mock('@/components/chat/SecretRequestBlock', () => ({ SecretRequestBlock: () => null }))
vi.mock('@/components/chat/SkillProposalBlock', () => ({ SkillProposalBlock: () => null }))
vi.mock('@/components/chat/QuestionForm', () => ({ QuestionForm: ({ onSend }: { onSend: (text: string) => void }) => createElement('button', { 'data-hitl': 'answer', onClick: () => onSend('**Which plan?**\nPro') }) }))

const mocks = vi.hoisted(() => ({ peekPendingRequestAction: vi.fn(), sendSessionMessage: vi.fn() }))
vi.mock('@/app/api/_actions/session.actions', () => ({ peekPendingRequestAction: mocks.peekPendingRequestAction }))
vi.mock('@/app/api/_actions/foreman-conversation.actions', () => ({ peekForemanPendingRequestAction: vi.fn() }))
vi.mock('@/app/api/_actions/skill-proposal.actions', () => ({ decideSkillProposalAction: vi.fn() }))
vi.mock('@/lib/chat/send-session-message', () => ({ sendSessionMessage: mocks.sendSessionMessage, sendForemanThreadMessage: vi.fn() }))
vi.mock('@/lib/notifications/open-conversation', () => ({ resolveSessionId: async () => null }))
vi.mock('@/hooks/useAgentModel', () => ({ readAgentModel: () => ({}), readModelPick: () => ({}) }))

const { DockNoteDetail } = await import('./DockNoteDetail')

const NOTE: CoworkerDockNote = { id: 'note-1', agentId: 'closer', status: 'awaiting_question', title: 'Pricing', text: 'Which plan?', updatedAt: '2026-12-11T10:00:00.000Z', sessionId: 'session-1', engineSessionId: 'engine-1' }
const question = { pending: { kind: 'question', toolCallId: 'call-1', input: { questions: [{ question: 'Which plan?' }] } }, ask: 'Which plan?', before: null, proposal: null }
const answered = { pending: null, ask: '', before: null, proposal: null }

let container: HTMLDivElement
let root: Root
const handlers = { onBack: vi.fn(), onDone: vi.fn() }

async function render(gone = false) {
    await act(async () =>
        root.render(createElement(DockNoteDetail, { note: NOTE, gone, name: 'Closer', onBack: handlers.onBack, onClose: () => {}, onOpenApp: () => {}, onMarkRead: () => {}, onDone: handlers.onDone }))
    )
}

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    root = createRoot(container)
    mocks.peekPendingRequestAction.mockResolvedValue(question)
    mocks.sendSessionMessage.mockResolvedValue('sent')
})

afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
    vi.clearAllMocks()
})

describe('DockNoteDetail', () => {
    it('goes back to the list once the request is answered in the main window', async () => {
        await render()
        expect(container.querySelector('[data-hitl="answer"]')).not.toBeNull()

        mocks.peekPendingRequestAction.mockResolvedValue(answered)
        await render(true)
        expect(handlers.onBack).toHaveBeenCalledOnce()
    })

    it('keeps its receipt when its own answer took the note away, then goes back once', async () => {
        vi.useFakeTimers()
        await render()
        const button = container.querySelector<HTMLButtonElement>('[data-hitl="answer"]')
        if (!button) throw new Error('no answer button')
        await act(async () => button.click())

        mocks.peekPendingRequestAction.mockResolvedValue(answered)
        await render(true)
        expect(handlers.onBack).not.toHaveBeenCalled()
        expect(container.textContent).toContain('Sent to Closer')

        await act(async () => vi.advanceTimersByTime(3000))
        expect(handlers.onDone).toHaveBeenCalledOnce()
        expect(handlers.onBack).not.toHaveBeenCalled()
    })
})
