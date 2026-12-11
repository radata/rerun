import { chmodSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '../../lib/logger.js'
import { CLEAN_COOLDOWN_MS, cleanRegenerableCaches, type CleanRunner, diskKeeper, ensureReserve, isDiskFullError, mentionsDiskFull, releaseReserve, RESERVE_BYTES, reservePath } from './disk.js'

const GIB = 1024 ** 3
const MIB = 1024 ** 2
const scratch: string[] = []
const dir = () => {
    const path = mkdtempSync(resolve(tmpdir(), 'rerun-disk-'))
    scratch.push(path)
    return path
}

afterEach(() => {
    for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

function runner(freed: number[] = [0]) {
    let free = 300 * MIB
    const removed: string[] = []
    const calls = { apt: 0 }
    const fake: CleanRunner = {
        remove: async path => {
            removed.push(path)
        },
        aptClean: async () => {
            calls.apt += 1
            free += freed.shift() ?? 0
        },
        freeBytes: () => free,
    }
    return { fake, removed, calls }
}

describe('isDiskFullError', () => {
    it('recognises what SQLite, Node and a command say when the disk is full', () => {
        expect(isDiskFullError(new Error('SQLITE_FULL: database or disk is full'))).toBe(true)
        expect(isDiskFullError(Object.assign(new Error('write failed'), { code: 'ENOSPC' }))).toBe(true)
        expect(mentionsDiskFull("cp: error writing 'big.csv': No space left on device")).toBe(true)
        expect(isDiskFullError(new Error('SQLITE_BUSY: database is locked'))).toBe(false)
    })
})

describe('the reserve', () => {
    it('sits beside the code of a box, never in the data-dir, and nowhere on a checkout or an image', () => {
        expect(reservePath({ kind: 'release', root: '/opt/rerun', packageDir: '/opt/rerun/releases/abc' })).toBe('/opt/rerun/reserve')
        expect(reservePath({ kind: 'monorepo', root: '/src', packageDir: '/src/apps/engine' })).toBeNull()
        expect(reservePath({ kind: 'image', root: '/app', packageDir: '/app' })).toBeNull()
    })

    it('is taken with fallocate once, and given back', async () => {
        const path = resolve(dir(), 'reserve')
        const fallocate = vi.fn(async (_file: string, args: string[]) => {
            writeFileSync(args[2]!, '')
            truncateSync(args[2]!, Number(args[1]))
        })
        expect(await ensureReserve(path, fallocate)).toBe(true)
        expect(fallocate).toHaveBeenCalledWith('fallocate', ['-l', String(RESERVE_BYTES), path])
        expect(statSync(path).size).toBe(RESERVE_BYTES)
        expect(await ensureReserve(path, fallocate)).toBe(false)
        expect(fallocate).toHaveBeenCalledOnce()
        expect(releaseReserve(path)).toBe(true)
        expect(statSync(path).size).toBe(0)
        expect(releaseReserve(path)).toBe(false)
    })

    // RER-979: the reserve sits in a folder that belongs to root, where the engine can empty its own
    // file but not remove it.
    it.skipIf(process.platform === 'win32')('is given back without removing the file, in a folder the engine cannot write', async () => {
        const root = dir()
        const path = resolve(root, 'reserve')
        writeFileSync(path, 'x'.repeat(1024))
        chmodSync(root, 0o555)
        try {
            expect(releaseReserve(path)).toBe(true)
            expect(statSync(path).size).toBe(0)
        } finally {
            chmodSync(root, 0o755)
        }
    })
})

describe('cleanRegenerableCaches', () => {
    it('clears the downloads of pip, npm, yarn and apt when the disk gets tight, what npx and uvx run from and the models only when it is full, never the data-dir', async () => {
        const tight = runner([200 * MIB])
        expect(await cleanRegenerableCaches('tight', tight.fake, '/home/rerun')).toBe(200 * MIB)
        expect(tight.removed).toEqual(['/home/rerun/.cache/pip', '/home/rerun/.npm/_cacache', '/home/rerun/.cache/yarn'])
        expect(tight.calls.apt).toBe(1)

        const full = runner()
        await cleanRegenerableCaches('full', full.fake, '/home/rerun')
        expect(full.removed).toEqual(['/home/rerun/.cache/pip', '/home/rerun/.npm/_cacache', '/home/rerun/.cache/yarn', '/home/rerun/.npm', '/home/rerun/.cache/uv', '/home/rerun/.cache/huggingface/hub', '/home/rerun/.cache/huggingface/datasets', '/home/rerun/.cache/huggingface/xet'])
        expect(full.removed).not.toContain('/home/rerun/.cache/huggingface')
        expect(full.removed.every(path => !path.includes('/rerun/agents'))).toBe(true)
    })

    it('logs an apt clean that fails, with its error, and still measures what the rest freed', async () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never)
        const refused = new Error('dpkg lock held')
        const { fake } = runner()
        fake.aptClean = async () => {
            throw refused
        }

        await expect(cleanRegenerableCaches('tight', fake, '/home/rerun')).resolves.toBe(0)
        expect(warn).toHaveBeenCalledWith({ err: refused }, 'apt cache not cleaned')
        warn.mockRestore()
    })
})

describe('diskKeeper', () => {
    const flush = () => new Promise(resolve => setTimeout(resolve, 0))

    it('gives the reserve back when the disk is full and cleans every cache at once', async () => {
        const reserve = resolve(dir(), 'reserve')
        writeFileSync(reserve, 'x')
        const { fake, removed } = runner([1 * GIB])
        const keeper = diskKeeper({ reserve, runner: fake, roomForReserve: 3 * GIB })
        keeper.onSample('full', 100 * MIB)
        await flush()
        expect(statSync(reserve).size).toBe(0)
        expect(removed).toContain(resolve(process.env.HOME ?? '', '.cache/huggingface/hub'))
        expect(keeper.cleanedMb()).toBe(1024)
    })

    it('cleans a tight disk at most once an hour, but at once when it turns full', async () => {
        let clock = 0
        const { fake, calls } = runner()
        const keeper = diskKeeper({ reserve: null, runner: fake, roomForReserve: 3 * GIB, now: () => clock })
        keeper.onSample('tight', 1.5 * GIB)
        await flush()
        keeper.onSample('tight', 1.5 * GIB)
        await flush()
        expect(calls.apt).toBe(1)
        keeper.onSample('full', 400 * MIB)
        await flush()
        expect(calls.apt).toBe(2)
        clock += CLEAN_COOLDOWN_MS
        keeper.onSample('tight', 1.5 * GIB)
        await flush()
        expect(calls.apt).toBe(3)
        expect(keeper.cleanedMb()).toBe(0)
    })

    it('takes the reserve again only once there is room for it', async () => {
        const reserve = resolve(dir(), 'reserve')
        const keeper = diskKeeper({ reserve, runner: runner().fake, roomForReserve: 3 * GIB })
        keeper.onSample('ok', 2.9 * GIB)
        await flush()
        expect(() => statSync(reserve)).toThrow()
    })
})
