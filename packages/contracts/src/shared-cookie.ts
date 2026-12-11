// The cookies the landing and the app share (consent, theme, session hint, experiments, the funnel's
// `rr_*`) live on the parent domain of Rerun's own sites. Any other host (localhost, a self-hosted
// install, a white label domain, `*.teamhq.cloud`) keeps them on itself.
export const SHARED_COOKIE_DOMAIN = '.rerun.build'

export function sharedCookieDomain(hostname: string): string | undefined {
    const host = hostname.toLowerCase()
    return host === SHARED_COOKIE_DOMAIN.slice(1) || host.endsWith(SHARED_COOKIE_DOMAIN) ? SHARED_COOKIE_DOMAIN : undefined
}

export type CookiePage = { hostname: string; https: boolean }

// One set of attributes for every writer: a write that differs in domain or path adds a second
// cookie beside the first instead of replacing it, and a delete only removes the one it matches.
// `value` goes out as given, so a caller encodes it first when it can hold `;`, `,` or a space.
export function sharedCookie(name: string, value: string, maxAgeSeconds: number, page: CookiePage): string {
    const domain = sharedCookieDomain(page.hostname)
    const parts = [`${name}=${value}`, 'path=/', `max-age=${maxAgeSeconds}`, 'SameSite=Lax']
    if (domain) parts.push(`domain=${domain}`)
    if (page.https) parts.push('Secure')
    return parts.join('; ')
}

export function writeSharedCookie(name: string, value: string, maxAgeSeconds: number): void {
    if (typeof document === 'undefined') return
    document.cookie = sharedCookie(name, value, maxAgeSeconds, { hostname: location.hostname, https: location.protocol === 'https:' })
}

export function readCookie(name: string): string | undefined {
    if (typeof document === 'undefined') return undefined
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))
    return match ? decodeURIComponent(match[1]) : undefined
}
