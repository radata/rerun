import { describe, expect, it } from 'vitest'

import { applyMoves, movesBetween } from './open-chats.js'

const permutations = (ids: string[]): string[][] => (ids.length <= 1 ? [ids] : ids.flatMap((id, i) => permutations([...ids.slice(0, i), ...ids.slice(i + 1)]).map(rest => [id, ...rest])))

describe('moving open threads', () => {
    it('puts a thread first, or right after another', () => {
        expect(applyMoves(['a', 'b', 'c', 'd'], [{ sessionId: 'd', afterId: null }])).toEqual(['d', 'a', 'b', 'c'])
        expect(applyMoves(['a', 'b', 'c', 'd'], [{ sessionId: 'a', afterId: 'c' }])).toEqual(['b', 'c', 'a', 'd'])
    })

    it('leaves out a move of a thread not open, or after one not open', () => {
        expect(applyMoves(['a', 'b'], [{ sessionId: 'x', afterId: null }, { sessionId: 'a', afterId: 'x' }, { sessionId: 'a', afterId: 'a' }])).toEqual(['a', 'b'])
    })

    it('says one drag as one move', () => {
        expect(movesBetween(['a', 'b', 'c', 'd'], ['d', 'a', 'b', 'c'])).toEqual([{ type: 'move', sessionId: 'd', afterId: null }])
        expect(movesBetween(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a'])).toEqual([{ type: 'move', sessionId: 'a', afterId: 'd' }])
        expect(movesBetween(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([])
    })

    it('ignores the threads only one side holds', () => {
        expect(movesBetween(['a', 'b', 'c'], ['c', 'new', 'a'])).toEqual([{ type: 'move', sessionId: 'a', afterId: 'c' }])
    })

    it('turns any order into any other, on a hub that also holds threads opened elsewhere', () => {
        const before = ['a', 'b', 'c', 'd', 'e']
        for (const after of permutations(before)) {
            expect(applyMoves(before, movesBetween(before, after))).toEqual(after)
            expect(applyMoves(['x', ...before, 'y'], movesBetween(before, after)).filter(id => before.includes(id))).toEqual(after)
        }
    })
})
