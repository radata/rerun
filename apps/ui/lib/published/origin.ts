import { isWhiteLabel } from '@rerun/contracts'
import { pagesHostOfWorkspace } from '@rerun/cloud/organizations.server'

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

export async function publishedOriginOf(entry: { slug: string; workspace_id: number }): Promise<string | null> {
    const base = await publishBaseOf(entry.workspace_id)
    return base && publishedSiteOrigin(entry.slug, base)
}
