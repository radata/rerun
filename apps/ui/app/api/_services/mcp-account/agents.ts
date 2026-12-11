import { agentKindPolicy, COWORKER_PALETTE, COWORKER_STICKER_MAX_CHARS, COWORKER_STICKER_SIZE, coworkerLookSchema, FOREMAN_AGENT_ID, FOREMAN_DISPLAY_NAME, isRecord, isSetupAnswered, type CoworkerImageRef, type CoworkerLook } from '@rerun/contracts'
import { z } from 'zod'

import { activateAgent, deactivateAgent } from '@/app/api/_services/agent-activation.service'
import { isServedInWorkspace } from '@/app/api/_services/service-editions.service'
import { assertAgentInWorkspace, keepVisible, manageableSpaceIds, visibleAgentIds, visibleSpaceIds, type Actor } from '@/app/api/_auth/access'
import type { Database } from '@/app/api/database.types'
import { followCoworkerInSlack } from '@/lib/apps/slack/profile'
import { AppError } from '@/lib/i18n/action-error'
import { getAgent as engineGetAgent, listSchedules as engineListSchedules, listSkills as engineListSkills, listTriggers as engineListTriggers, patchAgent as enginePatchAgent } from '@/lib/engine/client'
import type { EngineAgentConfigPatch, EngineAgentDetail, EngineAgentSetup } from '@/lib/engine/types'
import { asStringList, mcpArg, parseArgs, requireConfirmation } from '@/lib/mcp/args'
import { readEffort } from '@/lib/mcp/model-pin'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectMany, selectMaybeSingle } from '@/supabase/supabase-helpers'

import { changeAgentHandle, createAgent, deleteAgent, moveAgentToBox, readAgentLook, renameAgent, setAgentLook, setAgentPicture } from '../agent.service'
import { libraryImageOf } from '../coworker-picture.service'
import { installServiceSlugs } from '../agent-setup.service'
import { resolveAgentTarget } from '../chat.service'
import { listInstalledServices } from '../services.service'
import { readTeamStatus } from '../team-status.service'
import { workspaceHasChiefOfStaff } from '@/lib/foreman/availability.server'
import { agentIdArgs, connectorView, listWorkspaceAgents, type AccountToolHandler } from './context'
import { checkedModelPin, coworkerBackupsView, coworkerEffortTarget, namesModelPin, newAgentEffort, newAgentModelPin, projectRunsOn, readConfigPatch, readCoworkerBackups } from './model-pin'

// Only the Boxes the caller manages are candidates: a coworker is created where it can be set up.
async function resolveSpaceId(actor: Actor, requested?: string): Promise<string> {
    const supabase = createServiceRoleClient()
    const [{ data: all }, manageable] = await Promise.all([selectMany(supabase, 'spaces', ['id', 'name'] as const, { workspace_id: actor.workspaceId }), manageableSpaceIds(actor)])
    const spaces = keepVisible(all ?? [], manageable, space => space.id)

    if (spaces.length === 0) throw new Error(all?.length ? 'You manage no Box in this workspace. Create one first, or ask an admin to make you a manager of one.' : 'This account has no Box yet — create one in the Rerun app first.')
    if (requested) {
        if (!spaces.some(space => space.id === requested)) throw new Error('Box not found')
        return requested
    }
    if (spaces.length > 1) throw new Error(`This account has several Boxes, pass spaceId: ${spaces.map(space => `${space.id} (${space.name ?? 'unnamed'})`).join(', ')}`)

    return spaces[0].id
}

// installServiceSlugs silently skips a slug the catalog doesn't know, which would otherwise
// read as "connector installed" to the caller. Fail on it instead, before touching the agent.
async function assertCatalogService(slug: string, workspaceId: number): Promise<void> {
    const supabase = createServiceRoleClient()
    const { data } = await selectMaybeSingle(supabase, 'services', ['enabled'] as const, { slug })
    if (!data?.enabled || !(await isServedInWorkspace(slug, workspaceId))) throw new Error(`Unknown app "${slug}". Use search_connectors to find the right slug.`)
}

// The guided-setup answer, written exactly the way the app writes it (lib/templates/capture.ts and
// the agent panel): the answer is stamped complete on the spot, because the caller is the author
// and the author never installs their own agent — only the copy an import creates starts pending.
function readSetup(raw: unknown): { setup: Partial<EngineAgentSetup>; install: string } | undefined {
    if (raw === undefined) return undefined
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('setup must be an object, e.g. {"required": true, "prompt": "..."}.')

    const { required, prompt } = raw as { required?: unknown; prompt?: unknown }
    if (typeof required !== 'boolean') throw new Error('setup.required must be true or false. It is the answer to "does this coworker need to be configured after install?".')

    const text = typeof prompt === 'string' ? prompt.trim() : ''
    if (!isSetupAnswered({ required, prompt: text })) throw new Error('setup.required is true, so setup.prompt must carry the install instructions the coworker runs on its new owner account.')

    return { setup: { required, completedAt: new Date().toISOString() }, install: required ? text : '' }
}

function readSoul(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    if (!value.trim()) throw new Error('soul cannot be empty. Pass the full new system prompt, or leave soul out to keep the current one.')
    return value
}

// list_agents shows a picture without its base64: sent back as it is, it keeps the one worn.
const namesPictureOnly = (sticker: unknown) => isRecord(sticker) && sticker.kind === 'image' && !('src' in sticker)

// A look whose `sticker` is left out keeps the sticker the coworker wears; `null` takes it off.
function readLook(value: unknown): { look: CoworkerLook | null; keepsSticker: boolean } {
    const keepsSticker = isRecord(value) && (!('sticker' in value) || namesPictureOnly(value.sticker))
    const sent = isRecord(value) && 'sticker' in value && (value.sticker === null || keepsSticker) ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sticker')) : value
    const parsed = coworkerLookSchema.nullable().safeParse(sent)
    if (!parsed.success) throw new Error(`look must be null or { eyes, mouth, color, material?, sticker? } with eyes one of ${coworkerLookSchema.shape.eyes.options.join(', ')}; mouth one of ${coworkerLookSchema.shape.mouth.options.join(', ')}; color a #rrggbb hex such as ${COWORKER_PALETTE.join(', ')}; material one of ${coworkerLookSchema.shape.material.unwrap().options.join(', ')}; sticker left out to keep the one it wears, null to take it off, or { kind: 'icon', icon } with an icon name, { kind: 'emoji', emoji } with a single emoji, or { kind: 'image', src: 'data:image/png;base64,…' } of ${COWORKER_STICKER_SIZE}×${COWORKER_STICKER_SIZE} pixels, ${COWORKER_STICKER_MAX_CHARS} characters at most.`)
    return { look: parsed.data, keepsSticker }
}

// `imageId` of update_agent: an image of the library, or null for its initials, checked before any change.
async function readPicture(agentId: string, imageId: unknown, actor: Actor): Promise<{ agentRowId: string; image: CoworkerImageRef | null }> {
    if (imageId !== null && typeof imageId !== 'string') throw new Error('imageId must be the id of an image of the organization library, or null for its initials.')
    const agent = await assertAgentInWorkspace(agentId, 'manage', actor)
    if (agentKindPolicy(agent.kind).look !== 'buddy') throw new AppError('coworkerImagesWhiteLabelOnly')
    return { agentRowId: agent.id, image: imageId === null ? null : await libraryImageOf(agent.workspace_id, imageId) }
}

async function withWornSticker(agentId: string, { look, keepsSticker }: { look: CoworkerLook | null; keepsSticker: boolean }): Promise<CoworkerLook | null> {
    if (!look || !keepsSticker) return look
    const worn = (await readAgentLook(agentId))?.sticker
    return worn ? { ...look, sticker: worn } : look
}

const listAgentsArgs = z.object({ spaceId: mcpArg.string() })
const teamStatusArgs = z.object({ spaceId: mcpArg.string(), agentId: mcpArg.string() })

const createAgentArgs = z.object({
    name: mcpArg.required('name'),
    spaceId: mcpArg.string(),
    connectors: mcpArg.read(v => asStringList(v) ?? []),
    description: mcpArg.string(),
    soul: mcpArg.string(),
    setup: mcpArg.read(readSetup),
    imageId: mcpArg.string(),
})

const updateAgentArgs = z.object({
    agentId: mcpArg.required('agentId'),
    active: mcpArg.boolean(),
    soul: mcpArg.read(readSoul),
    setup: mcpArg.read(readSetup),
    description: mcpArg.string(),
    name: mcpArg.string(),
    handle: mcpArg.string(),
    spaceId: mcpArg.string(),
})

export const agentTools: Record<string, AccountToolHandler> = {
    list_agents: async ({ actor, workspaceId, args }) => {
        const { spaceId } = parseArgs(listAgentsArgs, args)
        const [agents, visible, chiefOfStaffHere] = await Promise.all([listWorkspaceAgents(workspaceId, spaceId), visibleSpaceIds(actor), workspaceHasChiefOfStaff(workspaceId)])
        // Listed apart: it belongs to no Box, and its conversations are each member's own.
        const chiefOfStaff = actor.kind === 'user' && chiefOfStaffHere ? { chiefOfStaff: { agentId: FOREMAN_AGENT_ID, name: FOREMAN_DISPLAY_NAME, note: `Talk to it with send_message and agentId "${FOREMAN_AGENT_ID}": the conversation is yours alone.` } } : {}
        return { agents: keepVisible(agents, visible, agent => agent.space_id), ...chiefOfStaff }
    },

    get_team_status: async ({ actor, workspaceId, args }) => {
        const { spaceId, agentId } = parseArgs(teamStatusArgs, args)
        const [status, visible] = await Promise.all([readTeamStatus(workspaceId, { spaceId, agentId }), visibleAgentIds(actor)])
        return { ...status, agents: keepVisible(status.agents, visible, agent => agent.id) }
    },

    get_agent: async ({ actor, args, listConnections }) => {
        const { agentId } = parseArgs(agentIdArgs, args)
        const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'use', actor)
        // A part that cannot be read still answers empty, so one failing route does not hide the
        // rest of the agent, but it is named in `unavailable`: an empty list has to mean empty.
        const unavailable: string[] = []
        const unreadable = (part: string) => () => {
            unavailable.push(part)
            return []
        }
        const [detail, aiConnections, skills, schedules, triggers, connectors] = await Promise.all([
            engineGetAgent(conn, engineAgentId),
            listConnections(conn).catch(() => {
                unavailable.push('runsOn', 'backups')
                return null
            }),
            engineListSkills(conn, engineAgentId).catch(unreadable('skills')),
            engineListSchedules(conn, engineAgentId).catch(unreadable('schedules')),
            engineListTriggers(conn, engineAgentId).catch(unreadable('triggers')),
            listInstalledServices(agentId, actor)
                .then(result => result.services)
                .catch(unreadable('connectors')),
        ])

        return {
            id: agentId,
            handle: detail.config.name,
            name: detail.config.displayName ?? detail.config.name,
            description: detail.config.description,
            soul: detail.soul,
            // The pair the box would actually run, not the pin: an agent that picked nothing
            // still has a provider and a model, they just come from the Box default.
            provider: detail.resolvedProvider ?? detail.config.provider,
            model: detail.resolvedModel ?? detail.config.model,
            runsOn: projectRunsOn(detail, aiConnections?.connections ?? []),
            ...(aiConnections ? { backups: coworkerBackupsView(detail, aiConnections) } : {}),
            verbosity: detail.config.verbosity,
            tools: detail.config.tools,
            selfImprovement: detail.config.selfImprovement,
            // `required: null` is an unanswered agent, which is what a template submission
            // blocks on, and is not the same statement as "this one needs nothing".
            setup: { required: detail.config.setup.required, completedAt: detail.config.setup.completedAt, prompt: detail.install },
            mcpServers: detail.config.mcpServers.map(server => ({ name: server.name, transport: server.transport, url: server.url })),
            skills: skills.map(skill => ({ slug: skill.slug, name: skill.name, description: skill.description })),
            schedules: schedules.map(schedule => ({ slug: schedule.slug, name: schedule.name, cron: schedule.cron, runAt: schedule.runAt, enabled: schedule.enabled })),
            // No URL here: it carries the trigger's secret, and this is the wide read. Use
            // list_triggers to get it deliberately.
            triggers: triggers.map(trigger => ({ slug: trigger.slug, name: trigger.name, methods: trigger.methods, enabled: trigger.enabled, lastFiredAt: trigger.lastFiredAt })),
            connectors: connectors.map(connectorView),
            ...(unavailable.length > 0 ? { unavailable } : {}),
        }
    },

    create_agent: async ({ actor, workspaceId, args, listConnections }) => {
        const { name, spaceId: requestedSpaceId, connectors: slugs, description, soul, setup, imageId } = parseArgs(createAgentArgs, args)
        const spaceId = await resolveSpaceId(actor, requestedSpaceId)
        await Promise.all(slugs.map(slug => assertCatalogService(slug, workspaceId)))

        const named = await newAgentModelPin(workspaceId, args, listConnections)
        const effort = newAgentEffort(args, named)
        const image = imageId ? await libraryImageOf(workspaceId, imageId) : null
        const agent = await createAgent({
            name,
            description,
            soulMd: soul,
            installMd: setup?.install,
            workspaceId,
            spaceId,
            actor,
            config: { ...readConfigPatch(args, named?.pin), ...(effort !== undefined ? { effort } : {}), ...(setup ? { setup: setup.setup } : {}) },
        })

        if (image) await setAgentPicture(agent.id, { image })
        if (slugs.length > 0) await installServiceSlugs(agent.id, slugs, actor)

        // The registry is the only honest answer: the checklist installServiceSlugs
        // returns holds the needs_config bucket alone, and would quietly drop a connector
        // that installed fine but still waits on a sign-in.
        const connectors = slugs.length > 0 ? (await listInstalledServices(agent.id, actor)).services : []

        return {
            agentId: agent.id,
            name: agent.name,
            handle: agent.handle,
            spaceId,
            // The plan caps active agents, so a creation can legitimately succeed and hand back
            // something that will not run until a slot frees up. Saying so is the only way the
            // caller can tell that apart from a working agent.
            active: !agent.disabled_at,
            ...(agent.disabled_at ? { inactiveReason: 'No free coworker slot on the current plan. Start Pro for unlimited coworkers, or delete a coworker to activate it.' } : {}),
            connectors: connectors.map(connectorView),
        }
    },

    update_agent: async ({ actor, args, listConnections }) => {
        const { agentId, active, soul, setup, description, name: newName, handle: newHandle, spaceId: requestedSpaceId } = parseArgs(updateAgentArgs, args)
        // Read by presence: a look sent as null takes the coworker's look off.
        const look = 'look' in args ? readLook(args.look) : undefined
        if (active !== undefined) await assertAgentInWorkspace(agentId, 'manage', actor)
        const picture = 'imageId' in args ? await readPicture(agentId, args.imageId, actor) : undefined
        // Switched on first: the target below refuses a coworker that is off. Switched off last,
        // so the other changes still reach its engine.
        if (active === true) await activateAgent(agentId)
        if (active !== undefined && !Object.keys(args).some(key => key !== 'agentId' && key !== 'active')) {
            if (active === false) await deactivateAgent(agentId)
            return { agentId, updated: ['active'], active }
        }
        const { conn, engineAgentId } = await resolveAgentTarget(agentId, 'manage', actor)

        // Checked before the rename and the move below: a refused pin or look must leave nothing done.
        const namesEffort = args.effort !== undefined
        const current = namesModelPin(args) || namesEffort ? await engineGetAgent(conn, engineAgentId) : null
        const checked = await checkedModelPin(conn, engineAgentId, args, listConnections, current)
        const effort = current ? readEffort(args, checked?.pin, coworkerEffortTarget(checked?.pin, current), current.config.model ? current.config.effort : null) : undefined
        const backups = await readCoworkerBackups(conn, args, listConnections)
        const patch: EngineAgentConfigPatch & { soul?: string; install?: string } = readConfigPatch(args, checked?.pin)
        if (effort !== undefined) patch.effort = effort
        if (backups !== undefined) patch.backups = backups
        if (description !== undefined) patch.description = description
        if (soul !== undefined) patch.soul = soul
        if (setup) {
            patch.setup = setup.setup
            patch.install = setup.install
        }

        const renamed = newName ? await renameAgent(agentId, newName) : null
        const rehandled = newHandle ? await changeAgentHandle(agentId, newHandle) : null
        if (look !== undefined) await setAgentLook(agentId, await withWornSticker(agentId, look))
        if (picture !== undefined) await setAgentPicture(picture.agentRowId, { image: picture.image })

        // Resolved only when asked for: resolveSpaceId falls back to the single Box of an
        // account that has one, so calling it blind would move the agent on every update.
        const moved = requestedSpaceId ? await moveAgentToBox(agentId, await resolveSpaceId(actor, requestedSpaceId), actor) : null
        if (moved && !moved.ok) throw new Error(moved.error)

        let patched: EngineAgentDetail | null = null
        if (Object.keys(patch).length > 0) {
            patched = await enginePatchAgent(conn, engineAgentId, patch)
            if (description !== undefined) {
                const supabase = createServiceRoleClient()
                await supabase.from('agents').update<Database['public']['Tables']['agents']['Update']>({ description }).eq('id', agentId)
                await followCoworkerInSlack(supabase, agentId, { profile: true }).catch(err => console.warn('[apps:slack] the Slack app keeps the old description for now', err instanceof Error ? err.message : err))
            }
        }

        if (active === false) await deactivateAgent(agentId)

        const identity = rehandled ?? renamed
        const handleMoved = Boolean(rehandled) || Boolean(renamed?.handleChanged)
        const identityUpdated = [...(renamed ? ['name'] : []), ...(handleMoved ? ['handle'] : [])]
        return {
            agentId,
            updated: [...identityUpdated, ...Object.keys(patch), ...(moved ? ['spaceId'] : []), ...(look !== undefined ? ['look'] : []), ...(active !== undefined ? ['active'] : [])],
            ...(active !== undefined ? { active } : {}),
            ...(moved?.ok ? { spaceId: requestedSpaceId, position: moved.position } : {}),
            ...(identity ? { name: identity.name, handle: identity.handle } : {}),
            ...(patched && current ? { runsOn: projectRunsOn(patched, checked?.connections ?? (await listConnections(conn)).connections) } : {}),
            ...(patched && backups !== undefined ? { backups: coworkerBackupsView(patched, await listConnections(conn)) } : {}),
        }
    },

    delete_agent: async ({ actor, args }) => {
        const { agentId } = parseArgs(agentIdArgs, args)
        requireConfirmation(args, 'the coworker, its skills, its scheduled tasks, its memory and its files')
        // Not resolveAgentTarget: it goes through the engine, and a coworker whose engine side is
        // broken must still be deletable.
        await assertAgentInWorkspace(agentId, 'manage', actor)
        await deleteAgent(agentId)
        return { agentId, deleted: true }
    },
}
