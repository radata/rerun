import { workspaceActor, type Actor, agentRowIdOf } from '@/app/api/_auth/access'
import { auditByOf } from '@/app/api/_services/audit.service'
import { getServiceDetails, installService, listInstalledServices, searchServices, uninstallService } from '@/app/api/_services/services.service'
import { brandStrings } from '@/lib/brand/text'
import { workspaceBrand } from '@/lib/brand/workspace'
import { searchDocs } from '@/lib/foreman/search-docs'
import { asCsvList, asStringOrEmpty, requireString } from '@/lib/mcp/args'
import { isPublishedAccess } from '@/lib/published/access'
import { isDataGrantLevel } from '@/lib/published/data-grants'
import type { PageTableRequest } from '@/lib/published/page-tables'
import { showPublished } from '@/lib/services/publish'
import { listPublished, publishWithThumbnail, unpublishFile } from '@/lib/services/publish-thumbnail'
import { triggerWebhookUrl } from '@/lib/triggers/webhook'
import { assertToolAllowed } from '@/lib/workspace/features.server'

// The hub tools a coworker's engine calls, dispatched for app/api/hub/route.ts.

function pageTableRequests(v: unknown): PageTableRequest[] | undefined {
    if (!Array.isArray(v)) return undefined
    return v.flatMap(entry => {
        if (!entry || typeof entry !== 'object') return []
        const { name, database, access } = entry as Record<string, unknown>
        if (typeof name !== 'string' || !name.trim() || !isDataGrantLevel(access)) return []
        return [{ name: name.trim(), database: database === 'own' ? 'own' : 'shared', access }]
    })
}

function asStringRecord(v: unknown): Record<string, string> {
    if (!v || typeof v !== 'object') return {}
    const out: Record<string, string> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (typeof val === 'string') out[k] = val
    return out
}

// The caller is the engine, authenticated by its Box key, so there is no browser session to
// resolve a workspace from: the route hands over the one it authenticated. Without it every
// registry read below fails authorization and the agent is told its live connectors are absent.
// `actor` is the workspace for a coworker of the box, and the member a foreman's turn speaks for.
export async function dispatchHubTool(agentId: string, name: string, args: Record<string, unknown>, workspaceId: number, actor: Actor = workspaceActor(workspaceId)): Promise<unknown> {
    await assertToolAllowed(actor, name, args)
    switch (name) {
        case 'service_search': {
            const [{ results }, brand] = await Promise.all([searchServices(agentId, asStringOrEmpty(args.query), asStringOrEmpty(args.category), actor), workspaceBrand(workspaceId)])
            return { results: brandStrings(results, brand) }
        }
        case 'service_details':
            return brandStrings(await getServiceDetails(agentId, requireString(args.slug, 'slug'), actor), await workspaceBrand(workspaceId))
        case 'service_install':
            return installService(agentId, requireString(args.slug, 'slug'), asStringRecord(args.values), asStringOrEmpty(args.authMethodId), actor)
        case 'service_list_installed':
            return listInstalledServices(agentId, actor)
        case 'service_uninstall': {
            const slug = requireString(args.slug, 'slug')
            await uninstallService(agentId, slug, actor)
            return { status: 'uninstalled', slug }
        }
        // A published file belongs to a row: the Chief of Staff's, which the engine calls by its name.
        case 'publish_file':
            return publishWithThumbnail(await agentRowIdOf(agentId, workspaceId), requireString(args.path, 'path'), asStringOrEmpty(args.slug), {
                access: isPublishedAccess(args.access) ? args.access : undefined,
                invite: asCsvList(args.invite),
                password: asStringOrEmpty(args.password),
                tables: pageTableRequests(args.tables),
                audit: auditByOf(actor, { agentId }),
            })
        case 'unpublish_file':
            return unpublishFile(await agentRowIdOf(agentId, workspaceId), { path: asStringOrEmpty(args.path), slug: asStringOrEmpty(args.slug) }, auditByOf(actor, { agentId }))
        case 'list_published':
            return listPublished(await agentRowIdOf(agentId, workspaceId))
        case 'show_published':
            return showPublished(actor, requireString(args.slug, 'slug'))
        // The engine addresses agents by its own local ids, so only the hub can build a trigger's
        // public URL. No DB read: the caller already proved it owns this agent's engine.
        case 'trigger_url':
            return { url: await triggerWebhookUrl(agentId, workspaceId, requireString(args.slug, 'slug'), requireString(args.token, 'token')) }
        case 'search_docs':
            return searchDocs(requireString(args.query, 'query'), await workspaceBrand(workspaceId))
        default:
            throw new Error(`Unknown Hub tool: ${name}`)
    }
}
