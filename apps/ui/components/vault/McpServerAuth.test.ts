import { describe, expect, it } from 'vitest'

import { keyedTarget, NO_AUTH } from './McpServerAuth'

const withKey = (key: string, patch: Partial<typeof NO_AUTH> = {}) => ({ ...NO_AUTH, mode: 'key' as const, key, ...patch })

describe('keyedTarget', () => {
    it('sends a key as a Bearer header, a pasted "Bearer" kept once', () => {
        expect(keyedTarget(withKey('abc'))).toEqual({ headers: [{ name: 'Authorization', value: 'Bearer abc' }], query: [] })
        expect(keyedTarget(withKey('  bearer abc '))).toEqual({ headers: [{ name: 'Authorization', value: 'Bearer abc' }], query: [] })
    })

    it('sends a key of the address as a parameter, never written into the address', () => {
        expect(keyedTarget(withKey('abc', { place: 'query', param: 'token' }))).toEqual({ headers: [], query: [{ name: 'token', value: 'abc' }] })
        expect(keyedTarget(withKey('abc', { place: 'query', param: '  ' }))).toEqual({ headers: [], query: [{ name: 'api_key', value: 'abc' }] })
    })

    it('sends nothing without a key, or once custom headers are chosen', () => {
        expect(keyedTarget(NO_AUTH)).toBeNull()
        expect(keyedTarget(withKey('   '))).toBeNull()
        expect(keyedTarget(withKey('abc', { mode: 'headers' }))).toBeNull()
    })
})
