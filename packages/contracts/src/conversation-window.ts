import { engineMessageIdOf } from './chat-message-edit.js'
import { MESSAGE_PAGE_MAX_TURNS, MESSAGE_PAGE_TURNS } from './session.js'

type Identified = { id: string; role: string }

// A stretch of a conversation read from the hub: `olderCursor` while older turns are left above it,
// `from` the message a tail read went on from (null when it replaces the whole conversation).
type PageOf = { messages: readonly unknown[]; olderCursor: string | null }
type TailOf = PageOf & { from: string | null }

// The message a conversation on screen reads on from once a run moved it: its last message of the
// user the engine already holds. A message streamed on this device still has the SDK's id, and a reply
// is only ever folded with the turn it belongs to, so this turn and what follows are read whole again.
export function lastEngineUserId(messages: readonly Identified[]): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user' && engineMessageIdOf(messages[i].id)) return messages[i].id
    }
    return null
}

// A chat with no message of the engine yet (everything streamed on this device) reads as many turns as
// it holds, and one more written meanwhile: fewer would never cover it, and nothing would be put back.
export function turnsToCover(held: readonly Identified[]): number {
    const heldTurns = held.filter(message => message.role === 'user').length
    return Math.min(MESSAGE_PAGE_MAX_TURNS, Math.max(MESSAGE_PAGE_TURNS, heldTurns + 1))
}

// The last `turns` turns of a conversation, cut on a message of the user, as a page of them reads it:
// what a phone keeps of a conversation to open it again on. The whole of it when it holds no more.
export function lastTurns<M extends Identified>(messages: readonly M[], turns: number): M[] {
    let seen = 0
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user' && ++seen === turns) return messages.slice(i)
    }
    return [...messages]
}

// The conversation as far as the chat has read it: what it holds before `tail.from`, then the tail.
// A tail that starts over (its `from` gone, deleted or edited) replaces everything.
export function withTail<M extends Identified>(held: readonly M[], tail: TailOf): M[] {
    const fresh = tail.messages as unknown as M[]
    if (!tail.from) return [...fresh]
    const at = held.findIndex(message => message.id === tail.from)
    return at < 0 ? [...fresh] : [...held.slice(0, at), ...fresh]
}

// A history read a moment ago, put on screen: the older turns that arrived while it was read stay
// above it.
export function keepOlderTurns<M extends Identified>(live: readonly M[], next: readonly M[]): M[] {
    const first = next[0]
    const at = first ? live.findIndex(message => message.id === first.id) : -1
    return at > 0 ? [...live.slice(0, at), ...next] : [...next]
}

// Older turns read as the person scrolls up, above what the chat holds, never twice.
export function withOlderPage<M extends Identified>(live: readonly M[], page: PageOf): M[] {
    const held = new Set(live.map(message => message.id))
    return [...(page.messages as unknown as M[]).filter(message => !held.has(message.id)), ...live]
}
