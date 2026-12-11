import { ORGANIZATIONS_ENABLED } from '@rerun/cloud/organizations'

// The domain every organization has an address under (`<slug>.<root>`). Null: no address of the app
// belongs to an organization, and any host is the app's own.
export function organizationRootDomain(): string | null {
    if (!ORGANIZATIONS_ENABLED) return null
    return process.env.ORGANIZATION_ROOT_DOMAIN?.trim().toLowerCase() || null
}

// Roots organizations had their address under before (`rerun.work`): `<slug>.<legacy root>` answers
// with a permanent redirect to the same page under the current root, so the links of old emails work.
export function legacyRootDomains(): string[] {
    if (!ORGANIZATIONS_ENABLED) return []
    const current = organizationRootDomain()
    return (process.env.ORGANIZATION_LEGACY_ROOT_DOMAINS ?? '')
        .split(',')
        .map(domain => domain.trim().toLowerCase())
        .filter(domain => domain && domain !== current)
}
