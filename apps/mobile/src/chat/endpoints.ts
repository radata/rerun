import { FOREMAN_AGENT_ID, mobileApi } from '@rerun/contracts'
import type { UIMessage } from 'ai'
import { randomUUID } from 'expo-crypto'

import type { Caller } from '@/api/client'
import { fetchActiveRun, fetchConversationPage, fetchMessages, stopConversation, type PageQuery } from '@/api/chat'
import type { FileOwner } from '@/api/files'
import { stopForeman } from '@/api/foreman'

// The transcript, or null `messages` when it is still the one named by the `etag` sent.
export type TranscriptRead = { messages: UIMessage[] | null; etag: string | null; updatedAt: string | null }

// A page of the conversation, as `fetchConversationPage` reads it.
export type TranscriptPageRead = { messages: UIMessage[]; olderCursor: string | null; from: string | null; updatedAt: string | null }

// Where one conversation is sent, read back and stopped. A coworker talks through /api/chat and the
// hub names a new conversation in a header; the Foreman has its own route and is handed the id of
// the conversation by the app.
export type ChatEndpoints = {
    agentId: string
    sendPath: string
    sendBody: (sessionId: string | null, text: string) => Record<string, unknown>
    bornSessionOf: (response: Response) => string | null
    messages: (caller: Caller, sessionId: string, etag: string | null) => Promise<TranscriptRead>
    // A conversation read a page at a time; without it, read whole through `messages`.
    page?: (caller: Caller, sessionId: string, query: PageQuery) => Promise<TranscriptPageRead>
    activeRun: (caller: Caller, sessionId: string) => Promise<string | null>
    stop: (caller: Caller, sessionId: string, runId: string | null) => Promise<void>
    // Where the conversation's uploads go, before its first send included.
    fileOwner: (sessionId: string | null) => FileOwner
}

// A page of a coworker's conversation, as the app reads every one of them.
export const readCoworkerPage = async (caller: Caller, sessionId: string, query: PageQuery) => (await fetchConversationPage(caller, sessionId, query)) as TranscriptPageRead

// `general`: the first send opens the coworker's General, or continues it if another device just did.
export function coworkerEndpoints(agentId: string, { general = false }: { general?: boolean } = {}): ChatEndpoints {
    return {
        agentId,
        sendPath: mobileApi.sendChatMessage.path,
        sendBody: (sessionId, text) => (general && !sessionId ? { agentId, kind: 'general', text } : { agentId, sessionId: sessionId ?? undefined, text }),
        bornSessionOf: response => response.headers.get('X-Session-Id'),
        messages: async (caller, sessionId, etag) => (await fetchMessages(caller, sessionId, etag)) as TranscriptRead,
        page: readCoworkerPage,
        activeRun: fetchActiveRun,
        stop: (caller, sessionId) => stopConversation(caller, sessionId),
        fileOwner: () => ({ kind: 'agent', agentId }),
    }
}

// Its files live in its own workspace on the machine once the machine takes them, in the hub's
// bucket before: the web column switches the same way. `general`: the page is the Foreman's General,
// which the hub continues if another device opened it first, and then names in a header.
export function foremanEndpoints(filesOnEngine: () => boolean, { general = false }: { general?: boolean } = {}): ChatEndpoints {
    const draftId = randomUUID()
    return {
        agentId: FOREMAN_AGENT_ID,
        sendPath: mobileApi.sendForemanMessage.path,
        sendBody: (sessionId, text) => ({ sessionId: sessionId ?? draftId, kind: general ? 'general' : 'thread', text }),
        bornSessionOf: response => (response.ok ? (response.headers.get('X-Session-Id') ?? draftId) : null),
        // Read like a coworker's: the routes of a conversation hold a member's own to them alone.
        messages: async (caller, sessionId, etag) => (await fetchMessages(caller, sessionId, etag)) as TranscriptRead,
        page: readCoworkerPage,
        activeRun: fetchActiveRun,
        stop: stopForeman,
        fileOwner: sessionId => (filesOnEngine() ? { kind: 'agent', agentId: FOREMAN_AGENT_ID } : { kind: 'foreman', sessionId: sessionId ?? draftId }),
    }
}
