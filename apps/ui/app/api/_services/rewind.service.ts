import 'server-only'

import { randomBytes } from 'node:crypto'

import { actorFromContext, visibleAgentIds } from '@/app/api/_auth/access'
import type { WorkspaceContext } from '@/app/api/_auth/ownership'
import type { Database } from '@/app/api/database.types'
import { findWorkspaceEngine } from '@/app/api/_services/workspace-engine.service'
import { workspaceAppUrl, workspaceBrand } from '@/lib/brand/workspace'
import { EngineRequestError, readEngineRewind } from '@/lib/engine/client'
import { buildRewindYear, rewindWindow } from '@/lib/rewind/build'
import { rewindYearOpen } from '@/lib/rewind/period'
import { loadServiceCatalog } from '@/lib/templates/catalog'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectAll, selectMaybeSingle } from '@/supabase/supabase-helpers'
import { rewindYearSchema, validTimeZone, type EngineRewind, type RewindView, type RewindYear } from '@rerun/contracts'

type WorkspaceUpdate = Database['public']['Tables']['workspaces']['Update']

const REWIND_AGENT_COLUMNS = ['id', 'name', 'kind', 'engine_agent_id', 'look'] as const
const REWIND_WORKSPACE_COLUMNS = ['id', 'name', 'created_at', 'timezone'] as const
// A year adds up a lot of rows on the machine and moves little within an hour: one read serves
// every member and every opening for a while.
const ENGINE_REWIND_TTL_MS = 30 * 60_000
// A machine that did not answer is asked again a little later, not on every opening of the app.
const ENGINE_REWIND_FAILED_TTL_MS = 5 * 60_000
const ENGINE_REWIND_KEPT_MAX = 500
const SLUG_BYTES = 9

type RewindWorkspaceRow = { id: number; name: string | null; created_at: string; timezone: string | null }

const engineYears = new Map<string, { until: number; rewind: Promise<EngineRewind | null> }>()

async function readEngineYear(workspaceId: number, year: number, timezone: string): Promise<{ rewind: EngineRewind | null; failed: boolean }> {
    const engine = await findWorkspaceEngine(workspaceId)
    if (!engine) return { rewind: null, failed: false }
    try {
        return { rewind: await readEngineRewind(engine.conn, rewindWindow(year, timezone)), failed: false }
    } catch (err) {
        if (err instanceof EngineRequestError && err.status === 404) return { rewind: null, failed: false }
        console.error('[rewind] the machine did not give its year', err)
        return { rewind: null, failed: true }
    }
}

// The engine's year, or null when it has no machine, runs an engine from before the Rewind, or did not
// answer. Every member and every opening share one read while it is kept.
function engineYear(workspaceId: number, year: number, timezone: string): Promise<EngineRewind | null> {
    const key = `${workspaceId}:${year}:${timezone}`
    const kept = engineYears.get(key)
    if (kept && Date.now() < kept.until) return kept.rewind
    engineYears.delete(key)
    if (engineYears.size >= ENGINE_REWIND_KEPT_MAX) engineYears.delete(engineYears.keys().next().value!)

    const entry = { until: Number.POSITIVE_INFINITY, rewind: Promise.resolve<EngineRewind | null>(null) }
    entry.rewind = readEngineYear(workspaceId, year, timezone).then(
        ({ rewind, failed }) => {
            entry.until = Date.now() + (failed ? ENGINE_REWIND_FAILED_TTL_MS : ENGINE_REWIND_TTL_MS)
            return rewind
        },
        err => {
            engineYears.delete(key)
            throw err
        },
    )
    engineYears.set(key, entry)
    return entry.rewind
}

// The Rewind of a workspace today: null outside its weeks, without a machine, or below the runs a
// story needs. `reachable` says which coworkers' memory may show.
async function rewindOf(workspace: RewindWorkspaceRow, reachable: (agentId: string) => boolean): Promise<RewindYear | null> {
    const year = rewindYearOpen()
    if (year === null) return null
    const timezone = validTimeZone(workspace.timezone) ?? 'UTC'
    const engine = await engineYear(workspace.id, year, timezone)
    if (!engine) return null

    const supabase = createServiceRoleClient()
    const [{ data: agents }, catalog] = await Promise.all([
        selectAll(supabase, 'agents', REWIND_AGENT_COLUMNS, { workspace_id: workspace.id }),
        loadServiceCatalog(supabase, engine.apps.map(app => app.slug)),
    ])
    return buildRewindYear({
        year,
        engine,
        workspace: { name: workspace.name ?? '', createdAt: workspace.created_at, timezone },
        agents: (agents ?? []).map(agent => ({ id: agent.id, name: agent.name, kind: agent.kind, engineAgentId: agent.engine_agent_id, look: agent.look })),
        services: [...catalog.values()],
        reachable,
    })
}

async function readWorkspaceRewind(ctx: WorkspaceContext): Promise<RewindYear | null> {
    const visible = await visibleAgentIds(actorFromContext(ctx))
    return rewindOf(ctx.workspace, agentId => visible === 'all' || visible.has(agentId))
}

// What anyone may see of a Rewind: numbers and the names of coworkers and apps. The memory and the
// title of the longest run are the workspace's own words, and may name one of its clients.
export function publicRewind(year: RewindYear): RewindYear {
    return { ...year, memory: null, longestRun: { ...year.longestRun, title: '' } }
}

// The public Rewind of a workspace, as the downloadable card draws it.
export async function readPublicRewind(workspaceId: number): Promise<RewindYear | null> {
    const { data: workspace } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', REWIND_WORKSPACE_COLUMNS, { id: workspaceId })
    if (!workspace) return null
    const year = await rewindOf(workspace, () => false)
    return year && publicRewind(year)
}

export type SharedRewind = { workspaceId: number; year: RewindYear }

// A shared Rewind by the slug of its public page, as it was frozen when it was shared.
export async function readSharedRewind(slug: string): Promise<SharedRewind | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['id', 'rewind_share'] as const, { rewind_share_slug: slug })
    const year = rewindYearSchema.safeParse(data?.rewind_share)
    return data && year.success ? { workspaceId: data.id, year: publicRewind(year.data) } : null
}

const shareUrl = async (workspaceId: number, slug: string) => `${await workspaceAppUrl(workspaceId)}/rewind/${slug}`

async function readRewindShareUrl(workspaceId: number): Promise<string | null> {
    const { data } = await selectMaybeSingle(createServiceRoleClient(), 'workspaces', ['rewind_share_slug'] as const, { id: workspaceId })
    return data?.rewind_share_slug ? shareUrl(workspaceId, data.rewind_share_slug) : null
}

// Everything the story needs where it plays: the year, its public page once shared, and the brand it
// is told in.
export async function readRewindView(ctx: WorkspaceContext): Promise<RewindView> {
    const year = rewindYearOpen() === null ? null : await readWorkspaceRewind(ctx)
    const [url, brand] = await Promise.all([year ? readRewindShareUrl(ctx.workspace.id) : null, workspaceBrand(ctx.workspace.id)])
    return {
        year,
        shareUrl: url,
        // A white label workspace has no Chief of Staff, so no picture of it: the field stays for the builds
        // of the app that read it.
        brand: { organizationId: brand.organizationId, name: brand.name, iconUrl: brand.iconUrl, color: brand.color, chiefOfStaffImageUrl: null },
    }
}

export class RewindUnavailableError extends Error {
    constructor() {
        super('the workspace has no Rewind to share')
        this.name = 'RewindUnavailableError'
    }
}

// Makes the Rewind public, or refreshes what its page shows: the year is frozen as it is now, and the
// page keeps its address.
export async function shareWorkspaceRewind(ctx: WorkspaceContext): Promise<string> {
    const year = await rewindOf(ctx.workspace, () => false)
    if (!year) throw new RewindUnavailableError()
    const supabase = createServiceRoleClient()
    const { data } = await selectMaybeSingle(supabase, 'workspaces', ['rewind_share_slug'] as const, { id: ctx.workspace.id })
    const slug = data?.rewind_share_slug ?? randomBytes(SLUG_BYTES).toString('base64url')
    const { error } = await supabase
        .from('workspaces')
        .update<WorkspaceUpdate>({ rewind_share: publicRewind(year), rewind_share_slug: slug })
        .eq('id', ctx.workspace.id)
    if (error) throw new Error(`the Rewind could not be shared: ${error.message}`)
    return shareUrl(ctx.workspace.id, slug)
}

// Takes the public page down: its address answers not found from now on.
export async function unshareWorkspaceRewind(ctx: WorkspaceContext): Promise<void> {
    const { error } = await createServiceRoleClient()
        .from('workspaces')
        .update<WorkspaceUpdate>({ rewind_share: null, rewind_share_slug: null })
        .eq('id', ctx.workspace.id)
    if (error) throw new Error(`the Rewind could not be taken down: ${error.message}`)
}
