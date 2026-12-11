import { describe, expect, it } from 'vitest'
import { conversationListLimitOf, conversationListQueryOf, CONVERSATION_LIST_MAX } from './conversation.js'
import { lastTurns } from './conversation-window.js'

const user = (id: string) => ({ id, role: 'user' })
const reply = (id: string) => ({ id, role: 'assistant' })

describe('lastTurns', () => {
    it('keeps the last turns, cut on a message of the user', () => {
        const messages = [user('u1'), reply('a1'), user('u2'), reply('a2'), reply('b2'), user('u3'), reply('a3')]
        expect(lastTurns(messages, 2).map(message => message.id)).toEqual(['u2', 'a2', 'b2', 'u3', 'a3'])
    })

    it('keeps the whole of a conversation with no more turns than asked', () => {
        const messages = [reply('a0'), user('u1'), reply('a1')]
        expect(lastTurns(messages, 8)).toEqual(messages)
    })
})

describe('a page of a list of conversations', () => {
    it('takes a valid limit only, and none past the most a list reads', () => {
        expect(conversationListLimitOf('30')).toBe(30)
        expect(conversationListLimitOf(undefined)).toBeUndefined()
        expect(conversationListLimitOf('0')).toBeUndefined()
        expect(conversationListLimitOf('2.5')).toBeUndefined()
        expect(conversationListLimitOf(String(CONVERSATION_LIST_MAX + 1))).toBeUndefined()
    })

    it('sends only what it asks', () => {
        expect(conversationListQueryOf({ limit: 30 })).toEqual({ limit: '30' })
        expect(conversationListQueryOf({ limit: 30, before: '2026-12-10T08:00:00Z', with: 's1' })).toEqual({ limit: '30', before: '2026-12-10T08:00:00Z', with: 's1' })
    })
})
