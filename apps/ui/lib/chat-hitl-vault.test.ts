import { describe, expect, it } from 'vitest'
import { pendingSecretVault } from '@rerun/contracts'

describe('pendingSecretVault', () => {
    it('reads where the form sends the values, and nothing when it is the agent', () => {
        expect(pendingSecretVault({ secrets: [] })).toBeNull()
        expect(pendingSecretVault({ vault: '{"name":"OpenAI key","agentIds":["a1"],"sharedWithAll":false}' })).toEqual({ name: 'OpenAI key', agentIds: ['a1'], sharedWithAll: false })
        expect(pendingSecretVault({ vault: { entryId: ' item-1 ' } })).toEqual({ entryId: 'item-1' })
    })

    it('keeps only the headers of a server that name a variable', () => {
        const vault = pendingSecretVault({ vault: { name: 'Docs', mcpServer: { url: 'https://docs.acme.test/mcp', headers: [{ header: 'Authorization', key: 'DOCS_TOKEN' }, { header: 'X-Bad', key: 'lower' }] } } })
        expect(vault?.mcpServer).toEqual({ url: 'https://docs.acme.test/mcp', headers: [{ header: 'Authorization', key: 'DOCS_TOKEN' }] })
    })

    it('keeps the word a header carries before the value', () => {
        const vault = pendingSecretVault({ vault: { mcpServer: { url: 'https://docs.acme.test/mcp', headers: [{ header: 'Authorization', key: 'DOCS_TOKEN', prefix: 'Bearer' }] } } })
        expect(vault?.mcpServer?.headers).toEqual([{ header: 'Authorization', key: 'DOCS_TOKEN', prefix: 'Bearer' }])
    })

    it('keeps a server whose key goes in its address, with no header', () => {
        const vault = pendingSecretVault({ vault: { mcpServer: { url: 'https://docs.acme.test/mcp', params: '[{"param":"api_key","key":"DOCS_TOKEN"},{"param":"x","key":"lower"}]' } } })
        expect(vault?.mcpServer).toEqual({ url: 'https://docs.acme.test/mcp', headers: [], params: [{ param: 'api_key', key: 'DOCS_TOKEN' }] })
        expect(pendingSecretVault({ vault: { mcpServer: { url: 'https://docs.acme.test/mcp', params: [] } } })).toEqual({})
    })
})
