import { z } from 'zod'

import { agentDetailSchema } from './agent.js'
import { coworkerLookSchema } from './coworker-look.js'
import { workspaceFeaturesSchema } from './workspace-features.js'

// A member of the workspace. Admins run it (billing, members, keys, AI providers).
export const workspaceRoleSchema = z.enum(['admin', 'member'])
export type WorkspaceRole = z.infer<typeof workspaceRoleSchema>

export const workspaceSummarySchema = z.object({
    id: z.number(),
    name: z.string().nullable(),
    iconUrl: z.string().nullable(),
    plan: z.string(),
    // A subscription in force, a trial included: without one the workspace has no machine to run coworkers.
    subscribed: z.boolean(),
    // The caller's role in it. Absent from a server older than roles, where every member ran the
    // workspace.
    role: workspaceRoleSchema.optional(),
    // Whether a member uses every Box open to the workspace or only the ones named to them. Absent
    // from a server older than access by Box.
    boxScope: z.enum(['all', 'assigned']).optional(),
    // What the organization that runs the workspace leaves its client, where one does. Absent
    // elsewhere, and from a server older than these settings: every feature is open.
    features: workspaceFeaturesSchema.optional(),
    // Whether the workspace has a Chief of Staff: an organization's has none. Absent from a server
    // older than this, and from the list of workspaces: it has one.
    chiefOfStaff: z.boolean().optional(),
    // The organization that runs the workspace: the name the app gives the product there, the address
    // that takes the questions, and its own legal pages (null where it has none, never Rerun's). Absent
    // for Rerun's own, from the list of workspaces, and from a server older than this.
    brand: z.object({ name: z.string(), supportEmail: z.string().nullable(), privacyUrl: z.string().nullable(), termsUrl: z.string().nullable() }).optional(),
})
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>

// Who sees a Box: every member of the workspace, or only the people named on it.
export const boxVisibilitySchema = z.enum(['workspace', 'restricted'])

// The caller's level on a Box and on every coworker in it: `use` talks to them, `manage` changes
// what they are. A Box the caller cannot reach is never sent. Absent from an older server, where
// every member managed every Box.
export const boxAccessSchema = z.enum(['use', 'manage'])
export type BoxAccessLevel = z.infer<typeof boxAccessSchema>

export const boxSchema = z.object({
    id: z.string(),
    name: z.string().nullable(),
    createdAt: z.string().nullable(),
    // Runs on an instance Rerun provisioned, as opposed to an engine the workspace hosts itself.
    managed: z.boolean(),
    visibility: boxVisibilitySchema.optional(),
    access: boxAccessSchema.optional(),
})
export type Box = z.infer<typeof boxSchema>

export const agentStatusSchema = z.enum(['idle', 'working', 'error', 'waiting_human', 'offline'])
export type AgentStatus = z.infer<typeof agentStatusSchema>

export const boardAgentSchema = z.object({
    id: z.string(),
    name: z.string(),
    handle: z.string().nullable(),
    description: z.string().nullable(),
    templateId: z.string().nullable(),
    status: agentStatusSchema,
    workspaceId: z.number(),
    spaceId: z.string(),
    disabledAt: z.string().nullable(),
    disabledReason: z.string().nullable(),
    // The look it was given, null when its buddy keeps the one hashed from its id. Optional: a
    // server older than the field sends none.
    look: coworkerLookSchema.nullable().optional(),
    // The caller's level on the coworker's Box.
    access: boxAccessSchema.optional(),
})
export type BoardAgent = z.infer<typeof boardAgentSchema>

// What each engine answered for its agents on the last poll. `unconfigured` is an agent whose Box
// has no engine behind it yet.
export const agentHealthSchema = z.record(z.string(), z.union([agentStatusSchema, z.literal('unconfigured')]))

export const agentViewSchema = z.object({
    agent: boardAgentSchema,
    // Null for a switched-off agent: nothing on its Box answers for it.
    detail: agentDetailSchema.nullable(),
    // Always false since template content is no longer sealed; kept because shipped mobile builds
    // parse it as a required field.
    locked: z.boolean(),
    // Why its latest conversation in error failed, in the provider's own words, null when none is.
    // Optional: a server older than the field sends none.
    lastError: z.object({ message: z.string(), conversationId: z.string() }).nullable().optional(),
})
export type AgentView = z.infer<typeof agentViewSchema>
