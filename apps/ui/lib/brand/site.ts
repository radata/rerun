import { organizationOfHost, organizationOfPagesHost, type HostedOrganization } from '@rerun/cloud/organizations.server'
import { classifyHost, organizationDefaultOrigin } from './host'

// Whose app answers on a host.
export type HostSite =
    | { kind: 'rerun' }
    // `organizationId`: asked on that organization's own pages domain, which serves its pages only.
    | { kind: 'published'; slug: string; organizationId?: string }
    // `movedTo`: asked on its former address, which the proxy sends on there. What the proxy lets
    // through on it (an API call of an app, a file) is still served as the organization's.
    | ({ kind: 'organization'; movedTo?: string } & HostedOrganization)
    | { kind: 'unknown' }

const UNKNOWN: HostSite = { kind: 'unknown' }

// A read that failed throws: an organization's clients are never shown Rerun instead, nor a stranger's
// domain the app.
export async function hostSite(host: string | null): Promise<HostSite> {
    const address = classifyHost(host)
    if (address.kind === 'legacy') {
        const organization = await organizationOfHost({ kind: 'organization', slug: address.slug })
        const movedTo = organizationDefaultOrigin(address.slug)
        return organization && movedTo ? { kind: 'organization', ...organization, movedTo } : UNKNOWN
    }
    if (address.kind === 'domain') {
        const pages = await organizationOfPagesHost(address.hostname)
        if (pages) return { kind: 'published', slug: pages.slug, organizationId: pages.organizationId }
    }
    if (address.kind !== 'organization' && address.kind !== 'domain') return address
    const organization = await organizationOfHost(address)
    return organization ? { kind: 'organization', ...organization } : UNKNOWN
}

// The page a host serves, on a shared publish host or an organization's pages domain.
export async function publishedSlugOfHost(host: string | null): Promise<string | null> {
    const site = await hostSite(host)
    return site.kind === 'published' ? site.slug : null
}

// An address the app may send a browser back to: one an organization is being served on right now.
export async function organizationOfOrigin(origin: string): Promise<{ organizationId: string } | null> {
    if (!URL.canParse(origin) || new URL(origin).origin !== origin) return null
    const site = await hostSite(new URL(origin).host)
    return site.kind === 'organization' && !site.suspended ? { organizationId: site.organizationId } : null
}
