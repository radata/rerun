import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

// An organization's machine: its brand is on disk before anything asks for it, and no hub answers.
process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-imb-'))
mkdirSync(process.env.RERUN_DATA_DIR, { recursive: true })
writeFileSync(resolve(process.env.RERUN_DATA_DIR, 'brand.json'), JSON.stringify({ name: 'Nordlys', whiteLabel: true, supportEmail: null, color: null, iconUrl: null }))

const { beforeAll, describe, expect, it } = await import('vitest')
const { importAgent } = await import('./import.js')
const { agentConfigSchema } = await import('./types.js')
const { migrate } = await import('../db/migrate.js')
const { agentDir } = await import('../config/paths.js')
const { mkdir, readFile, writeFile } = await import('node:fs/promises')
const { createReadStream } = await import('node:fs')
const { Readable } = await import('node:stream')
const { create } = await import('tar')

async function tarballOf(files: Record<string, string>): Promise<string> {
    const scratch = mkdtempSync(resolve(tmpdir(), 'rerun-imbt-'))
    const staging = resolve(scratch, 'payload')
    for (const [path, content] of Object.entries(files)) {
        const target = resolve(staging, path)
        await mkdir(resolve(target, '..'), { recursive: true })
        await writeFile(target, content)
    }
    const tarball = resolve(scratch, 'archive.tar.gz')
    await create({ gzip: true, cwd: staging, file: tarball }, ['.'])
    return tarball
}

beforeAll(async () => {
    await migrate()
})

describe('a Rerun template imported on an organization’s machine', () => {
    it('names the organization in its SOUL and its skills, and keeps what is plumbing', async () => {
        const config = agentConfigSchema.parse({ name: 'scout', setup: { required: false, completedAt: null } })
        const tarball = await tarballOf({
            'config.json': JSON.stringify(config),
            'SOUL.md': 'You find leads for the user inside Rerun. Read the docs with rerun_hub_search_docs.',
            'skills/leads/SKILL.md': '---\nname: Leads\ndescription: Finds leads with Rerun credit\n---\n\nAsk Rerun for a list, then store it in `.rerun/leads.json`.',
        })

        const result = await importAgent({ body: Readable.toWeb(createReadStream(tarball)) as ReadableStream<Uint8Array>, name: 'scout_branded', rerunTexts: true })

        expect(await readFile(resolve(agentDir(result.id), 'SOUL.md'), 'utf8')).toBe('You find leads for the user inside Nordlys. Read the docs with rerun_hub_search_docs.')
        expect(await readFile(resolve(agentDir(result.id), 'skills/leads/SKILL.md'), 'utf8')).toBe('---\nname: Leads\ndescription: Finds leads with Nordlys credit\n---\n\nAsk Nordlys for a list, then store it in `.rerun/leads.json`.')
        expect(result.soul).toContain('inside Nordlys')
    })

    it('leaves a coworker somebody else wrote as it was written', async () => {
        const config = agentConfigSchema.parse({ name: 'planner', setup: { required: false, completedAt: null } })
        const soul = 'Rerun the weekly report every Monday, for the Rerun team.'
        const skill = '---\nname: Report\ndescription: Builds the report\n---\n\nRerun it when the numbers change.'
        const tarball = await tarballOf({ 'config.json': JSON.stringify(config), 'SOUL.md': soul, 'skills/report/SKILL.md': skill })

        const result = await importAgent({ body: Readable.toWeb(createReadStream(tarball)) as ReadableStream<Uint8Array>, name: 'planner_shared' })

        expect(await readFile(resolve(agentDir(result.id), 'SOUL.md'), 'utf8')).toBe(soul)
        expect(await readFile(resolve(agentDir(result.id), 'skills/report/SKILL.md'), 'utf8')).toBe(skill)
    })
})
