import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/stores/board.store', () => ({ useBoardStore: { getState: () => ({}) } }))
vi.mock('@/lib/foreman-open', () => ({ rememberForemanOpen: vi.fn() }))
vi.mock('@/lib/foreman-layout', () => ({ rememberForemanPlacement: vi.fn() }))
vi.mock('@/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('@/supabase/supabase-helpers', () => ({ selectMaybeSingle: vi.fn() }))

import { selectForemanInThread, useForemanStore } from '@/stores/foreman.store'
import { selectMaybeSingle } from '@/supabase/supabase-helpers'

import { showForemanConversation } from './open-inbox-item'

const INITIAL = useForemanStore.getState()

function rowKind(kind: 'general' | 'thread' | null) {
    vi.mocked(selectMaybeSingle).mockResolvedValue({ data: kind ? { kind } : null, error: kind ? null : { message: 'down' } } as never)
}

beforeEach(() => {
    vi.clearAllMocks()
    useForemanStore.setState({ ...INITIAL, surface: 'engine' }, true)
})

// RER-927: the Chief of Staff's tile opens its newest result, which can be in General, whose id the
// column has not learnt yet.
describe('showForemanConversation', () => {
    it('opens the General row as General, not as a thread beside it', async () => {
        rowKind('general')
        await showForemanConversation('row-general')
        expect(selectForemanInThread(useForemanStore.getState())).toBe(false)
    })

    it('opens a thread as a thread', async () => {
        rowKind('thread')
        await showForemanConversation('row-thread')
        expect(useForemanStore.getState().sessionId).toBe('row-thread')
        expect(selectForemanInThread(useForemanStore.getState())).toBe(true)
    })

    it('opens a row it cannot read as a thread, as before', async () => {
        rowKind(null)
        await showForemanConversation('row-unknown')
        expect(useForemanStore.getState().sessionId).toBe('row-unknown')
    })

    it('reads nothing for the General it already knows', async () => {
        const { generalId } = useForemanStore.getState()
        await showForemanConversation(generalId)
        expect(selectMaybeSingle).not.toHaveBeenCalled()
        expect(selectForemanInThread(useForemanStore.getState())).toBe(false)
    })
})
