import { describe, expect, it } from 'vitest'

import { pnpmNodeProblem } from './check-pnpm-node.mjs'

describe('pnpmNodeProblem', () => {
    it('stops the standalone pnpm that embeds Node 18', () => {
        const problem = pnpmNodeProblem('pnpm/8.15.4 npm/? node/v18.5.0 darwin arm64')
        expect(problem).toContain('pnpm 8.15.4 runs on Node 18.5.0')
        expect(problem).toContain('corepack enable pnpm')
    })

    it('lets a pnpm running on Node 20 or more through', () => {
        expect(pnpmNodeProblem('pnpm/8.15.4 npm/? node/v20.19.0 linux x64')).toBeNull()
        expect(pnpmNodeProblem('pnpm/8.15.4 npm/? node/v24.22.1 darwin arm64')).toBeNull()
    })

    it('says nothing when the install was not run by pnpm', () => {
        expect(pnpmNodeProblem(undefined)).toBeNull()
        expect(pnpmNodeProblem('npm/10.9.0 node/v18.20.0 darwin arm64 workspaces/false')).toBeNull()
    })
})
