import { z } from 'zod'

import { coworkerLookSchema } from './coworker-look.js'

// GET /rewind on the engine: what every coworker of the machine did in [from, to). Hours are
// counted in UTC: the hub moves them into the workspace's time zone.
export const engineRewindQuerySchema = z.object({
    from: z.string().datetime(),
    to: z.string().datetime(),
})
export type EngineRewindQuery = z.infer<typeof engineRewindQuerySchema>

export const engineRewindSchema = z.object({
    from: z.string(),
    to: z.string(),
    coworkers: z.array(
        z.object({
            agentId: z.string(),
            runs: z.number().int(),
            // Time the coworker spent working on its runs, waits for a person left out.
            workMs: z.number(),
            // Runs another coworker asked it for.
            delegatedRuns: z.number().int(),
        }),
    ),
    // Runs started in each UTC hour that had any, as `YYYY-MM-DDTHH`.
    hours: z.array(z.object({ hour: z.string(), runs: z.number().int() })),
    longestRun: z.object({ agentId: z.string(), title: z.string(), workMs: z.number() }).nullable(),
    // Calls to the tools of each app, by the app's catalog slug.
    apps: z.array(z.object({ slug: z.string(), calls: z.number().int() })),
    pagesRead: z.number().int(),
    // Characters of text the coworkers wrote: the hub turns them into an estimate of words.
    textChars: z.number(),
    filesWritten: z.number().int(),
    memory: z.object({ agentId: z.string(), content: z.string(), recalls: z.number().int() }).nullable(),
    firstRunAt: z.string().nullable(),
})
export type EngineRewind = z.infer<typeof engineRewindSchema>

export const REWIND_PERSONAS = ['night-shift', 'lead-machine', 'conductor', 'researcher'] as const
export const rewindPersonaSchema = z.enum(REWIND_PERSONAS)
export type RewindPersona = z.infer<typeof rewindPersonaSchema>

export const rewindCoworkerSchema = z.object({
    id: z.string(),
    name: z.string(),
    runs: z.number(),
    hours: z.number(),
    look: coworkerLookSchema.nullable().optional(),
})
export type RewindCoworker = z.infer<typeof rewindCoworkerSchema>

export const rewindAppSchema = z.object({
    slug: z.string(),
    name: z.string(),
    // A path under /services or a full URL, as the services catalog stores it.
    logo: z.string(),
    calls: z.number(),
})
export type RewindApp = z.infer<typeof rewindAppSchema>

// The year of a workspace, as its Rewind story tells it.
export const rewindYearSchema = z.object({
    year: z.number().int(),
    workspaceName: z.string(),
    // Set when the workspace was created during the year: its Rewind counts its first days.
    startedOn: z.string().nullable(),
    hoursWorked: z.number(),
    runs: z.number(),
    // Sorted by runs, the first one is the coworker of the year.
    coworkers: z.array(rewindCoworkerSchema),
    // Runs started in each hour of the day, 0 to 23, in the workspace's time zone.
    hourly: z.array(z.number()).length(24),
    busiestDay: z.object({ date: z.string(), runs: z.number() }),
    longestRun: z.object({ title: z.string(), coworker: z.string(), minutes: z.number() }),
    // Sorted by calls.
    apps: z.array(rewindAppSchema),
    pagesRead: z.number(),
    wordsWritten: z.number(),
    filesWritten: z.number(),
    // Kept out of everything public: its text belongs to the workspace.
    memory: z.object({ content: z.string(), recalls: z.number(), coworker: z.string() }).nullable(),
    persona: rewindPersonaSchema,
    // Share of Rerun workspaces that did more runs, in percent. Null below a meaningful sample.
    topPercent: z.number().nullable(),
})
export type RewindYear = z.infer<typeof rewindYearSchema>

export const NIGHT_HOURS = [23, 0, 1, 2, 3, 4, 5, 6]

// The brand a Rewind is told in, for a page that has no session to read it from (the mobile app's view).
export const rewindBrandSchema = z.object({
    organizationId: z.string().nullable(),
    name: z.string(),
    iconUrl: z.string().nullable(),
    color: z.string().nullable(),
    chiefOfStaffImageUrl: z.string().nullable(),
})
export type RewindBrand = z.infer<typeof rewindBrandSchema>

// GET /api/v1/rewind: the workspace's Rewind while it can be watched, null otherwise, and the address
// of its public page once a member shared it.
export const rewindViewSchema = z.object({
    year: rewindYearSchema.nullable(),
    shareUrl: z.string().nullable(),
    brand: rewindBrandSchema,
})
export type RewindView = z.infer<typeof rewindViewSchema>

export const rewindSharedSchema = z.object({ shareUrl: z.string() })

export const REWIND_CARD_FORMATS = ['story', 'og'] as const
export const rewindCardQuerySchema = z.object({ format: z.enum(REWIND_CARD_FORMATS) })

// What the story the mobile app shows in its web view asks the app to do: the buttons of its last
// slide and its close button.
export const REWIND_EMBED_ACTIONS = ['close', 'download', 'copyLink', 'share', 'stopSharing'] as const
export type RewindEmbedAction = (typeof REWIND_EMBED_ACTIONS)[number]
