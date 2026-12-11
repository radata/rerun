'use server'

import { THREAD_PAGE_SIZE, type Conversation } from '@rerun/contracts'

import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { historyCursorSchema } from '@/lib/chat/history-filter'
import { pendingRequestPeek, type PendingRequestPeek } from '@/lib/chat/pending-request-peek'
import { findForemanThreadId, listForemanConversations, readForemanEngineMessages } from '@/lib/foreman/conversation'

/** The caller's thread of an engine conversation of the Chief of Staff, null when it is another member's. */
export async function findForemanThreadAction(engineSessionId: string): Promise<string | null> {
    try {
        return await findForemanThreadId(await requireWorkspaceContext(), engineSessionId)
    } catch {
        return null
    }
}

/** General and a page of its threads, for the column, as the app reads them from /api/v1/foreman/conversations: those updated at or before `before`, and the thread on screen (`shown`) whatever its date. Null when the read failed. */
export async function listForemanConversationsAction(before?: string, shown?: string): Promise<Conversation[] | null> {
    try {
        return await listForemanConversations(await requireWorkspaceContext(), { before: historyCursorSchema.parse(before), limit: THREAD_PAGE_SIZE, with: shown })
    } catch {
        return null
    }
}

/** What a conversation of the Chief of Staff waits on, read the way `peekPendingRequestAction` reads a coworker's. */
export async function peekForemanPendingRequestAction(sessionId: string): Promise<PendingRequestPeek | null> {
    try {
        const messages = await readForemanEngineMessages(await requireWorkspaceContext(), sessionId)
        return messages.length ? pendingRequestPeek(messages) : null
    } catch {
        return null
    }
}
