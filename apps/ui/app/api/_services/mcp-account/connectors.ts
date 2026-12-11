import { FOREMAN_AGENT_ID, FOREMAN_DISPLAY_NAME } from '@rerun/contracts'
import { z } from 'zod'

import { brandStrings } from '@/lib/brand/text'
import { workspaceBrand } from '@/lib/brand/workspace'
import { workspaceEdition } from '@/lib/services/editions'
import { asNumber, mcpArg, parseArgs, requireConfirmation } from '@/lib/mcp/args'
import { createServiceRoleClient } from '@/supabase/serviceRole'
import { selectCount } from '@/supabase/supabase-helpers'

import { resolveAgentTarget } from '../chat.service'
import { declareService } from '../agent-setup.service'
import { hiddenSlugsOf, onlyServedInWorkspace } from '../service-editions.service'
import { allocateServiceInstance, listCatalogServices, listInstalledServices, loadWorkspaceManifest, searchCatalogServices, toAuthMethodSummaries, uninstallService } from '../services.service'
import { agentIdArgs, connectorView, type AccountToolHandler } from './context'

const searchArgs = z.object({ query: mcpArg.string(), category: mcpArg.string() })
const catalogPageArgs = z.object({
    limit: mcpArg.clamped(60, 200),
    offset: mcpArg.read(v => Math.max(Math.trunc(asNumber(v) ?? 0), 0)),
    category: mcpArg.string(),
})
const attachArgs = z.object({ agentId: mcpArg.required('agentId'), slug: mcpArg.required('slug'), newInstance: mcpArg.boolean() })
const detachArgs = z.object({ agentId: mcpArg.required('agentId'), key: mcpArg.string(), slug: mcpArg.string() })

export const connectorTools: Record<string, AccountToolHandler> = {
    search_connectors: async ({ workspaceId, args }) => {
        const { query, category } = parseArgs(searchArgs, args)
        const results = await onlyServedInWorkspace(await searchCatalogServices(query, category, await workspaceEdition(workspaceId)), workspaceId)
        const brand = await workspaceBrand(workspaceId)
        return { connectors: brandStrings(results.map(({ slug, name, category, summary, setup, setupReason }) => ({ slug, name, category, summary, setup, setupReason })), brand) }
    },

    list_connectors: async ({ workspaceId, args }) => {
        const { limit, offset, category } = parseArgs(catalogPageArgs, args)
        const supabase = createServiceRoleClient()
        const [except, edition] = await Promise.all([hiddenSlugsOf(workspaceId), workspaceEdition(workspaceId)])
        const [results, { data: total }] = await Promise.all([
            listCatalogServices({ category, limit, offset, except, edition }),
            selectCount(supabase, 'services', { enabled: true, category: category || undefined, slug: { notIn: except } }),
        ])

        return {
            total: total ?? 0,
            offset,
            connectors: results.map(({ slug, name, category: serviceCategory, summary, setup }) => ({ slug, name, category: serviceCategory, summary, setup })),
        }
    },

    list_agent_connectors: async ({ actor, args }) => {
        const { agentId } = parseArgs(agentIdArgs, args)
        const { services } = await listInstalledServices(agentId, actor)
        return { connectors: services.map(service => ({ ...connectorView(service), toolNames: service.toolNames })) }
    },

    attach_connector: async ({ actor, workspaceId, args }) => {
        const { agentId, slug, newInstance } = parseArgs(attachArgs, args)
        const [, manifest] = await Promise.all([resolveAgentTarget(agentId, 'manage', actor), loadWorkspaceManifest(slug, workspaceId)])
        if (!manifest || manifest.slug !== slug) throw new Error(`Unknown app "${slug}". Use search_connectors to find the right slug.`)

        const instance = (newInstance === true && (await allocateServiceInstance(agentId, manifest, actor))) || undefined
        const key = instance?.key ?? manifest.slug
        const declared = await declareService(agentId, manifest, actor, instance)

        // The registry is the truth: a credential-free service still lands on needs_auth
        // when its single method is an OAuth sign-in.
        const { services } = await listInstalledServices(agentId, actor)
        const installed = services.find(service => service.key === key)
        const status = installed?.status ?? 'needs_config'
        const name = installed?.name ?? manifest.name
        const label = installed?.label ?? instance?.label
        const [holder, appsScreen] = agentId === FOREMAN_AGENT_ID ? [`the ${FOREMAN_DISPLAY_NAME}`, `the ${FOREMAN_DISPLAY_NAME}'s card, Apps`] : ['the coworker', 'coworker panel, Services tab']

        return {
            key,
            slug,
            name,
            ...(label ? { label } : {}),
            status,
            ...(declared === 'needs_config' ? { authMethods: toAuthMethodSummaries(manifest).map(method => ({ id: method.id, label: method.label, kind: method.kind, requiresSecrets: method.requiresSecrets })) } : {}),
            message:
                status === 'active'
                    ? `${name} is installed and its tools are available to ${holder}.`
                    : `${name} is declared on ${holder} and waiting for the account owner to connect it from the ${(await workspaceBrand(workspaceId)).name} app (${appsScreen}). Do not ask anyone for credentials here.`,
        }
    },

    detach_connector: async ({ actor, args }) => {
        requireConfirmation(args, 'the app, its tools and its credentials')
        const { agentId, key: requestedKey, slug } = parseArgs(detachArgs, args)
        const key = requestedKey ?? slug
        if (!key) throw new Error('Pass key (from list_agent_connectors) or slug.')
        await uninstallService(agentId, key, actor)
        return { key, detached: true }
    },
}
