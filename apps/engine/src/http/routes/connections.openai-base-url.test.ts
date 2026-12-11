import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-cx-openai-url-'))

const { afterAll, beforeAll, describe, expect, it } = await import('vitest')
const { createServer } = await import('node:http')
const { readFile } = await import('node:fs/promises')
const { connectionRoutes } = await import('./connections.js')
const { connectionConfigPath } = await import('../../config/paths.js')

const NOT_REGIONAL = JSON.stringify({ error: { message: 'This endpoint is only accessible by projects with geography restrictions enabled.', type: null, code: null }, status: 401 })

// A regional OpenAI host: the file listing refuses every key but the one of a project that lives there.
let filesAsked = 0
async function regionalHost(regionalKey: string) {
    const server = createServer((req, res) => {
        req.resume()
        req.on('end', () => {
            if (req.url?.startsWith('/v1/files')) filesAsked++
            const regional = req.headers.authorization === `Bearer ${regionalKey}`
            res.writeHead(regional ? 200 : 401, { 'Content-Type': 'application/json' })
            res.end(regional ? '{"object":"list","data":[]}' : NOT_REGIONAL)
        })
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as { port: number }
    return { base: `http://127.0.0.1:${port}/v1`, close: () => new Promise<void>(done => server.close(() => done())) }
}

async function request(method: string, path: string, body: unknown) {
    return connectionRoutes.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

async function createOpenai(key: string): Promise<string> {
    const res = await request('POST', '/', { name: `OpenAI ${key}`, provider: 'openai', models: ['gpt-6.1-terra'], keys: { OPENAI_API_KEY: key } })
    return ((await res.json()) as { id: string }).id
}

async function storedBaseUrl(id: string): Promise<string | undefined> {
    return (JSON.parse(await readFile(connectionConfigPath(id), 'utf8')) as { baseUrl?: string }).baseUrl
}

let host: Awaited<ReturnType<typeof regionalHost>>

beforeAll(async () => {
    host = await regionalHost('sk-proj-eu')
})

afterAll(async () => {
    await host.close()
})

describe('PATCH the regional endpoint of an OpenAI connection', () => {
    it("refuses a host the key's project has no data residency for, and keeps the address it had", async () => {
        const id = await createOpenai('sk-proj-global')

        const res = await request('PATCH', `/${id}`, { baseUrl: host.base })

        expect(res.status).toBe(422)
        expect(await res.json()).toMatchObject({ notRegional: { host: new URL(host.base).host } })
        expect(await storedBaseUrl(id)).toBeUndefined()
    })

    it('keeps a host the key belongs to', async () => {
        const id = await createOpenai('sk-proj-eu')

        const res = await request('PATCH', `/${id}`, { baseUrl: host.base })

        expect(res.status).toBe(200)
        expect(await storedBaseUrl(id)).toBe(host.base)
    })

    it('goes back to api.openai.com without asking anything', async () => {
        const id = await createOpenai('sk-proj-global')
        const before = filesAsked

        const res = await request('PATCH', `/${id}`, { baseUrl: '' })

        expect(res.status).toBe(200)
        expect(filesAsked).toBe(before)
    })
})
