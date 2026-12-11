import { clipMemoryContent, contextTexts } from '@rerun/contracts'
import type { ModelMessage } from 'ai'
import { AUTO_RECALL_MIN_SIMILARITY, recallMemory, type RecalledMemory } from '../../memory/store.js'
import type { LoadedAgent } from '../types.js'
import { readOrLeaveOut, section } from './section.js'

// A memory the conversation already holds, injected on an earlier turn, is in front of the model
// already: sending it again would only grow a history that is now kept as sent.
function alreadyInHistory(history: ModelMessage[]): string {
    return history
        .filter(m => m.role === 'user')
        .flatMap(m => contextTexts(m.content))
        .join('\n')
}

const memoryLine = (m: { kind: string; content: string }) => `- (${m.kind}) ${clipMemoryContent(m.content)}`

// The model is not called before this recall is back, so a hub or a provider having a slow moment
// costs the person at most this much: past it, the turn goes on with what the keywords found.
const RECALL_EMBED_TIMEOUT_MS = 1000

// Started as soon as the run begins: it waits on the hub's embedding, and only needs the message.
export async function recallMemories(agent: LoadedAgent, userText: string): Promise<RecalledMemory[]> {
    if (!agent.config.tools.memory || !userText) return []
    return readOrLeaveOut('relevant_memories', agent.id, recallMemory(agent, userText, 5, { reinforce: 'touch', minSimilarity: AUTO_RECALL_MIN_SIMILARITY, embedTimeoutMs: RECALL_EMBED_TIMEOUT_MS }), [])
}

export function recallSection(memories: RecalledMemory[], history: ModelMessage[] = []): string {
    // The whole line, kind prefix and closing newline included: a memory that is a prefix of
    // another one already sent would otherwise pass for seen.
    const seen = alreadyInHistory(history)
    const fresh = memories.filter(m => !seen.includes(`${memoryLine(m)}\n`))
    if (fresh.length === 0) return ''
    return section('relevant_memories', fresh.map(memoryLine).join('\n'))
}
