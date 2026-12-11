import { coerceJsonArray } from './json-input.js'

// Where the Chief of Staff's form sends the values instead of its own variables: a new secret of the
// Vault, a custom MCP server whose headers or address parameters they fill, or the keys of an entry
// already there.
export type SecretVaultTarget = {
    entryId?: string
    name?: string
    agentIds?: string[]
    sharedWithAll?: boolean
    // `prefix`: a word the header carries before the value typed, like Bearer. `params`: the
    // parameters of the address that carry a key, like `api_key`.
    mcpServer?: { url: string; headers: { header: string; key: string; prefix?: string }[]; params?: { param: string; key: string }[] }
}

const SECRET_KEY = /^[A-Z][A-Z0-9_]*$/

export function pendingSecretVault(input: Record<string, unknown>): SecretVaultTarget | null {
    const raw = coerceJsonArray(input.vault)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const vault = raw as Record<string, unknown>
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
    const agentIds = coerceJsonArray(vault.agentIds)
    const server = (coerceJsonArray(vault.mcpServer) ?? null) as Record<string, unknown> | null
    const listOf = (value: unknown) => {
        const list = coerceJsonArray(value)
        return Array.isArray(list) ? list : []
    }
    const headers = server && typeof server === 'object' ? listOf(server.headers) : []
    const params = server && typeof server === 'object' ? listOf(server.params) : []
    const mcpServer =
        server && typeof server === 'object' && text(server.url)
            ? {
                  url: text(server.url) as string,
                  headers: headers.flatMap(value => {
                      const item = (value ?? {}) as { header?: unknown; key?: unknown; prefix?: unknown }
                      const header = text(item.header)
                      const key = text(item.key)
                      const prefix = text(item.prefix)
                      return header && key && SECRET_KEY.test(key) ? [{ header, key, ...(prefix ? { prefix } : {}) }] : []
                  }),
                  ...(params.length > 0
                      ? {
                            params: params.flatMap(value => {
                                const item = (value ?? {}) as { param?: unknown; key?: unknown }
                                const param = text(item.param)
                                const key = text(item.key)
                                return param && key && SECRET_KEY.test(key) ? [{ param, key }] : []
                            }),
                        }
                      : {}),
              }
            : undefined
    return {
        ...(text(vault.entryId) ? { entryId: text(vault.entryId) } : {}),
        ...(text(vault.name) ? { name: text(vault.name) } : {}),
        ...(Array.isArray(agentIds) ? { agentIds: agentIds.filter((id): id is string => typeof id === 'string' && id.length > 0) } : {}),
        ...(typeof vault.sharedWithAll === 'boolean' ? { sharedWithAll: vault.sharedWithAll } : {}),
        ...(mcpServer && (mcpServer.headers.length > 0 || (mcpServer.params?.length ?? 0) > 0) ? { mcpServer } : {}),
    }
}
