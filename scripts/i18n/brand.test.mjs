import { describe, expect, it } from 'vitest'

import { RERUN_KEYS } from './brand.mjs'
import { flatten, namespaces, readNamespace } from './catalog.mjs'

const sourceKeys = namespaces().flatMap(ns => Object.keys(flatten(readNamespace('en', ns))).map(key => `${ns}.${key}`))

describe('RERUN_KEYS', () => {
    // A pattern left behind by a deleted key would let a future key of the same name say "Rerun" unnoticed.
    it('names only keys that exist', () => {
        const dead = RERUN_KEYS.filter(pattern => !sourceKeys.some(id => pattern.test(id))).map(String)
        expect(dead).toEqual([])
    })
})
