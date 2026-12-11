// HTML an agent publishes is served from its own `<slug>.rerun.site` origin, never from the app's:
// a page with scripts on app.rerun.build could read the session, and a fake sign-in form would sit
// under our own address bar. One origin per slug also keeps two published mini-apps from reading
// each other's localStorage. PUBLISH_HOST unset (staging) turns the whole thing off: HTML keeps
// redirecting to Storage like any other file. In dev, `localhost:3050` serves `<slug>.localhost:3050`.
// The pages of a white label workspace never show Rerun's name: they get WHITE_LABEL_PUBLISH_HOST, a
// domain of their own unrelated to the app's (a page could set cookies on its parent domain), or the
// pages domain of their agency.
import { isOpaqueToken } from '@/lib/opaque-token'

// Names a slug can never take: the hosts DNS already answers for under rerun.site, plus the obvious
// infrastructure ones a visitor would trust.
const RESERVED_SLUGS = new Set(['www', 'app', 'api', 'admin', 'auth', 'mail', 'welcome', 'links', 'send', 'staging', 'static', 'assets', 'cdn'])

// A DNS label: lowercase alphanumerics and inner hyphens, 2 to 63 characters.
const SLUG_LABEL = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/

export const PUBLISHED_SITE_ROUTE = '/published-site'

function publishHost(): string | null {
    return process.env.PUBLISH_HOST?.trim().toLowerCase() || null
}

// Null where white label pages share Rerun's host (self-hosted, staging, before the domain is set up).
export function whiteLabelPublishHost(): string | null {
    return process.env.WHITE_LABEL_PUBLISH_HOST?.trim().toLowerCase() || null
}

// The hosts every page of the instance may be asked on, before its own is known.
function sharedPublishHosts(): string[] {
    return [publishHost(), whiteLabelPublishHost()].filter((host): host is string => host !== null)
}

function hostname(host: string): string {
    return host.split(':')[0].toLowerCase()
}

export function publishHostname(): string | null {
    const host = publishHost()
    return host && hostname(host)
}

export function sharedPublishHostnames(): string[] {
    return sharedPublishHosts().map(hostname)
}

export function isReservedSlug(slug: string): boolean {
    return RESERVED_SLUGS.has(slug) || slug.startsWith('xn--')
}

export function isValidSlugLabel(slug: string): boolean {
    return SLUG_LABEL.test(slug) && !isReservedSlug(slug)
}

// A chosen name only ever prefixes a random token: a bare `stripe-login` would look official, be
// guessable, and be taken platform-wide by whoever asked first. The token is as long behind a
// name as on its own, since a guessable name leaves it as the whole security argument.
export const PUBLISHED_SLUG_TOKEN_LENGTH = 10
const MAX_SLUG_PREFIX = 63 - 1 - PUBLISHED_SLUG_TOKEN_LENGTH

// A full slug handed back (`q2-report-k3m9xqw7pt`) loses its token first, so it is never suffixed twice.
function slugPrefix(customSlug: string): string {
    const name = customSlug.trim().toLowerCase()
    const dash = name.lastIndexOf('-')
    const tail = dash === -1 ? '' : name.slice(dash + 1)
    const bare = isOpaqueToken(tail, PUBLISHED_SLUG_TOKEN_LENGTH) ? name.slice(0, dash) : name
    return bare.slice(0, MAX_SLUG_PREFIX).replace(/-+$/, '')
}

export function suffixedSlug(customSlug: string, suffix: string): string {
    const slug = `${slugPrefix(customSlug)}-${suffix}`
    if (!isValidSlugLabel(slug)) {
        throw new Error('Invalid slug: use lowercase letters, digits and hyphens, starting with a letter or digit.')
    }
    return slug
}

export function slugUnder(host: string, base: string): string | null {
    const suffix = `.${hostname(base)}`
    const h = hostname(host)
    if (!h.endsWith(suffix)) return null
    const slug = h.slice(0, -suffix.length)
    return isValidSlugLabel(slug) ? slug : null
}

// An organization's pages domain is always named `pages.<domain>`: the proxy's matcher is written
// once, before any domain exists, and it is how a page's host is told from the app's.
export const PAGES_DOMAIN_PREFIX = 'pages.'

// `<slug>.pages.agency.com`: the page and the pages domain it would be under, if that domain is one.
// Whose domain it is, and whether it is proven, is the database's to say (organizationOfPagesHost).
export function splitPagesHost(host: string): { slug: string; parent: string } | null {
    const name = hostname(host)
    const dot = name.indexOf('.')
    if (dot < 0) return null
    const [slug, parent] = [name.slice(0, dot), name.slice(dot + 1)]
    return parent.startsWith(PAGES_DOMAIN_PREFIX) && isValidSlugLabel(slug) ? { slug, parent } : null
}

// A page asked on one of the shared hosts. An agency's own pages domain is read from the database
// (hostSite).
export function extractPublishedSlug(host: string | null | undefined): string | null {
    if (!host) return null
    for (const base of sharedPublishHosts()) {
        const slug = slugUnder(host, base)
        if (slug) return slug
    }
    return null
}

function isLocalHostname(name: string): boolean {
    return name === 'localhost' || name.endsWith('.localhost')
}

// In dev the app itself answers on the publish host (`localhost:3050`), next to its `<slug>.` pages.
export function localPublishHost(): string | null {
    const base = publishHost()
    return base && isLocalHostname(hostname(base)) ? base : null
}

// `base`: the host the page's workspace publishes under (publishBaseOf), Rerun's when not given.
export function publishedSiteOrigin(slug: string, base: string | null = publishHost()): string | null {
    if (!base) return null
    const protocol = isLocalHostname(hostname(base)) ? 'http' : 'https'
    return `${protocol}://${slug}.${base}`
}

export function defaultPublishHost(whiteLabel: boolean): string | null {
    return (whiteLabel && whiteLabelPublishHost()) || publishHost()
}

// Storage would show these as source text, so their link has to point at the publish host.
export function rendersAsPage(kind: string, contentType: string): boolean {
    return kind === 'site' || contentType.startsWith('text/html')
}

// On the publish host the link of a single file opens the viewer page; its bytes are at `/__rerun/raw`.
export function publishedRawFileUrl(slug: string, base?: string | null): string | null {
    const origin = publishedSiteOrigin(slug, base)
    return origin ? `${origin}/__rerun/raw` : null
}
