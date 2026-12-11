import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { chromium, type BrowserContext, type Page, type Response as PageResponse } from 'patchright'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import { bestEffort, siteAllows, type AgentConfig } from '@rerun/contracts'
import { resolveInWorkspace } from '../sandbox.js'
import { HostBreaker, hostOf, isFailureStatus, withHostBreaker, type HostAttempt } from '../host-breaker.js'
import { detectBotWall, type BotWall } from '../bot-wall.js'
import { holdDisplay, type DisplayHold } from '../virtual-display.js'
import { offersTakeover } from './hitl.js'
import { browserFreshProfileDir, browserProfileDir, workspaceDir } from '../../config/paths.js'
import { memoryIsFull } from '../../runtime/resources/monitor.js'
import { writeFileAtomic } from '../../lib/atomic-write.js'
import { withKeyedLock } from '../../lib/lock.js'
import { NonPublicHostError, isHttpUrl, resolvesToPublicAddresses } from '../../lib/public-fetch.js'
import { EngineAddressError, WORKSPACE_PREVIEW_ORIGIN, assertOpenableUrl, isEngineAddress, isLoopbackSpelling, isWorkspacePreview } from '../url.js'
import type { RunContext } from '../../runtime/context.js'
import { holdOpenBrowser, joinableBrowser } from '../../desktop/takeover.js'
import { savePage } from './page-file.js'
import { runSeesImages } from './vision.js'

const TEXT_LIMIT = 50_000
const LINKS_LIMIT = 300
const LINK_TEXT_LIMIT = 80
const CHALLENGE_POLL_MS = 1_000
const CHALLENGE_MAX_WAIT_MS = 15_000
const RENDER_SETTLE_MS = 5_000
const CONSENT_TIMEOUT_MS = 2_000
const BLOCKED_RESOURCE_TYPES = new Set(['image', 'media', 'font'])
const PROFILE_LOCK_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket']
// Only cookies, consents and storage are worth keeping between calls; the caches would grow every
// agent's profile by tens of MB on boxes whose disk is already short.
const PROFILE_CACHE_DIRS = ['Default/Cache', 'Default/Code Cache', 'Default/GPUCache', 'Default/DawnWebGPUCache', 'Default/DawnGraphiteCache', 'Default/Service Worker/CacheStorage', 'BrowserMetrics']
const PROFILE_IN_USE = /ProcessSingleton|profile appears to be in use/i
// A Chromium window no longer falls back to software WebGL by itself (headless still does), and patchright
// adds this switch on macOS only: on a box without a GPU, Figma and every WebGL app refused to open (RER-514).
const SOFTWARE_WEBGL_ARG = '--enable-unsafe-swiftshader'
// Served by an extension installed in the profile, never by the network: a web page only reaches the
// files that extension exposes to it, as in any Chrome. Aborting them left the extension blank (RER-633).
const EXTENSION_SCHEME = 'chrome-extension:'
const INDEX_FILE = 'index.html'
// route.fulfill reads the whole file into the engine's memory and sends it base64-encoded.
const MAX_PREVIEW_FILE_BYTES = 50 * 1024 * 1024

const CONSENT_SELECTORS = [
    '#L2AGLb',
    'form[action^="https://consent."] button[aria-label^="Accept"]',
    '#onetrust-accept-btn-handler',
    '#didomi-notice-agree-button',
    '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
    '#axeptio_btn_acceptAll',
    '.qc-cmp2-summary-buttons button[mode="primary"]',
].join(', ')
const CONSENT_BUTTON_NAME = /^(accept all|accept|allow all|i agree|agree|tout accepter|accepter|alle akzeptieren|aceptar todo)$/i

type LaunchOptions = NonNullable<Parameters<typeof chromium.launchPersistentContext>[1]>
type RouteHandler = Parameters<BrowserContext['route']>[1]
// agentId: whose workspace http://workspace.localhost serves; without it, that address stays closed.
type ContextGuards = { blockHeavyResources?: boolean; agentId?: string; allowedSites?: readonly string[] }
type PageRequest = ReturnType<Parameters<RouteHandler>[0]['request']>

function requestingPage(request: PageRequest): { url: string; isMainFrame: boolean } | null {
    try {
        const frame = request.frame()
        const parent = frame.parentFrame()
        // A sub-frame loading its first document has no URL yet: the page that frames it asks for it.
        return { url: frame.url() || parent?.url() || '', isMainFrame: parent === null }
    } catch {
        return null
    }
}

const isOnTheMachine = (url: string): boolean => isLoopbackSpelling(url) || isWorkspacePreview(url)

// An app running on the machine or a file of the workspace, opened in the tab, or anything that page
// asks for itself. A page from the internet does not reach them with a fetch, an asset, a frame or a
// POST. It can still send the tab there with a GET (a link, a script, a GET form): the route cannot
// tell it from the address bar. The first request of a tab just opened (target="_blank", window.open)
// has no frame yet.
function reachesTheMachineOnItsOwn(request: PageRequest): boolean {
    const page = requestingPage(request)
    if (!page) return request.isNavigationRequest() && request.method() === 'GET'
    return isOnTheMachine(page.url) || (page.isMainFrame && request.isNavigationRequest() && request.method() === 'GET')
}

// Chromium sends every *.localhost name to the machine itself without asking DNS, so where the name
// resolves says nothing: only the workspace address is served, the others are closed.
const spellsLocalhostName = (url: string): boolean => new URL(url).hostname.endsWith('.localhost')

const workspacePathOf = (url: string): string => decodeURIComponent(new URL(url).pathname).replace(/^\/+/, '')

// The engine keeps under .rerun/ every page the browser read, scripts included, at a path anyone can
// guess: served, such a page would run in this origin and read the whole workspace. Hidden files
// (.env, .git) have no place in a preview either.
const isHidden = (path: string): boolean => path.split('/').some(segment => segment.startsWith('.') && segment !== '.')

async function previewFileOf(agentId: string, path: string): Promise<{ file: string; size: number } | null> {
    try {
        const file = await resolveInWorkspace(agentId, path || '.')
        const info = await stat(file)
        if (info.isFile()) return { file, size: info.size }
        if (!info.isDirectory()) return null
        const index = await resolveInWorkspace(agentId, join(path, INDEX_FILE))
        const indexInfo = await stat(index)
        return indexInfo.isFile() ? { file: index, size: indexInfo.size } : null
    } catch {
        return null
    }
}

type PreviewResponse = { path: string } | { status: number; contentType: string; body: string }

// A folder serves its index.html. Missing, hidden, outside the workspace, or reached through a link
// that leaves it: 404. Too large to pass through the engine's memory: 413.
async function workspaceResponse(agentId: string, url: string): Promise<PreviewResponse> {
    const { pathname } = new URL(url)
    const notFound = { status: 404, contentType: 'text/plain', body: `No file ${pathname} in your workspace (hidden files and folders, whose name starts with a dot, are not served).` }
    let path: string
    try {
        path = workspacePathOf(url)
    } catch {
        return notFound
    }
    if (isHidden(path)) return notFound
    const found = await previewFileOf(agentId, path)
    if (!found) return notFound
    if (found.size > MAX_PREVIEW_FILE_BYTES) return { status: 413, contentType: 'text/plain', body: `${pathname} is over ${MAX_PREVIEW_FILE_BYTES / 1024 / 1024} MB, too large to preview.` }
    return { path: found.file }
}

// The page a tab shows, from the address bar, a link or a pop-up. Sub-frames and assets are not: an
// allowed site keeps the scripts and the embeds it loads from elsewhere. The route only sees the first
// url of a redirect: the page a redirect lands on is judged once it shows (keepTabsOnAllowedSites, readPage).
function opensPageOfTab(request: PageRequest): boolean {
    if (!request.isNavigationRequest()) return false
    const page = requestingPage(request)
    return !page || page.isMainFrame
}

// Null when the coworker may open the url: no list, a site of the list, an app or a file of its own
// machine, or a page that is not on the web (about:blank, an extension).
function outsideAllowedSites(allowedSites: readonly string[], url: string): string | null {
    if (allowedSites.length === 0 || !isHttpUrl(url) || isOnTheMachine(url)) return null
    const { hostname } = new URL(url)
    if (siteAllows(allowedSites, hostname)) return null
    return `${hostname} is not one of the sites this coworker may open (${allowedSites.join(', ')}). Ask the person who manages it to add ${hostname} in Settings > Capabilities > Use a browser.`
}

const refusedVisit = (reason: string): HostAttempt => ({ text: `Navigation refused: ${reason}`, failed: false })

const refusalPage = (reason: string): string => `<!doctype html><html><head><meta charset="utf-8"><title>Site not allowed</title></head><body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1 style="font-size:1.25rem">Site not allowed</h1><p>${reason}</p></body></html>`

// Every request of the context, main document, redirect hop, sub-frame or asset, goes to a public
// host over http(s), judged by where its name resolves. One verdict per hostname for the life of the context.
// The apps of the machine itself are the exception: see reachesTheMachineOnItsOwn.
// The files of the agent's workspace are served from its disk at http://workspace.localhost, under the same rule.
// With a list of sites, the page of a tab outside it shows why instead, to the coworker reading it and to a
// person on its screen.
export function publicRequestsOnly({ blockHeavyResources = false, agentId, allowedSites = [] }: ContextGuards = {}): RouteHandler {
    const verdicts = new Map<string, Promise<boolean>>()
    const allowed = (hostname: string): Promise<boolean> => {
        const known = verdicts.get(hostname)
        if (known) return known
        const verdict = resolvesToPublicAddresses(hostname)
        verdicts.set(hostname, verdict)
        return verdict
    }
    return async route => {
        const request = route.request()
        const url = request.url()
        if (url.startsWith(EXTENSION_SCHEME)) return route.continue()
        if (isWorkspacePreview(url)) {
            if (!agentId || !reachesTheMachineOnItsOwn(request)) return route.abort('blockedbyclient')
            if (blockHeavyResources && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) return route.abort()
            return route.fulfill(await workspaceResponse(agentId, url))
        }
        if (!isHttpUrl(url) || isEngineAddress(url) || spellsLocalhostName(url)) return route.abort('blockedbyclient')
        const reachable = isLoopbackSpelling(url) ? reachesTheMachineOnItsOwn(request) : await allowed(new URL(url).hostname)
        if (!reachable) return route.abort('blockedbyclient')
        const outside = opensPageOfTab(request) ? outsideAllowedSites(allowedSites, url) : null
        if (outside) return route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', body: refusalPage(outside) })
        if (blockHeavyResources && BLOCKED_RESOURCE_TYPES.has(request.resourceType())) return route.abort()
        return route.continue()
    }
}

async function launchPersistentContext(profileDir: string, options: LaunchOptions): Promise<BrowserContext> {
    try {
        return await chromium.launchPersistentContext(profileDir, options)
    } catch (e) {
        // A Chromium killed with the engine leaves its lock behind; calls of one agent are serialized,
        // so nothing else on this box can be holding the profile.
        if (!PROFILE_IN_USE.test((e as Error).message)) throw e
        await Promise.all(PROFILE_LOCK_FILES.map(name => rm(resolve(profileDir, name), { force: true })))
        return chromium.launchPersistentContext(profileDir, options)
    }
}

// The language and time zone sites see. Without them Chromium takes the box's, and a site picks its
// language from the machine's address: LinkedIn in Finnish for an English speaker whose box runs in
// Helsinki (RER-1008).
export type BrowserRegion = { language: string; timeZone: string | null }

const LANGUAGE_TAG = /^[a-z]{2}(-[A-Z]{2})?$/
// Rerun's `zh` is Simplified Chinese, a pack Chromium names with its region.
const CHROMIUM_LANGUAGE: Record<string, string> = { zh: 'zh-CN' }

// The workspace's language, which the hub writes on every coworker. It is null in a workspace that
// never left English, and on the Chief of Staff, who speaks each person's language rather than the
// workspace's: their browser asks for English.
export function browserRegionOf(config: Pick<AgentConfig, 'language' | 'timezone'>): BrowserRegion {
    const tag = config.language && LANGUAGE_TAG.test(config.language) ? config.language : 'en'
    return { language: CHROMIUM_LANGUAGE[tag] ?? tag, timeZone: config.timezone ?? null }
}

// Set on the process, not emulated page by page: workers, the browser's own screens and the
// translate bar a person sees during a takeover all speak the same language as the page, and a site
// that compares them finds nothing amiss. LANG stays the engine's: a box generates no locale, and a
// name like `fr.UTF-8` would drop Chromium to ASCII, while LANGUAGE alone picks the language.
function regionLaunchOptions({ language, timeZone }: BrowserRegion): Pick<LaunchOptions, 'env' | 'args'> {
    return { env: { LANGUAGE: language.replace('-', '_'), ...(timeZone ? { TZ: timeZone } : {}) }, args: [`--lang=${language}`] }
}

type Preferences = { partition?: unknown; intl?: unknown }

// Chromium keeps a page zoom per site in the profile. A coworker never zooms a page on purpose: a zoom
// comes from a person who pinched or Ctrl+scrolled during a takeover, and it pushed a site's sign-in
// button off the screen for every visit that followed (RER-324). Each launch starts at 100%.
function clearPageZoom(preferences: Preferences): boolean {
    const partition = preferences.partition
    if (typeof partition !== 'object' || partition === null || !('per_host_zoom_levels' in partition)) return false
    delete partition.per_host_zoom_levels
    return true
}

// A profile keeps the Accept-Language of its first launch. Forgotten, it comes again from --lang at
// every launch, the same list a new profile or a fresh session sends.
function forgetLanguages(preferences: Preferences, region: BrowserRegion | undefined): boolean {
    const intl = preferences.intl
    if (!region || typeof intl !== 'object' || intl === null || !('accept_languages' in intl || 'selected_languages' in intl)) return false
    delete (intl as Record<string, unknown>).accept_languages
    delete (intl as Record<string, unknown>).selected_languages
    return true
}

async function prepareProfile(profileDir: string, region: BrowserRegion | undefined): Promise<void> {
    const file = resolve(profileDir, 'Default/Preferences')
    let preferences: Preferences | null
    try {
        preferences = JSON.parse(await readFile(file, 'utf8'))
    } catch {
        return
    }
    if (typeof preferences !== 'object' || preferences === null) return
    const zoomCleared = clearPageZoom(preferences)
    const languagesForgotten = forgetLanguages(preferences, region)
    if (zoomCleared || languagesForgotten) await writeFileAtomic(file, JSON.stringify(preferences))
}

export async function launchContext(profileDir: string, display: string | null, extra: LaunchOptions = {}, guards: ContextGuards = {}, region?: BrowserRegion): Promise<BrowserContext> {
    const regional = region ? regionLaunchOptions(region) : {}
    const options: LaunchOptions = {
        channel: 'chromium',
        headless: !display,
        ...extra,
        env: { ...process.env, ...(display ? { DISPLAY: display } : {}), ...regional.env, ...extra.env },
        args: [SOFTWARE_WEBGL_ARG, ...(regional.args ?? []), ...(extra.args ?? [])],
    }
    await mkdir(profileDir, { recursive: true })
    await prepareProfile(profileDir, region)
    const context = await launchPersistentContext(profileDir, options)
    await context.route('**/*', publicRequestsOnly(guards))
    if (guards.allowedSites?.length) keepTabsOnAllowedSites(context, guards.allowedSites)
    return context
}

// The route only sees the first url of a redirect. A tab a redirect takes outside the list is marked by
// that step, then opened again on the same url once it shows: the route sees it this time, and shows why.
function keepTabsOnAllowedSites(context: BrowserContext, allowedSites: readonly string[]): void {
    const redirectedOutside = new WeakSet<Page>()
    context.on('request', request => {
        if (!request.redirectedFrom() || !opensPageOfTab(request) || !outsideAllowedSites(allowedSites, request.url())) return
        const page = tabOf(request)
        if (page) redirectedOutside.add(page)
    })
    const watch = (page: Page) => {
        page.on('framenavigated', frame => {
            if (frame !== page.mainFrame() || !redirectedOutside.has(page) || !outsideAllowedSites(allowedSites, frame.url())) return
            redirectedOutside.delete(page)
            bestEffort(page.goto(frame.url(), { waitUntil: 'domcontentloaded' }), 'showing why a redirect left the allowed sites failed')
        })
    }
    context.pages().forEach(watch)
    context.on('page', watch)
}

function tabOf(request: PageRequest): Page | null {
    try {
        return request.frame().page()
    } catch {
        return null
    }
}

export async function dropProfileCaches(agentId: string): Promise<void> {
    await Promise.all(PROFILE_CACHE_DIRS.map(dir => rm(resolve(browserProfileDir(agentId), dir), { recursive: true, force: true })))
}

// undefined while the page is mid-navigation (a challenge redirecting to the real page).
async function currentBotWall(page: Page): Promise<BotWall | null | undefined> {
    try {
        const [html, text] = await Promise.all([page.content(), page.innerText('body')])
        return detectBotWall({ html, text })
    } catch {
        return undefined
    }
}

async function waitOutBotWall(page: Page, timeoutMs: number): Promise<BotWall | null> {
    const polls = Math.floor(Math.min(CHALLENGE_MAX_WAIT_MS, timeoutMs / 2) / CHALLENGE_POLL_MS)
    let wall = await currentBotWall(page)
    for (let i = 0; i < polls && wall !== null && wall?.clearsByItself !== false; i++) {
        await page.waitForTimeout(CHALLENGE_POLL_MS)
        wall = await currentBotWall(page)
    }
    return wall ?? null
}

// Some consent walls (YouTube, Google) submit a form and navigate to the real page: the text is
// only worth reading once that page has loaded.
async function acceptCookieBanner(page: Page, timeoutMs: number): Promise<boolean> {
    const button = page.locator(CONSENT_SELECTORS).or(page.getByRole('button', { name: CONSENT_BUTTON_NAME })).first()
    try {
        if (!(await button.isVisible())) return false
        const navigated = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame(), timeout: CONSENT_TIMEOUT_MS }).catch(() => null)
        await button.click({ timeout: CONSENT_TIMEOUT_MS })
        if (await navigated) await page.waitForLoadState('domcontentloaded', { timeout: timeoutMs })
        return true
    } catch {
        return false
    }
}

async function settle(page: Page): Promise<void> {
    await page.waitForLoadState('networkidle', { timeout: RENDER_SETTLE_MS }).catch(() => {})
}

type Visit = { url: string; screenshotPath?: string; links?: boolean; timeoutMs: number; keepConsentBanners?: boolean; freshSession?: boolean }

async function readLinks(page: Page): Promise<string> {
    const anchors = await page.$$eval('a[href]', elements => elements.map(a => ({ href: (a as HTMLAnchorElement).href, text: (a as HTMLElement).innerText ?? '' })))
    const seen = new Set<string>()
    const lines: string[] = []
    for (const { href, text } of anchors) {
        if (!/^https?:\/\//.test(href) || seen.has(href)) continue
        seen.add(href)
        const label = text.replace(/\s+/g, ' ').trim().slice(0, LINK_TEXT_LIMIT)
        lines.push(label ? `- ${label} — ${href}` : `- ${href}`)
        if (lines.length === LINKS_LIMIT) break
    }
    return `\n\nLinks:\n${lines.length ? lines.join('\n') : 'none'}`
}

// `reload: false` reads a tab already showing the page as it is: it has no status of its own to report.
async function readPage(ctx: RunContext, page: Page, { url, screenshotPath, links, timeoutMs, keepConsentBanners }: Visit, { reload = true } = {}): Promise<HostAttempt> {
    let documentStatus: number | undefined
    // Detached once read: a tab reused for every visit to its site would pile one up per visit.
    const onResponse = (response: PageResponse) => {
        if (response.request().resourceType() === 'document' && response.frame() === page.mainFrame()) documentStatus = response.status()
    }
    page.on('response', onResponse)
    // Judged on the page the tab landed on: a redirect is not seen by the browser's route.
    const allowedSites = ctx.agent.config.browserAllowedSites ?? []
    const landedOutside = () => outsideAllowedSites(allowedSites, page.url())
    try {
        // A tab a redirect took outside the list is opened again on its refusal, which interrupts this goto.
        const response = reload
            ? await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch((e: unknown) => {
                  if (landedOutside()) return null
                  throw e
              })
            : null
        const outsideOnArrival = landedOutside()
        if (outsideOnArrival) return refusedVisit(outsideOnArrival)
        const wall = await waitOutBotWall(page, timeoutMs)
        if (!wall) {
            await settle(page)
            if (!(keepConsentBanners ?? ctx.agent.config.browserKeepConsentBanners) && (await acceptCookieBanner(page, timeoutMs))) await settle(page)
        }
        const outsideOnceSettled = landedOutside()
        if (outsideOnceSettled) return refusedVisit(outsideOnceSettled)
        const status = documentStatus ?? response?.status() ?? (reload ? 0 : undefined)
        const body = wall
            ? `Blocked by ${wall.provider} bot protection, so this page cannot be read from here. ${offersTakeover(ctx.agent.config) ? 'If the user can get past it by hand, call request_takeover with this URL; otherwise use another source.' : 'Use another source.'}`
            : (await page.innerText('body')).replace(/\s+\n/g, '\n').trim().slice(0, TEXT_LIMIT)
        const linkList = links && !wall ? await readLinks(page) : ''
        const html = wall ? null : await page.content().catch(() => null)
        const saved = html === null ? null : await savePage(ctx.agent.id, { url, view: 'browser', body: html, ext: 'html', status, finalUrl: page.url() })
        let note = ''
        if (screenshotPath) {
            const target = await resolveInWorkspace(ctx.agent.id, screenshotPath)
            await mkdir(dirname(target), { recursive: true })
            await page.screenshot({ path: target, fullPage: true })
            note = `\n\n[screenshot saved to ${screenshotPath}]`
        }
        const savedLine = saved ? `\nSaved whole: ${saved} (the rendered HTML: read or grep it for anything this text leaves out)` : ''
        const head = status === undefined ? '[already open on your screen]' : `[${status}]`
        return { text: `${head} ${url}${savedLine}\n\n${body}${linkList}${note}`, failed: !!wall || (status !== undefined && isFailureStatus(status)) }
    } finally {
        page.off('response', onResponse)
    }
}

const navigationFailed = (e: unknown): HostAttempt => ({ text: `Navigation failed: ${(e as Error).message}`, failed: true })
const navigationRefused = (e: NonPublicHostError, url: string): HostAttempt => ({
    text: e instanceof EngineAddressError ? `Navigation refused: ${e.message}` : `Navigation refused: ${e.message} (${url}), only http and https URLs on public hosts or on this machine (127.0.0.1, localhost) are accepted, and the files of your workspace through path.`,
    failed: false,
})

const BROWSER_URL_MESSAGE = 'only http and https URLs are accepted; to open a file of your workspace, give its workspace-relative path in path'
const browserUrl = z.string().url().refine(isHttpUrl, { message: BROWSER_URL_MESSAGE })

type NavigateInput = Omit<Visit, 'url'> & { url?: string; path?: string }

// A visit without cookies starts from an empty profile, deleted once read: it never joins the window
// already open on the screen nor touches the agent's own profile. It takes the lock of its own profile,
// not the one a window open on the screen holds for as long as it lives.
async function readInNewBrowser(ctx: RunContext, visit: Visit, allowedSites: readonly string[], { fresh }: { fresh: boolean }): Promise<HostAttempt> {
    const id = ctx.agent.id
    const profileDir = fresh ? browserFreshProfileDir(id) : browserProfileDir(id)
    const dropFreshProfile = () => rm(profileDir, { recursive: true, force: true })
    return withKeyedLock(fresh ? `browser-fresh:${id}` : `browser:${id}`, async (): Promise<HostAttempt> => {
        let context: BrowserContext | undefined
        let screen: DisplayHold | undefined
        try {
            if (fresh) await dropFreshProfile()
            screen = await holdDisplay(id)
            context = await launchContext(profileDir, screen.display, { env: { RERUN_AGENT_ID: id, RERUN_RUN_CLASS: ctx.unattended ? 'background' : 'interactive' } }, { blockHeavyResources: !visit.screenshotPath, agentId: id, allowedSites }, browserRegionOf(ctx.agent.config))
            return await readPage(ctx, context.pages()[0] ?? (await context.newPage()), visit)
        } catch (e) {
            return navigationFailed(e)
        } finally {
            await context?.close().catch(() => {})
            screen?.release()
            await (fresh ? dropFreshProfile() : dropProfileCaches(id))
        }
    })
}

function cookieBehaviour({ browserKeepConsentBanners, browserFreshSession }: RunContext['agent']['config']): string {
    const banners = browserKeepConsentBanners ? 'Cookie banners are left on the page as they are, nothing is accepted for you (keepConsentBanners: false accepts them for one call).' : 'Cookie banners are accepted for you (keepConsentBanners: true leaves them on the page, nothing accepted, e.g. to see a site as a first visitor does).'
    const session = browserFreshSession ? 'Each visit starts without cookies or sign-ins, from a throwaway profile, and leaves your own profile untouched (freshSession: false uses your profile, whose cookies persist between calls). A page a person signed you in to or cleared with request_takeover is only there with freshSession: false.' : 'Cookies persist between your calls (freshSession: true opens one visit without any cookie or sign-in, leaving your profile untouched).'
    return `${banners} ${session}`
}

// Whatever form the path comes in, the address is the file's place in the workspace; one outside it is null.
// A folder ends in a slash, so the styles and images next to its index.html resolve inside it.
async function workspacePreviewUrl(agentId: string, path: string): Promise<string | null> {
    try {
        const resolved = await resolveInWorkspace(agentId, path)
        const file = relative(workspaceDir(agentId), resolved)
        const folder = file && (await stat(resolved).catch(() => null))?.isDirectory() ? '/' : ''
        return `${WORKSPACE_PREVIEW_ORIGIN}/${file.split('/').map(encodeURIComponent).join('/')}${folder}`
    } catch {
        return null
    }
}

const originOf = (url: string): string | null => (URL.canParse(url) ? new URL(url).origin : null)
const withoutHash = (url: string): string => Object.assign(new URL(url), { hash: '' }).href

// The tab stays open and loads everything: it is on the screen the agent and a person look at. A tab
// already on the site is reused rather than doubled: a second WhatsApp Web tab takes the session from
// the first, and reloading the page it already shows starts the app's sync over.
async function readInOpenBrowser(ctx: RunContext, context: BrowserContext, visit: Visit): Promise<HostAttempt> {
    try {
        const tab = context.pages().findLast(page => originOf(page.url()) === originOf(visit.url))
        if (!tab) return await readPage(ctx, await context.newPage(), visit)
        await tab.bringToFront()
        // A file of the workspace is opened again to see what changed in it.
        return await readPage(ctx, tab, visit, { reload: isWorkspacePreview(visit.url) || withoutHash(tab.url()) !== withoutHash(visit.url) })
    } catch (e) {
        return navigationFailed(e)
    }
}

export const MEMORY_FULL_BROWSER = 'No browser opened: the memory of the machine is full. Use web_fetch for this page, or wait for a running command or another browser to finish, then try again.'

export function browserTools(ctx: RunContext): ToolSet {
    const id = ctx.agent.id
    const breaker = ctx.hostBreaker ?? new HostBreaker()
    const allowedSites = ctx.agent.config.browserAllowedSites ?? []
    const onlySites = allowedSites.length ? ` You may only open these sites (their subdomains included): ${allowedSites.join(', ')}.` : ''
    const screenshotNote = runSeesImages(ctx) ? 'then open it with fs_read to look at it' : 'to inspect with vision_analyze'
    return {
        browser_navigate: tool({
            description: `Open a URL in a real Chromium browser, wait for it to render (including JavaScript and bot-protection challenges), and return the visible text, plus the links on the page when you ask for them. ${cookieBehaviour(ctx.agent.config)} Use this instead of web_fetch for pages that need JS to load or that block simple requests. It also opens a web app you run on this machine (http://127.0.0.1:<port>, http://localhost:<port>), to check it works, and an HTML file of your workspace given by path instead of url: it opens privately at ${WORKSPACE_PREVIEW_ORIGIN}/<path> with the styles, fonts and images next to it, without being published. Optionally save a screenshot into your workspace, ${screenshotNote}.${onlySites}`,
            inputSchema: z.object({
                url: browserUrl.optional().describe('The page to open. Give url or path, not both'),
                path: z.string().optional().describe('Workspace-relative path of an HTML file to open privately in your own browser, never published'),
                screenshotPath: z.string().optional().describe('Workspace-relative path to save a full-page PNG screenshot'),
                links: z.boolean().default(false).describe('Also list the links on the page (text and URL), e.g. to open the results of a search'),
                timeoutMs: z.number().int().positive().max(120_000).default(30_000),
                keepConsentBanners: z.boolean().optional().describe('true leaves a cookie banner on the page and accepts nothing, false accepts it; left out, your setting decides'),
                freshSession: z.boolean().optional().describe('true opens this visit without any cookie or sign-in, your own profile untouched; left out, your setting decides'),
            }),
            execute: async ({ url, path, ...rest }: NavigateInput) => {
                if (!url === !path) return 'Give url (a web page) or path (a file of your workspace), one of the two.'
                const target = path ? await workspacePreviewUrl(id, path) : url!
                if (!target) return `Navigation refused: ${path} is not in your workspace.`
                const visit: Visit = { ...rest, url: target }
                const host = isWorkspacePreview(target) ? null : hostOf(target)
                return withHostBreaker(breaker, host ? [host] : [], async (): Promise<HostAttempt> => {
                    try {
                        await assertOpenableUrl(visit.url)
                    } catch (e) {
                        if (e instanceof NonPublicHostError) return navigationRefused(e, visit.url)
                        throw e
                    }
                    const outside = outsideAllowedSites(allowedSites, visit.url)
                    if (outside) return refusedVisit(outside)
                    const fresh = visit.freshSession ?? ctx.agent.config.browserFreshSession ?? false
                    // Nothing is awaited when there is no window to join, so the lock below is
                    // taken before a session opening right now can take it and be missed.
                    const joining = fresh ? null : joinableBrowser(id)
                    const open = joining && (await joining)
                    if (open) {
                        // Held for the read: a window kept for the next turn could otherwise close under it.
                        const release = holdOpenBrowser(id)
                        try {
                            return await readInOpenBrowser(ctx, open, visit)
                        } finally {
                            release()
                        }
                    }
                    // A new browser on a machine whose memory is full would be the first thing the kernel kills.
                    if (memoryIsFull()) return { text: MEMORY_FULL_BROWSER, failed: null }
                    return readInNewBrowser(ctx, visit, allowedSites, { fresh })
                })
            },
        }),
    }
}
