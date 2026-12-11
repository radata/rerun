import { isWhiteLabel } from '@rerun/contracts'
import { pagesHostOfWorkspace } from '@rerun/cloud/organizations.server'
import { pageHostsOfWorkspace } from '@rerun/cloud/page-domains.server'

import { pageDomainOrigin } from '@/lib/brand/host'
import { workspaceBrand } from '@/lib/brand/workspace'
import { defaultPublishHost, publishedSiteOrigin, publishHostname } from './host'

// The host a workspace's pages live under: its agency's own pages domain once proven, the white label
// one for any other client of an agency, Rerun's for everyone else. Null where pages have no host
// (staging, a self-hosted app without a wildcard domain).
export async function publishBaseOf(workspaceId: number): Promise<string | null> {
    if (!publishHostname()) return null
    const own = await pagesHostOfWorkspace(workspaceId)
    if (own) return own
    return defaultPublishHost(isWhiteLabel(await workspaceBrand(workspaceId)))
}

// Where the pages of a workspace open: under `base`, or on the domain a page has of its own (`own`, by
// slug), which then is its only address.
export type PublishHosts = { base: string | null; own: Map<string, string> }

export async function publishHostsOf(workspaceId: number): Promise<PublishHosts> {
    const [base, own] = await Promise.all([publishBaseOf(workspaceId), pageHostsOfWorkspace(workspaceId)])
    return { base, own }
}

export function pageOriginIn(hosts: PublishHosts, slug: string): string | null {
    const own = hosts.own.get(slug)
    return own ? pageDomainOrigin(own) : hosts.base && publishedSiteOrigin(slug, hosts.base)
}

export async function publishedOriginOf(entry: { slug: string; workspace_id: number }): Promise<string | null> {
    return pageOriginIn(await publishHostsOf(entry.workspace_id), entry.slug)
}
