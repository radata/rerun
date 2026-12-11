import type { WorkspaceDomain } from '@/lib/published/page-domain'
import { AppError } from '@/lib/i18n/action-error'

// No edge in this build to point a domain at: every page opens on the instance's publish host, and the
// Brain shows no domains.
export function pageDomainsAvailable(): boolean {
    return false
}

export async function listPageDomains(_workspaceId: number, _defaultHostname: (slug: string) => string | null, _reach: 'all' | Set<string>): Promise<WorkspaceDomain[]> {
    return []
}

export async function addPageDomain(_workspaceId: number, _hostname: string, _slug: string): Promise<void> {
    throw new AppError('domainsUnavailable')
}

export async function checkPageDomain(_workspaceId: number, _domainId: string): Promise<void> {
    throw new AppError('domainsUnavailable')
}

export async function removePageDomain(_workspaceId: number, _domainId: string): Promise<void> {
    throw new AppError('domainsUnavailable')
}

export async function setPageDomainPage(_workspaceId: number, _domainId: string, _slug: string): Promise<void> {
    throw new AppError('domainsUnavailable')
}

export async function pageOfDomainHost(_hostname: string): Promise<{ slug: string; workspaceId: number } | null> {
    return null
}

export async function pageHostsOfWorkspace(_workspaceId: number): Promise<Map<string, string>> {
    return new Map()
}
