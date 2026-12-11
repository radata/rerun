import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { vi } from 'vitest'

// browser_navigate: what it reads of a page, the walls it stops at, and what it saves.

const fakes = await vi.hoisted(async () => (await import('./__fixtures__/fake-chromium.js')).createBrowserFakes())
const { pw } = fakes
vi.mock('node:dns/promises', async () => (await import('./__fixtures__/fake-chromium.js')).dnsMock(fakes.dns))
vi.mock('../virtual-display.js', async () => (await import('./__fixtures__/fake-chromium.js')).virtualDisplayMock(fakes.pw))
vi.mock('../../desktop/session.js', async () => (await import('./__fixtures__/fake-chromium.js')).desktopSessionMock(fakes.pw))
vi.mock('../../desktop/takeover.js', async () => (await import('./__fixtures__/fake-chromium.js')).takeoverMock(fakes.pw))
vi.mock('patchright', async () => (await import('./__fixtures__/fake-chromium.js')).patchrightMock(fakes.pw))
vi.mock('../../runtime/resources/monitor.js', async () => (await import('./__fixtures__/fake-chromium.js')).monitorMock(fakes.memory))

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-browser-reading-'))
process.env.RERUN_API_KEY = ''
process.env.RERUN_PORT = '3000'

const { beforeEach, describe, expect, it } = await import('vitest')
const { CLOUDFLARE, showing, resetBrowserFakes } = await import('./__fixtures__/fake-chromium.js')
const { agentId, ctxWith, navigate, navigateWhole } = await import('./__fixtures__/browser-calls.js')
const { workspaceDir } = await import('../../config/paths.js')
const { browserRegionOf, launchContext } = await import('./browser.js')

beforeEach(() => resetBrowserFakes(fakes))

describe('browser_navigate', () => {
    // A pinch on a phone during a takeover left a site at 250% in the coworker's profile, and its
    // sign-in button two screens down on every visit after (RER-324).
    describe('page zoom', () => {
        const profileWith = (preferences: string) => {
            const dir = mkdtempSync(resolve(tmpdir(), 'rerun-zoom-'))
            mkdirSync(resolve(dir, 'Default'))
            writeFileSync(resolve(dir, 'Default/Preferences'), preferences)
            return dir
        }
        const preferencesOf = (dir: string) => readFileSync(resolve(dir, 'Default/Preferences'), 'utf8')

        it('opens every site at 100% and keeps the rest of the profile', async () => {
            const dir = profileWith(JSON.stringify({ partition: { per_host_zoom_levels: { x: { 'shop.example.com': { zoom_level: 5.02 } } }, other: 1 }, profile: { name: 'Coworker' } }))

            await launchContext(dir, ':9', { viewport: null })

            expect(JSON.parse(preferencesOf(dir))).toEqual({ partition: { other: 1 }, profile: { name: 'Coworker' } })
            expect(pw.launches.at(-1)?.dir).toBe(dir)
        })

        it('leaves a profile without a zoom untouched', async () => {
            const preferences = '{"partition": {"other": 1}}'
            const dir = profileWith(preferences)

            await launchContext(dir, ':9', { viewport: null })

            expect(preferencesOf(dir)).toBe(preferences)
        })

        it('still launches on a new profile or an unreadable one', async () => {
            const fresh = mkdtempSync(resolve(tmpdir(), 'rerun-zoom-'))
            const broken = profileWith('{not json')

            await launchContext(fresh, ':9', { viewport: null })
            await launchContext(broken, ':9', { viewport: null })

            expect(existsSync(resolve(fresh, 'Default/Preferences'))).toBe(false)
            expect(preferencesOf(broken)).toBe('{not json')
            expect(pw.launches.map(launch => launch.dir)).toEqual(expect.arrayContaining([fresh, broken]))
        })
    })

    // A box in Helsinki opened LinkedIn in Finnish for an English speaker: Chromium took the box's
    // language and the site the machine's address (RER-1008).
    describe('language and time zone', () => {
        const optionsOfLastLaunch = () => pw.launches.at(-1)!.options
        const profileWith = (preferences: object) => {
            const dir = mkdtempSync(resolve(tmpdir(), 'rerun-language-'))
            mkdirSync(resolve(dir, 'Default'))
            writeFileSync(resolve(dir, 'Default/Preferences'), JSON.stringify(preferences))
            return dir
        }
        const preferencesOf = (dir: string) => JSON.parse(readFileSync(resolve(dir, 'Default/Preferences'), 'utf8'))

        it('opens sites in the language and time zone of the workspace', async () => {
            await navigate(ctxWith(agentId, { language: 'fr', timezone: 'Europe/Paris' }), { url: 'https://example.com/' })
            expect(optionsOfLastLaunch().env).toMatchObject({ LANGUAGE: 'fr', TZ: 'Europe/Paris' })
            expect((optionsOfLastLaunch().env as Record<string, string | undefined>).LANG).toBe(process.env.LANG)
            expect(optionsOfLastLaunch().args).toContain('--lang=fr')
        })

        it('speaks English and keeps the time of the machine when the workspace sets neither', async () => {
            await navigate(ctxWith(), { url: 'https://example.com/' })
            expect(optionsOfLastLaunch().env).toMatchObject({ LANGUAGE: 'en' })
            expect((optionsOfLastLaunch().env as Record<string, string | undefined>).LANG).toBe(process.env.LANG)
            expect((optionsOfLastLaunch().env as Record<string, string | undefined>).TZ).toBe(process.env.TZ)
            expect(optionsOfLastLaunch().args).toContain('--lang=en')
        })

        it('names Simplified Chinese as Chromium does, and falls back to English on a tag it cannot read', () => {
            expect(browserRegionOf({ language: 'zh', timezone: null })).toEqual({ language: 'zh-CN', timeZone: null })
            expect(browserRegionOf({ language: 'zh-TW', timezone: 'Asia/Taipei' })).toEqual({ language: 'zh-TW', timeZone: 'Asia/Taipei' })
            expect(browserRegionOf({ language: 'French', timezone: null })).toEqual({ language: 'en', timeZone: null })
        })

        it('forgets the languages a profile kept from its first launch, and keeps the rest of it', async () => {
            const dir = profileWith({ intl: { accept_languages: 'fi-FI,fi', selected_languages: 'fi-FI,fi', other: 1 }, partition: { per_host_zoom_levels: { x: {} } }, profile: { name: 'Coworker' } })

            await launchContext(dir, ':9', { viewport: null }, {}, { language: 'fr', timeZone: null })

            expect(preferencesOf(dir)).toEqual({ intl: { other: 1 }, partition: {}, profile: { name: 'Coworker' } })
        })

        it('leaves a profile that kept no language as it is', async () => {
            const dir = profileWith({ profile: { name: 'Coworker' } })
            await launchContext(dir, ':9', { viewport: null }, {}, { language: 'en', timeZone: null })
            expect(readFileSync(resolve(dir, 'Default/Preferences'), 'utf8')).toBe(JSON.stringify({ profile: { name: 'Coworker' } }))
        })

        it('lets a new profile take its languages from --lang', async () => {
            const fresh = mkdtempSync(resolve(tmpdir(), 'rerun-language-'))
            await launchContext(fresh, ':9', { viewport: null }, {}, { language: 'de', timeZone: null })
            expect(existsSync(resolve(fresh, 'Default/Preferences'))).toBe(false)
            expect(optionsOfLastLaunch().args).toEqual(['--enable-unsafe-swiftshader', '--lang=de'])
        })
    })

    // A box has no GPU, and a Chromium window no longer falls back to software WebGL on its own: Figma
    // answered "WebGL is unsupported" in the coworker's browser (RER-514).
    describe('WebGL', () => {
        const argsOfLastLaunch = () => pw.launches.at(-1)?.options.args

        it('asks for software WebGL in a browser the coworker reads with', async () => {
            await navigate(ctxWith(), { url: 'https://example.com/' })
            expect(argsOfLastLaunch()).toContain('--enable-unsafe-swiftshader')
        })

        it('keeps it next to the options of the window a person shares', async () => {
            await launchContext('some-profile', ':9', { viewport: null, args: ['--start-maximized'] })
            expect(argsOfLastLaunch()).toEqual(['--enable-unsafe-swiftshader', '--start-maximized'])
        })
    })

    it('caps the text at 50k characters', async () => {
        pw.page.views = showing('z'.repeat(80_000))
        const out = await navigate(ctxWith(), { url: 'https://example.com/' })
        expect(out).toBe(`[200] https://example.com/\n\n${'z'.repeat(50_000)}`)
    })

    it('waits out a challenge and reports the status of the page it lands on', async () => {
        pw.page.status = 403
        pw.page.documentStatuses = [403, 200]
        pw.page.views = [CLOUDFLARE, CLOUDFLARE, { html: '<html></html>', body: 'Job listings' }]
        expect(await navigate(ctxWith(), { url: 'https://jobs.example/' })).toBe('[200] https://jobs.example/\n\nJob listings')
    })

    it('reports a challenge that never clears as a block the breaker counts', async () => {
        pw.page.status = 403
        pw.page.views = [CLOUDFLARE]
        const out = await navigate(ctxWith(), { url: 'https://walled.example/' })
        expect(out).toBe('[403] https://walled.example/\n\nBlocked by Cloudflare bot protection, so this page cannot be read from here. Use another source.\n\n[attempt 1/3 on walled.example failed in this run]')
    })

    it('points at request_takeover when a person can clear the block from the desktop', async () => {
        pw.desktop = true
        pw.page.status = 403
        pw.page.views = [CLOUDFLARE]
        const out = await navigate(ctxWith(), { url: 'https://walled.example/' })
        expect(out).toContain('call request_takeover with this URL')
        expect(out).not.toContain('Use another source.')
    })

    it('does not wait on a block that no amount of time clears', async () => {
        pw.page.status = 403
        pw.page.views = [{ html: '', body: "You've been blocked by network security." }, { html: '', body: 'never reached' }]
        expect(await navigate(ctxWith(), { url: 'https://www.reddit.com/r/startups/' })).toContain('Blocked by Reddit bot protection')
    })

    it('counts a block served with a 200 as a failure too', async () => {
        pw.page.views = [{ html: '<iframe src="https://geo.captcha-delivery.com/captcha/"></iframe>', body: '' }]
        expect(await navigate(ctxWith(), { url: 'https://dd.example/' })).toContain('[attempt 1/3 on dd.example failed in this run]')
    })

    it('does not mistake a long page that embeds a bot vendor for a block', async () => {
        pw.page.views = showing('listing '.repeat(1_000), '<script src="https://js.captcha-delivery.com/tags.js"></script>')
        const out = await navigate(ctxWith(), { url: 'https://ads.example/' })
        expect(out).not.toContain('Blocked by')
        expect(out).not.toContain('failed in this run')
    })


    it('lists the links of the page when asked, once each and only web addresses', async () => {
        pw.page.views = [
            {
                html: '<html></html>',
                body: 'Results',
                links: [
                    { href: 'https://www.tiktok.com/@chenny/photo/766', text: '  How to set up\n your first Meta ad ' },
                    { href: 'https://www.tiktok.com/@chenny/photo/766', text: 'duplicate' },
                    { href: 'javascript:void(0)', text: 'Log in' },
                    { href: 'https://www.tiktok.com/@alex/photo/760', text: '' },
                ],
            },
        ]
        const out = await navigate(ctxWith(), { url: 'https://www.tiktok.com/search/photo?q=ads', links: true })
        expect(out).toBe('[200] https://www.tiktok.com/search/photo?q=ads\n\nResults\n\nLinks:\n- How to set up your first Meta ad — https://www.tiktok.com/@chenny/photo/766\n- https://www.tiktok.com/@alex/photo/760')
    })

    it('caps the links it lists', async () => {
        pw.page.views = [{ html: '<html></html>', body: 'Many', links: Array.from({ length: 400 }, (_, i) => ({ href: `https://example.com/${i}`, text: `Item ${i}` })) }]
        const out = await navigate(ctxWith(), { url: 'https://example.com/', links: true })
        expect(out.split('\n').filter(line => line.startsWith('- '))).toHaveLength(300)
    })

    it('lists no links unless asked, nor behind a bot wall', async () => {
        pw.page.views = [{ html: '<html></html>', body: 'Results', links: [{ href: 'https://example.com/a', text: 'A' }] }]
        expect(await navigate(ctxWith(), { url: 'https://example.com/' })).toBe('[200] https://example.com/\n\nResults')
        pw.page.status = 403
        pw.page.views = [{ ...CLOUDFLARE, links: [{ href: 'https://walled.example/a', text: 'A' }] }]
        expect(await navigate(ctxWith(), { url: 'https://walled.example/', links: true })).not.toContain('Links:')
    })

    it('keeps the rendered HTML in the workspace and says where, right under the status', async () => {
        pw.page.views = showing('Pricing', '<html><body><nav><a href="/compare">Compare</a></nav>Pricing</body></html>')

        const out = await navigateWhole(ctxWith(), { url: 'https://render.example/pricing', timeoutMs: 30_000 })

        expect(out.split('\n').slice(0, 2)).toEqual(['[200] https://render.example/pricing', 'Saved whole: .rerun/pages/render.example/pricing.browser.html (the rendered HTML: read or grep it for anything this text leaves out)'])
        expect(readFileSync(resolve(workspaceDir(agentId), '.rerun/pages/render.example/pricing.browser.html'), 'utf8')).toBe('<html><body><nav><a href="/compare">Compare</a></nav>Pricing</body></html>')
    })

    it('saves no page behind a bot wall', async () => {
        pw.page.views = [CLOUDFLARE]

        const out = await navigateWhole(ctxWith(), { url: 'https://walled.example/', timeoutMs: 1000 })

        expect(out).not.toContain('Saved whole')
    })

    it('saves a full-page screenshot inside the workspace and says where', async () => {
        pw.page.views = showing('hi')
        const out = await navigate(ctxWith(), { url: 'https://example.com/', screenshotPath: 'shots/home.png' })
        const target = resolve(workspaceDir(agentId), 'shots/home.png')
        expect(out).toBe('[200] https://example.com/\n\nhi\n\n[screenshot saved to shots/home.png]')
        expect(pw.screenshots).toEqual([{ path: target, fullPage: true }])
        expect(existsSync(dirname(target))).toBe(true)
    })

    it('refuses a screenshot outside the workspace and still closes the browser', async () => {
        const out = await navigate(ctxWith(), { url: 'https://example.com/', screenshotPath: '../../escape.png' })
        expect(out).toMatch(/^Navigation failed: /)
        expect(pw.screenshots).toHaveLength(0)
        expect(pw.closes).toBe(1)
    })

    it('reports a navigation error and closes the browser even when close fails', async () => {
        pw.page.gotoError = 'net::ERR_NAME_NOT_RESOLVED'
        pw.closeError = true
        expect(await navigate(ctxWith(), { url: 'https://nowhere.example/' })).toBe('Navigation failed: net::ERR_NAME_NOT_RESOLVED\n\n[attempt 1/3 on nowhere.example failed in this run]')
        expect(pw.closes).toBe(1)
    })

    it('reads a page without a response as status 0 and not as a failure', async () => {
        pw.page.status = null
        pw.page.views = showing('cached')
        expect(await navigate(ctxWith(), { url: 'https://example.com/' })).toBe('[0] https://example.com/\n\ncached')
    })
})
