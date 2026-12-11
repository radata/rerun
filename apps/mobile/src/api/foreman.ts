import { conversationListQueryOf, foremanEngineConversationSchema, mobileApi, type Conversation, type ConversationListPage, type ForemanStateResponse } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'

export type ForemanConversation = NonNullable<ReturnType<typeof foremanEngineConversationSchema.parse>>

export async function fetchForemanState(caller: Caller): Promise<ForemanStateResponse> {
    return hub(mobileApi.getForemanState, caller)
}

export async function fetchForemanEngineFiles(caller: Caller): Promise<boolean> {
    return (await hub(mobileApi.getForemanEngineFiles, caller)).supported
}

// General, the conversation the Foreman's page opens on: null before anyone spoke in it.
export async function fetchForemanConversation(caller: Caller): Promise<ForemanConversation | null> {
    const reply = await hub(mobileApi.getForemanConversation, { ...caller, query: { paged: '1' } })
    return reply && 'sessionId' in reply ? reply : null
}

// General and a page of its threads, the latest updated first, in the shape a coworker's conversations have.
export async function fetchForemanConversations(caller: Caller, page: ConversationListPage): Promise<Conversation[]> {
    return hub(mobileApi.listForemanConversations, { ...caller, query: conversationListQueryOf(page) })
}


export async function stopForeman(caller: Caller, sessionId: string, runId: string | null): Promise<void> {
    await hub(mobileApi.stopForeman, { ...caller, query: { sessionId, ...(runId ? { runId } : {}) } })
}
