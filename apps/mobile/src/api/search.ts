import { mobileApi, type ConversationHit } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'

export async function searchConversations(caller: Caller, query: string): Promise<ConversationHit[]> {
    return hub(mobileApi.searchConversations, { ...caller, query: { q: query } })
}
