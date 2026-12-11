import { BOX_MANAGE_ONLY, BOX_NOT_FOUND, COWORKER_NOT_FOUND, enforce, readSpaceAccess, type Actor } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import {
    createAgent as engineCreateAgent,
    deleteAgent as engineDeleteAgent,
    duplicateAgent as engineDuplicateAgent,
    importAgentArchive,
    listSchedules,
    patchAgent as enginePatchAgent,
    updateSchedule,
} from '@/lib/engine/client'
import { removeCoworkerSlackApps } from '@/lib/apps/slack/connections'
import { followCoworkerInSlack } from '@/lib/apps/slack/profile'
import type { EngineAgentConfigPatch } from '@/lib/engine/types'
import { agentKindPolicy, FOREMAN_AGENT_ID, parseCoworkerLook, type CoworkerImageRef, type CoworkerLook, reportBestEffortFailure } from '@rerun/contracts'
import { hashedBuddyLook } from '@rerun/ui/iso-grid/buddy-look'
import { UNPLACED_COL, agentsOverlap, isPlaced } from '@/lib/board/iso'
import { agentAnchorRange, grownSpaceRect, spaceBounds, type NewSpaceRect } from '@/lib/board/space-layout'
import type { GridPosition } from '@/lib/board/types'
import { workspaceTimezoneFor } from '@/app/api/_services/agent-timezone.service'
import { coworkerLanguageFor } from '@/app/api/_services/coworker-language.service'
import { syncCoworkerBoxes } from '@/app/api/_services/coworker-box.service'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle, selectSingle } from '@/supabase/supabase-helpers'
import { sanitizeIdentifier } from '@/lib/utils'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { duplicateAgentName } from '@/lib/copy-name'
import { PLAN_LIMIT_REASON, hasFreeAgentSlot } from './capacity.service'
import { getSpaceConnection } from './space.service'
import { getWorkspaceConnection } from './workspace-engine.service'
import { AppError, failure, type ActionFailure } from '@/lib/i18n/action-error'
import { emitCoworkerChange, emitCoworkerDeleted } from '@/lib/webhooks/hub-events'

type CreateAgentParams = {
    name: string
    description?: string
    soulMd?: string
    // The INSTALL.md a copy of this agent replays on its new owner's account. Only meaningful
    // alongside config.setup.required, which is what decides whether it ever runs.
    installMd?: string
    // Who creates it. Creating a coworker in a Box takes `manage` on that Box.
    actor: Actor
    workspaceId: number
    spaceId: string
    // Explicit grid anchor chosen by the user during placement. When omitted we fall
    // back to landingCell (programmatic creation without a placement step).
    position?: GridPosition
    // Model, tool families and self-improvement flags to apply at creation rather than in a
    // follow-up patch, so an agent is never briefly live under settings nobody asked for.
    config?: Omit<EngineAgentConfigPatch, 'name' | 'displayName' | 'description'>
    // The look it was dressed in while it was being made. Left out, its buddy is hashed from its id.
    look?: CoworkerLook
    // Decided by a caller that creates several agents at once: the handle and the free slot are
    // read-then-write, and re-reading them per agent would hand two parallel creations the same one.
    handle?: string
    enabled?: boolean
}

type ServiceRoleClient = ReturnType<typeof createServiceRoleClient>

// The first free anchor (top/north cell) of `bounds` where a coworker's footprint fits without
// overlapping one already there, read row by row.
function firstFreeCell(bounds: NewSpaceRect, anchors: GridPosition[]): GridPosition | null {
    const { colMin, colMax, rowMin, rowMax } = agentAnchorRange(bounds)
    for (let row = rowMin; row <= rowMax; row++) {
        for (let col = colMin; col <= colMax; col++) {
            if (!anchors.some(o => agentsOverlap({ col, row }, o))) return { col, row }
        }
    }
    return null
}

// Where a coworker arriving in a Box without a chosen cell lands, so it sits on the grid instead of
// waiting in the unplaced toolbar. A full Box grows by one coworker's strip on a face no other Box
// blocks (`grownSpaceRect`), and the coworker takes a cell of that strip. Null only when the Box is
// boxed in on every face.
// The growth is written only if the Box still has the bounds it was read with: two coworkers landing
// at once would otherwise each grow it from the same rect, and one of them would sit outside it.
export async function takeFreeCellInSpace(supabase: ServiceRoleClient, spaceId: string): Promise<GridPosition | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
        const { data: space } = await selectSingle(supabase, 'spaces', ['workspace_id', 'col_start', 'row_start', 'col_end', 'row_end'] as const, { id: spaceId })
        if (!space) return null

        const { data: occupants } = await selectMany(supabase, 'agents', ['col', 'row'] as const, { space_id: spaceId })
        const anchors = (occupants ?? []).filter(a => isPlaced(a)).map(a => ({ col: a.col, row: a.row }))

        const free = firstFreeCell(spaceBounds(space), anchors)
        if (free) return free

        const { data: neighbours, error: neighboursError } = await selectMany(supabase, 'spaces', ['col_start', 'row_start', 'col_end', 'row_end'] as const, { workspace_id: space.workspace_id, id: { neq: spaceId } })
        if (neighboursError) throw new Error(`Failed to read the Boxes around the Box: ${neighboursError.message}`)
        const grown = grownSpaceRect(space, neighbours ?? [])
        if (!grown) return null

        const { data: written, error } = await supabase
            .from('spaces')
            .update<Database['public']['Tables']['spaces']['Update']>({ col_start: grown.colStart, row_start: grown.rowStart, col_end: grown.colEnd, row_end: grown.rowEnd })
            .eq('id', spaceId)
            .eq('col_start', space.col_start)
            .eq('row_start', space.row_start)
            .eq('col_end', space.col_end)
            .eq('row_end', space.row_end)
            .select('id')
        if (error) throw new Error(`Failed to grow the Box: ${error.message}`)
        if (written?.length) return firstFreeCell(grown, anchors)
    }
    return null
}

// A creation already has its coworker on the engine when it looks for a cell: a Box that cannot be
// grown right now leaves it unplaced, as before Boxes grew, rather than failing past the rollback.
export async function landingCell(supabase: ServiceRoleClient, spaceId: string, position: GridPosition | undefined): Promise<GridPosition | null> {
    if (position) return position
    return takeFreeCellInSpace(supabase, spaceId).catch(err => {
        reportBestEffortFailure(err, 'coworker left unplaced: its Box could not grow', { spaceId })
        return null
    })
}

// Moving an agent between two Boxes is three columns: a Box is a rectangle on the board, the whole
// workspace runs on one engine, and the agent keeps its folder, its handle and its sessions. The
// anchor has to move with it: a tile is drawn at its own col/row whichever Box owns it, so keeping
// the old one would park it in the rectangle it just left.
// Moving changes who sees the coworker, so it takes `manage` on the Box it leaves and on the one it
// joins. `sidebarOrder` places it in the new Box's list in the Simple view, at its end without it.
export async function moveAgentToBox(agentId: string, spaceId: string, actor: Actor, sidebarOrder?: number): Promise<{ ok: true; position: GridPosition } | ActionFailure> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['space_id', 'workspace_id'] as const, { id: agentId })
    if (!agent || agent.workspace_id !== actor.workspaceId) return failure(COWORKER_NOT_FOUND)
    if (agent.space_id === spaceId) return failure('coworkerAlreadyInBox')
    const [from, to] = await Promise.all([readSpaceAccess(actor, agent.space_id), readSpaceAccess(actor, spaceId)])
    if (from === 'none') return failure(COWORKER_NOT_FOUND)
    if (to === 'none') return failure(BOX_NOT_FOUND)
    if (from !== 'manage' || to !== 'manage') return failure(BOX_MANAGE_ONLY)

    const position = (await takeFreeCellInSpace(supabase, spaceId)) ?? (await cellOutsideTheGrid(supabase, agent.workspace_id))
    if (!position) return failure('boxFull')

    const { error } = await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ space_id: spaceId, col: position.col, row: position.row, sidebar_order: sidebarOrder ?? null }).eq('id', agentId)
    if (error) return { ok: false, error: `Failed to move agent: ${error.message}` }

    // What it already added to the Brain stays filed under the Box it was in; what it adds next
    // goes under this one.
    await syncCoworkerBoxes(actor.workspaceId)
    void emitCoworkerChange(agentId, 'coworker.updated', { fields: ['box'], box_id: spaceId })
    return { ok: true, position }
}

// A Box boxed in on every face, which cannot grow, refuses a move rather than taking the coworker
// unplaced: on the board an unplaced agent leaves the grid, and the toolbar badge that brings it back
// is a worse place than the one it had. A workspace an organization runs has no grid to make room on,
// so there the coworker goes unplaced, as a creation into such a Box already does.
async function cellOutsideTheGrid(supabase: ReturnType<typeof createServiceRoleClient>, workspaceId: number): Promise<GridPosition | null> {
    const { data: workspace } = await selectSingle(supabase, 'workspaces', ['organization_id'] as const, { id: workspaceId })
    return isManagedWorkspace(workspace) ? { col: UNPLACED_COL, row: UNPLACED_COL } : null
}

async function assertCanCreateIn(actor: Actor, workspaceId: number, spaceId: string): Promise<void> {
    if (actor.workspaceId !== workspaceId) throw new AuthorizationError(BOX_NOT_FOUND)
    enforce(await readSpaceAccess(actor, spaceId), 'manage', BOX_NOT_FOUND)
}

function allocateHandle(displayName: string, taken: Set<string>): string {
    const base = sanitizeIdentifier(displayName).replace(/^_+|_+$/g, '') || 'agent'
    let candidate = base
    for (let i = 2; taken.has(candidate); i++) candidate = `${base}_${i}`
    return candidate
}

// The mention token / call_agent resolution key. Derived from the free display name, unique per
// workspace (suffix _2, _3, … on collision), and kept equal to the engine's config.name so
// @mentions resolve on the engine. Workspace-wide rather than per Box, because every Box of a
// workspace now runs on the same engine, where one name means one agent. `foreman` is always taken:
// the Chief of Staff is mentioned by its fixed id, which its row does not carry as a handle.
export async function deriveUniqueHandle(supabase: ReturnType<typeof createServiceRoleClient>, workspaceId: number, displayName: string, excludeAgentId?: string): Promise<string> {
    const { data } = await selectMany(supabase, 'agents', ['id', 'handle'] as const, { workspace_id: workspaceId })
    const taken = new Set([FOREMAN_AGENT_ID, ...(data ?? []).filter(a => a.id !== excludeAgentId && a.handle).map(a => a.handle as string)])
    return allocateHandle(displayName, taken)
}

// A batch allocates against one growing set: the singular form re-reads the table on every call,
// so two agents created in the same pass would be handed the same handle, neither being inserted
// yet.
export async function deriveUniqueHandles(supabase: ReturnType<typeof createServiceRoleClient>, workspaceId: number, displayNames: string[]): Promise<string[]> {
    const { data } = await selectMany(supabase, 'agents', ['handle'] as const, { workspace_id: workspaceId })
    const taken = new Set([FOREMAN_AGENT_ID, ...(data ?? []).filter(a => a.handle).map(a => a.handle as string)])
    return displayNames.map(displayName => {
        const handle = allocateHandle(displayName, taken)
        taken.add(handle)
        return handle
    })
}

export async function createAgent(params: CreateAgentParams) {
    const { name, description, soulMd, installMd, workspaceId, spaceId, position, config, look } = params

    if (!name || !workspaceId || !spaceId) {
        throw new Error('name, workspaceId and spaceId are required')
    }
    await assertCanCreateIn(params.actor, workspaceId, spaceId)

    // The plan caps active agents, not stored ones: without a free slot the agent is still built,
    // it just arrives switched off and waits for the user to free a slot or buy one.
    const enabled = params.enabled ?? (await hasFreeAgentSlot(workspaceId))

    const conn = await getSpaceConnection(spaceId)
    const supabase = createServiceRoleClient()
    const handle = params.handle ?? (await deriveUniqueHandle(supabase, workspaceId, name))

    // The engine scaffolds the agent (SOUL.md, config.json, workspace) and
    // returns its canonical id. We mirror only what the grid UI needs. The engine
    // stores the handle as config.name (mention/resolution key); the free display
    // name goes to displayName (used in the SOUL prompt).
    const [language, timezone] = await Promise.all([config?.language ?? coworkerLanguageFor(supabase, workspaceId), config?.timezone ?? workspaceTimezoneFor(supabase, workspaceId)])
    const detail = await engineCreateAgent(conn, {
        config: { ...config, name: handle, displayName: name, description: description || undefined, enabled, ...(language ? { language } : {}), ...(timezone ? { timezone } : {}) },
        soul: soulMd || undefined,
        install: installMd || undefined,
    })

    const cell = await landingCell(supabase, spaceId, position)
    const { data: agent, error } = await supabase
        .from('agents')
        .insert<Database['public']['Tables']['agents']['Insert']>({
            name,
            handle,
            description: description || null,
            engine_agent_id: detail.id,
            workspace_id: workspaceId,
            space_id: spaceId,
            col: cell ? cell.col : UNPLACED_COL,
            row: cell ? cell.row : UNPLACED_COL,
            disabled_at: enabled ? null : new Date().toISOString(),
            disabled_reason: enabled ? null : PLAN_LIMIT_REASON,
            look: look ? withoutPicture(look) : null,
        })
        .select()
        .single()

    if (error || !agent) {
        // Roll back the engine-side agent so we don't leak orphans.
        await engineDeleteAgent(conn, detail.id).catch(err => reportBestEffortFailure(err, 'engine agent not deleted'))
        throw new Error(`Failed to persist agent: ${error?.message ?? 'unknown error'}`)
    }

    await syncCoworkerBoxes(workspaceId)
    void emitCoworkerChange(agent.id, 'coworker.created', { how: 'built', enabled })
    return agent
}

type ImportAgentParams = {
    // Who creates it. Creating a coworker in a Box takes `manage` on that Box.
    actor: Actor
    archive: Blob
    name: string
    handle: string
    workspaceId: number
    spaceId: string
    // Grid anchor chosen by the user while placing this agent, same contract as createAgent.
    position?: GridPosition
    // The template this folder came from: without it there is no way to name the agents a template
    // installed, which is how the library opens them instead of installing the template twice.
    templateId?: string
    // Written by Rerun (one of its own templates): said under the workspace's brand once imported.
    rerunTexts?: boolean
}

// The mirror of createAgent for a captured folder: the engine unpacks the archive instead of
// scaffolding a new agent, and everything it needs to describe itself (soul, description) comes
// back from the tarball rather than from the caller.
export async function importAgent(params: ImportAgentParams) {
    const { archive, name, handle, workspaceId, spaceId, position, templateId, rerunTexts } = params
    await assertCanCreateIn(params.actor, workspaceId, spaceId)

    const enabled = await hasFreeAgentSlot(workspaceId)

    const conn = await getSpaceConnection(spaceId)
    const supabase = createServiceRoleClient()

    const imported = await importAgentArchive(conn, archive, handle, name, { rerunTexts })
    // The archive carries its own config, so unlike createAgent the flag has to be applied after
    // the unpack rather than passed into it.
    // The archive may carry the language and the time zone of the workspace it was captured in: this one's replace them.
    const [language, timezone] = await Promise.all([coworkerLanguageFor(supabase, workspaceId), workspaceTimezoneFor(supabase, workspaceId)])
    await enginePatchAgent(conn, imported.id, { ...(enabled ? {} : { enabled: false }), language, timezone })

    const cell = await landingCell(supabase, spaceId, position)
    const { data: agent, error } = await supabase
        .from('agents')
        .insert<Database['public']['Tables']['agents']['Insert']>({
            name,
            handle,
            description: imported.description || null,
            engine_agent_id: imported.id,
            workspace_id: workspaceId,
            space_id: spaceId,
            template_id: templateId ?? null,
            col: cell ? cell.col : UNPLACED_COL,
            row: cell ? cell.row : UNPLACED_COL,
            disabled_at: enabled ? null : new Date().toISOString(),
            disabled_reason: enabled ? null : PLAN_LIMIT_REASON,
        })
        .select()
        .single()

    if (error || !agent) {
        await engineDeleteAgent(conn, imported.id).catch(err => reportBestEffortFailure(err, 'engine agent not deleted'))
        throw new Error(`Failed to persist agent: ${error?.message ?? 'unknown error'}`)
    }

    // A captured folder can bring schedules with it, and an agent that arrives switched off must
    // not start firing them.
    if (!enabled) await pauseAgentSchedules(agent.id).catch(err => console.error('[activation] failed to pause the schedules of an imported agent', agent.id, err))

    await syncCoworkerBoxes(workspaceId)
    void emitCoworkerChange(agent.id, 'coworker.created', { how: templateId ? 'template' : 'imported', template_id: templateId ?? null, enabled })
    return { agent, imported }
}

type DuplicateAgentParams = {
    // Who creates it. Creating a coworker in a Box takes `manage` on that Box.
    actor: Actor
    agentRowId: string
    workspaceId: number
    spaceId: string
    // Grid anchor chosen by the user while placing the copy, same contract as createAgent.
    position?: GridPosition
}

export type DuplicatedAgent = {
    agent: Database['public']['Tables']['agents']['Row']
    schedules: string[]
    triggers: string[]
}

// An engine that predates the duplicate route answers 404 to a perfectly good request, and the
// only other 404 on that path is an agent the engine really does not have. The body tells them
// apart, so a box being behind never reads as "your agent is gone".
function isMissingDuplicateRoute(err: unknown): boolean {
    return err instanceof Error && /failed: 404/.test(err.message) && !err.message.includes('agent not found')
}

// The third way an agent comes into existence, after a scratch creation and an archive import.
// Unlike the import it never leaves the box: the engine copies the folder in place, so the copy
// keeps its keys, its connected services and the model it was pinned to. What this side owns is
// the same as everywhere else — a unique handle, a free cell, and the plan's active-agent cap.
export async function duplicateAgent(params: DuplicateAgentParams): Promise<DuplicatedAgent> {
    const { agentRowId, workspaceId, spaceId, position } = params

    const supabase = createServiceRoleClient()
    const { data: source } = await selectSingle(supabase, 'agents', ['name', 'space_id', 'engine_agent_id', 'description', 'template_id', 'workspace_id'] as const, { id: agentRowId })
    if (!source || source.workspace_id !== workspaceId || !source.engine_agent_id) throw new AppError(COWORKER_NOT_FOUND)
    // A copy carries its source's whole setup, keys and connected services included, so both Boxes
    // have to be managed: the source like a share link, the copy's like any creation.
    enforce(await readSpaceAccess(params.actor, source.space_id), 'manage', COWORKER_NOT_FOUND)
    await assertCanCreateIn(params.actor, workspaceId, spaceId)
    const enabled = await hasFreeAgentSlot(workspaceId)
    const name = duplicateAgentName(source.name)
    const handle = await deriveUniqueHandle(supabase, workspaceId, name)
    const conn = await getSpaceConnection(spaceId)

    let copy
    try {
        copy = await engineDuplicateAgent(conn, source.engine_agent_id, { name: handle, displayName: name })
    } catch (err) {
        throw isMissingDuplicateRoute(err) ? new AppError('engineTooOldToDuplicate') : err
    }

    // The copy carries the source's own `enabled`, so the flag is applied after the fact rather
    // than passed in, exactly as for an import.
    if (!enabled) await enginePatchAgent(conn, copy.id, { enabled: false })

    const cell = await landingCell(supabase, spaceId, position)
    const { data: agent, error } = await supabase
        .from('agents')
        .insert<Database['public']['Tables']['agents']['Insert']>({
            name,
            handle,
            description: copy.description || source.description || null,
            engine_agent_id: copy.id,
            workspace_id: workspaceId,
            space_id: spaceId,
            // Inherited on purpose: a copy of a template's agent is still that template's.
            template_id: source.template_id,
            col: cell ? cell.col : UNPLACED_COL,
            row: cell ? cell.row : UNPLACED_COL,
            disabled_at: enabled ? null : new Date().toISOString(),
            disabled_reason: enabled ? null : PLAN_LIMIT_REASON,
        })
        .select()
        .single()

    if (error || !agent) {
        await engineDeleteAgent(conn, copy.id).catch(err => reportBestEffortFailure(err, 'engine agent not deleted'))
        throw new Error(`Failed to persist agent: ${error?.message ?? 'unknown error'}`)
    }

    // A copy arrives with the source's schedules enabled. One that landed inactive must not spend
    // on them, same rule as an import.
    if (!enabled) await pauseAgentSchedules(agent.id).catch(err => console.error('[activation] failed to pause the schedules of a duplicated agent', agent.id, err))

    void emitCoworkerChange(agent.id, 'coworker.created', { how: 'duplicated', duplicated_from: agentRowId, enabled })
    return { agent, schedules: copy.schedules, triggers: copy.triggers }
}

// The engine half of disabling an agent, for a template subscription that has ended. Nothing is
// deleted: memories, files and skills have to survive, because re-subscribing must give the buyer
// their agent back rather than a fresh one. What stops it from acting and spending is its
// schedules, so those are paused.
//
// The DB flag (`agents.disabled_at`) is written separately and first, by the caller: it is what the
// chat and install gates read, so an engine that is asleep can never leave a revoked agent usable.
//
// Only the schedules that were running are recorded, so resuming restores exactly those and leaves
// whatever the user had switched off themselves switched off.
// Added to what an earlier pass already recorded: a retry, or a second deactivation before the
// agent came back, finds those schedules off and must not forget them.
export async function pauseAgentSchedules(id: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['engine_agent_id', 'workspace_id', 'disabled_schedule_slugs'] as const, { id })
    if (!agent?.engine_agent_id) return

    const conn = await getWorkspaceConnection(agent.workspace_id)
    const schedules = await listSchedules(conn, agent.engine_agent_id)
    const paused = new Set(agent.disabled_schedule_slugs)

    for (const schedule of schedules.filter(s => s.enabled)) {
        await updateSchedule(conn, agent.engine_agent_id, schedule.slug, { enabled: false })
        paused.add(schedule.slug)
    }

    await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ disabled_schedule_slugs: [...paused] }).eq('id', id)
}

export async function resumeAgentSchedules(id: string): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['engine_agent_id', 'workspace_id', 'disabled_schedule_slugs'] as const, { id })
    if (!agent?.engine_agent_id || agent.disabled_schedule_slugs.length === 0) return

    const conn = await getWorkspaceConnection(agent.workspace_id)
    for (const slug of agent.disabled_schedule_slugs) {
        await updateSchedule(conn, agent.engine_agent_id, slug, { enabled: true })
    }

    await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ disabled_schedule_slugs: [] }).eq('id', id)
}

// The handle follows the name, so what other coworkers write after @ always matches what the user
// sees. The engine rewrites every `@oldHandle` written into the other agents' souls, skills,
// schedules and memories in the same PATCH, which is what keeps their calls resolving. The engine
// is written first: it is the side that can be unreachable, and a handle moved in Supabase alone
// would be offered in the UI while call_agent still only answers to the old one.
export async function renameAgent(id: string, newName: string) {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['workspace_id', 'kind', 'engine_agent_id', 'handle'] as const, { id })
    if (!agent || !agentKindPolicy(agent.kind).soulEditable) throw new AppError(COWORKER_NOT_FOUND)

    const handle = await deriveUniqueHandle(supabase, agent.workspace_id, newName, id)
    if (agent.engine_agent_id) {
        const conn = await getWorkspaceConnection(agent.workspace_id)
        await enginePatchAgent(conn, agent.engine_agent_id, { name: handle, displayName: newName })
    }

    const { error } = await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ name: newName, handle }).eq('id', id)
    if (error) throw new Error(`Failed to rename agent: ${error.message}`)
    void emitCoworkerChange(id, 'coworker.updated', { fields: handle !== agent.handle ? ['name', 'handle'] : ['name'], handle })
    await followCoworkerInSlack(supabase, id, { profile: true }).catch(err => console.warn('[apps:slack] the Slack app keeps the old name for now', err instanceof Error ? err.message : err))

    return { name: newName, handle, handleChanged: handle !== agent.handle }
}

async function writeAgentLook(id: string, look: CoworkerLook | null) {
    const supabase = createServiceRoleClient()
    const { error } = await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ look }).eq('id', id)
    if (error) throw new Error(`Failed to set the look of agent: ${error.message}`)
    return supabase
}

function withoutPicture(look: CoworkerLook): CoworkerLook {
    const buddy = { ...look }
    delete buddy.image
    delete buddy.upload
    return buddy
}

// Null gives the buddy back the look hashed from its id. The picture it wears in a white label
// workspace is the hub's to set (setAgentPicture): a look sent from anywhere else keeps it.
export async function setAgentLook(id: string, look: CoworkerLook | null) {
    const worn = await readAgentLook(id)
    const picture = { ...(worn?.image && { image: worn.image }), ...(worn?.upload && { upload: worn.upload }) }
    const next = Object.keys(picture).length > 0 ? { ...withoutPicture(look ?? hashedBuddyLook(id)), ...picture } : look && withoutPicture(look)
    const supabase = await writeAgentLook(id, next)
    await followCoworkerInSlack(supabase, id, { look: true }).catch(err => console.warn('[apps:slack] the Slack icon keeps the old look for now', err instanceof Error ? err.message : err))
}

// What a coworker of a white label workspace wears: `image` null shows its initials. An `upload` sent
// replaces the one kept for it; left out, the kept one stays.
export async function setAgentPicture(id: string, { image, upload }: { image: CoworkerImageRef | null; upload?: CoworkerImageRef }) {
    const worn = (await readAgentLook(id)) ?? hashedBuddyLook(id)
    const kept = upload ?? worn.upload
    await writeAgentLook(id, { ...withoutPicture(worn), ...(image && { image }), ...(kept && { upload: kept }) })
}

export async function readAgentLook(id: string): Promise<CoworkerLook | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'agents', ['look'] as const, { id })
    return parseCoworkerLook(data?.look)
}

// A handle that no longer follows the name, set on purpose. The engine rewrites the `@oldHandle`
// references the same way it does for a rename.
export async function changeAgentHandle(id: string, requestedHandle: string) {
    const supabase = createServiceRoleClient()
    const { data: agent } = await selectSingle(supabase, 'agents', ['workspace_id', 'kind', 'engine_agent_id', 'name', 'handle'] as const, { id })
    if (!agent || !agentKindPolicy(agent.kind).soulEditable) throw new AppError(COWORKER_NOT_FOUND)

    const handle = sanitizeIdentifier(requestedHandle).replace(/^_+|_+$/g, '')
    if (!handle) throw new AppError('handleUnusable', { handle: requestedHandle })

    if (handle !== agent.handle) {
        const { data: siblings } = await selectMany(supabase, 'agents', ['id', 'handle'] as const, { workspace_id: agent.workspace_id })
        if (handle === FOREMAN_AGENT_ID || (siblings ?? []).some(sibling => sibling.id !== id && sibling.handle === handle)) {
            throw new AppError('handleTaken', { handle })
        }
    }

    if (agent.engine_agent_id) {
        const conn = await getWorkspaceConnection(agent.workspace_id)
        await enginePatchAgent(conn, agent.engine_agent_id, { name: handle })
    }

    const { error } = await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ handle }).eq('id', id)
    if (error) throw new Error(`Failed to change the handle: ${error.message}`)
    void emitCoworkerChange(id, 'coworker.updated', { fields: ['handle'], handle })

    return { name: agent.name, handle }
}

export async function deleteAgent(id: string) {
    const supabase = createServiceRoleClient()

    const { data: agent } = await selectSingle(supabase, 'agents', ['engine_agent_id', 'workspace_id', 'kind', 'name'] as const, { id })

    if (!agent || !agentKindPolicy(agent.kind).deletable) {
        throw new AppError(COWORKER_NOT_FOUND)
    }

    await removeCoworkerSlackApps(supabase, agent.workspace_id, id).catch(err => console.warn('[apps:slack] could not take the coworker out of Slack', err))

    if (agent.engine_agent_id) {
        const conn = await getWorkspaceConnection(agent.workspace_id)
        await engineDeleteAgent(conn, agent.engine_agent_id).catch(err => reportBestEffortFailure(err, 'engine agent not deleted'))
    }

    await supabase.from('agents').delete().eq('id', id)
    void emitCoworkerDeleted(agent.workspace_id, { id, name: agent.name })

    return { success: true }
}
