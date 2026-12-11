import { z } from 'zod'

export const sessionSourceSchema = z.enum(['dashboard', 'builder', 'schedule', 'agent', 'delegate', 'api', 'trigger'])
export type SessionSource = z.infer<typeof sessionSourceSchema>

export const sessionSchema = z.object({
    id: z.string(),
    agentId: z.string(),
    title: z.string(),
    status: z.string(),
    source: sessionSourceSchema.default('dashboard'),
    originAgentId: z.string().nullable().default(null),
    originSessionId: z.string().nullable().default(null),
    createdAt: z.string(),
    updatedAt: z.string(),
})
export type Session = z.infer<typeof sessionSchema>

export const sessionsListSchema = z.object({ sessions: z.array(sessionSchema) })

export const messageRoleSchema = z.enum(['user', 'assistant', 'tool'])
export type MessageRole = z.infer<typeof messageRoleSchema>

export const messageSchema = z.object({
    id: z.string(),
    sessionId: z.string(),
    role: messageRoleSchema,
    contentJson: z.string(),
    toolCallsJson: z.string().nullable(),
    // Absent on an engine older than message attribution, null when nobody typed the message.
    authorId: z.string().nullish(),
    // Who sent it for that author, `foreman` for the Chief of Staff. Absent on an older engine.
    authorVia: z.string().nullish(),
    createdAt: z.string(),
})
export type Message = z.infer<typeof messageSchema>

// `olderCursor` comes with a page only (`turns`, `before`, `from`): the message the page before it ends
// on, null once the first message is on the page.
export const messagesListSchema = z.object({ messages: z.array(messageSchema), olderCursor: z.string().nullish() })

// How many turns a conversation opens on, and the most a page may ask for. A turn runs from a message of
// the user to the next one, whatever it holds: 8 turns are some 16 to 30 messages.
export const MESSAGE_PAGE_TURNS = 8
export const MESSAGE_PAGE_MAX_TURNS = 200

// How many pages a link to a message reads back before giving up: some 600 turns.
export const MESSAGE_SEEK_PAGES = 75
