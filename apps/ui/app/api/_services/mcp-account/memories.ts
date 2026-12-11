import { MAX_MEMORY_CHARS } from '@rerun/contracts'
import { z } from 'zod'

import { createMemory as engineCreateMemory } from '@/lib/engine/client'
import { MAX_MEMORIES_PER_CALL } from '@/lib/mcp/account-tools'
import { mcpArg, parseArgs } from '@/lib/mcp/args'

import { resolveAgentTarget } from '../chat.service'
import type { AccountToolHandler } from './context'

type MemoryEntry = { content: string; kind?: string; tags?: string[] }

function readMemoryEntries(value: unknown): MemoryEntry[] {
    if (!Array.isArray(value) || value.length === 0) throw new Error('memories must be a non-empty array of { content, kind?, tags? }.')
    if (value.length > MAX_MEMORIES_PER_CALL) throw new Error(`At most ${MAX_MEMORIES_PER_CALL} memories per call. Send the rest in another call.`)
    return value.map((entry, index) => {
        const content = typeof entry === 'object' && entry !== null ? (entry as { content?: unknown }).content : undefined
        if (typeof content !== 'string' || !content.trim()) throw new Error(`memories[${index}].content must be a non-empty string.`)
        if (content.length > MAX_MEMORY_CHARS) throw new Error(`memories[${index}] is over ${MAX_MEMORY_CHARS} characters. Split it into several memories.`)
        const { kind, tags } = entry as { kind?: unknown; tags?: unknown }
        return { content, ...(typeof kind === 'string' ? { kind } : {}), ...(Array.isArray(tags) ? { tags: tags.filter((tag): tag is string => typeof tag === 'string') } : {}) }
    })
}

const writeMemoryArgs = z.object({ agentId: mcpArg.required('agentId'), memories: mcpArg.read(readMemoryEntries) })

export const memoryTools: Record<string, AccountToolHandler> = {
    write_memory: async ({ actor, args }) => {
        const { agentId, memories } = parseArgs(writeMemoryArgs, args)
        const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)
        const written: string[] = []
        const failed: { index: number; error: string }[] = []
        // One at a time: each write embeds through the hub, and a burst of a hundred would
        // queue there anyway while making a partial failure harder to report entry by entry.
        for (const [index, memory] of memories.entries()) {
            try {
                const { id } = await engineCreateMemory(conn, engineAgentId, memory)
                if (id) written.push(id)
            } catch (err) {
                failed.push({ index, error: err instanceof Error ? err.message : 'Write failed' })
            }
        }
        return { written: written.length, ids: written, ...(failed.length > 0 ? { failed } : {}) }
    },
}
