// Against a real Chromium on a real X display: skipped unless `RERUN_LIVE=1` and `DISPLAY` are set.
//
//   RERUN_LIVE=1 xvfb-run -a pnpm --filter rerun-engine exec vitest run src/tools/builtin/browser-language.live.test.ts
//
// A box in Helsinki opened LinkedIn in Finnish for an English speaker (RER-1008): what a site reads of
// the language and the time zone, in the page, in a worker and in the request, on one profile whose
// workspace changes language.
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-browser-language-live-'))

const { afterAll, beforeAll, describe, expect, it } = await import('vitest')
const { browserRegionOf, launchContext } = await import('./browser.js')

const LIVE = process.env.RERUN_LIVE === '1' && !!process.env.DISPLAY

describe.skipIf(!LIVE)('the language and time zone of the coworker browser', () => {
    let server: Server
    let origin: string
    let acceptLanguage: string | undefined

    beforeAll(async () => {
        server = createServer((req, res) => {
            acceptLanguage = req.headers['accept-language']
            res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>language</title>')
        })
        await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
        origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    })

    afterAll(() => server.close())

    const readWith = async (profileDir: string, config: { language: string | null; timezone: string | null }) => {
        // The options of the window a coworker and a person share (desktop/takeover.ts).
        const context = await launchContext(profileDir, process.env.DISPLAY!, { viewport: null, args: ['--start-maximized'] }, {}, browserRegionOf(config))
        try {
            const page = context.pages()[0] ?? (await context.newPage())
            await page.goto(`${origin}/`)
            const read = await page.evaluate(async () => {
                const worker = new Worker(URL.createObjectURL(new Blob(['postMessage({ language: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })'])))
                const inWorker = await new Promise(done => (worker.onmessage = event => done(event.data)))
                return { language: navigator.language, languages: [...navigator.languages], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, inWorker }
            })
            return { acceptLanguage, ...read }
        } finally {
            await context.close()
        }
    }

    it('speaks the workspace language, and follows it when it changes on the same profile', async () => {
        const profileDir = mkdtempSync(resolve(tmpdir(), 'rerun-browser-language-profile-'))
        try {
            const french = { language: 'fr', timezone: 'Europe/Paris' }
            const first = await readWith(profileDir, french)
            expect(first).toEqual({
                acceptLanguage: expect.stringMatching(/^fr(-FR)?,/),
                language: expect.stringMatching(/^fr/),
                languages: expect.arrayContaining(['fr']),
                timeZone: 'Europe/Paris',
                inWorker: { language: expect.stringMatching(/^fr/), timeZone: 'Europe/Paris' },
            })
            // The profile now holds what its first launch wrote: a site sees the same browser again.
            expect(await readWith(profileDir, french)).toEqual(first)
            expect(await readWith(profileDir, { language: null, timezone: 'America/New_York' })).toEqual({
                acceptLanguage: expect.stringMatching(/^en-US,en/),
                language: 'en-US',
                languages: ['en-US', 'en'],
                timeZone: 'America/New_York',
                inWorker: { language: 'en-US', timeZone: 'America/New_York' },
            })
        } finally {
            rmSync(profileDir, { recursive: true, force: true })
        }
    }, 90_000)
})
