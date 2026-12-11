import { z } from 'zod'

// A memory is a fact, not a document: a longer text is several memories, or a file the coworker reads.
export const MAX_MEMORY_CHARS = 20_000

// A memory written before the cap existed can be any size, and a recall puts it whole in the prompt.
export function clipMemoryContent(content: string): string {
    if (content.length <= MAX_MEMORY_CHARS) return content
    return `${content.slice(0, MAX_MEMORY_CHARS)}… [${content.length - MAX_MEMORY_CHARS} more characters not shown]`
}

export const memorySchema = z.object({
    id: z.string(),
    kind: z.string(),
    tags: z.array(z.string()),
    createdAt: z.string(),
    content: z.string(),
    lastAccessedAt: z.string().nullable().optional(),
    accessCount: z.number().optional(),
    strength: z.number().optional(),
    status: z.enum(['active', 'dormant']).optional(),
})
export type Memory = z.infer<typeof memorySchema>

export const memoriesListSchema = z.object({ memories: z.array(memorySchema) })
