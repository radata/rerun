import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { resolve } from 'node:path'
import { vi } from 'vitest'

process.env.RERUN_DATA_DIR = mkdtempSync(resolve(tmpdir(), 'rerun-release-data-'))

const rootCalls = vi.hoisted(() => [] as Array<{ line: string; input?: string }>)
const rootCommands = vi.hoisted(() => [] as string[][])

vi.mock('./exec.js', async importOriginal => ({
    ...(await importOriginal<typeof import('./exec.js')>()),
    asRoot: (command: string[], input?: string) => {
        rootCalls.push({ line: command.join(' '), input })
        rootCommands.push(command)
    },
}))

const { afterEach, beforeEach, describe, expect, it } = await import('vitest')
const {
    artifactArgs,
    CLI_ENTRY,
    cleanAptCache,
    configFile,
    currentLink,
    defaultLayoutOptions,
    downloadArtifact,
    dropPreviousRelease,
    extractArtifact,
    handBackToOlderRelease,
    installLayout,
    layoutFiles,
    lockReleaseTree,
    moveConfigOutOfDataDir,
    parseArtifactArgs,
    placeRelease,
    previousLink,
    pruneReleases,
    requireFreeSpace,
    ROLLBACK_WINDOW_SECONDS,
    rollbackRelease,
    ROOT_CACHE_DIRS,
    ROOT_OWNED_RELEASE_MARKER,
    runCliAsRoot,
    sweepLegacyCheckout,
    sweepRootCaches,
    switchCurrent,
    trimRootFilesystem,
    verifyRelease,
} = await import('./release.js')

const SHA = 'a'.repeat(64)
const COMMIT = 'abc1234def5678abc1234def5678abc1234def56'
const ARTIFACT = { url: 'https://releases.example/engine.tar.gz', sha256: SHA, commit: COMMIT }

const scratch: string[] = []

function root(): string {
    const dir = mkdtempSync(resolve(tmpdir(), 'rerun-release-'))
    scratch.push(dir)
    return dir
}

function release(dir: string, commit: string, info: Record<string, unknown> | null = { commit }): string {
    const path = resolve(dir, 'releases', commit)
    mkdirSync(resolve(path, 'dist', 'cli'), { recursive: true })
    writeFileSync(resolve(path, 'dist', 'cli', 'bin.js'), '')
    if (info) writeFileSync(resolve(path, 'build-info.json'), JSON.stringify(info))
    return path
}

const link = (path: string): string | null => (existsSync(path) ? readlinkSync(path) : null)

beforeEach(() => {
    rootCalls.length = 0
    rootCommands.length = 0
})

afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
})

describe('parseArtifactArgs', () => {
    it('is null when no artifact flag is given', () => {
        expect(parseArtifactArgs([])).toBeNull()
        expect(parseArtifactArgs(['--no-restart'])).toBeNull()
    })

    it('reads the four flags in any order', () => {
        expect(parseArtifactArgs(['--commit', COMMIT, '--bytes', '1024', '--artifact', ARTIFACT.url, '--sha256', SHA])).toEqual({ ...ARTIFACT, bytes: 1024 })
        expect(parseArtifactArgs(artifactArgs({ ...ARTIFACT, bytes: 7 }))).toEqual({ ...ARTIFACT, bytes: 7 })
        expect(parseArtifactArgs(artifactArgs(ARTIFACT))).toEqual({ ...ARTIFACT, bytes: undefined })
    })

    it('refuses a partial or malformed artifact', () => {
        expect(() => parseArtifactArgs(['--artifact', ARTIFACT.url])).toThrow('go together')
        expect(() => parseArtifactArgs(['--artifact', 'ftp://x', '--sha256', SHA, '--commit', COMMIT])).toThrow('http(s) URL')
        expect(() => parseArtifactArgs(['--artifact', ARTIFACT.url, '--sha256', 'abc', '--commit', COMMIT])).toThrow('64 hex')
        expect(() => parseArtifactArgs(['--artifact', ARTIFACT.url, '--sha256', SHA, '--commit', 'v1.2'])).toThrow('commit hash')
        expect(() => parseArtifactArgs([...artifactArgs(ARTIFACT), '--bytes', '-3'])).toThrow('positive integer')
    })
})

describe('requireFreeSpace', () => {
    it('passes for a small artifact and refuses one the disk cannot hold three times over', () => {
        const dir = root()
        expect(() => requireFreeSpace(dir, 1)).not.toThrow()
        expect(() => requireFreeSpace(dir, Number.MAX_SAFE_INTEGER / 4)).toThrow('not enough free space')
    })
})

describe('downloadArtifact', () => {
    const body = Buffer.from('engine tarball bytes')
    const digest = createHash('sha256').update(body).digest('hex')
    const fetchOk = () => Promise.resolve(new Response(body, { status: 200 }))

    it('streams to disk and checks the hash', async () => {
        const dest = resolve(root(), 'engine.tar.gz')
        expect(await downloadArtifact(ARTIFACT.url, dest, digest, fetchOk as typeof fetch)).toBe(body.length)
        expect(readFileSync(dest)).toEqual(body)
    })

    it('leaves nothing behind on a checksum mismatch', async () => {
        const dest = resolve(root(), 'engine.tar.gz')
        await expect(downloadArtifact(ARTIFACT.url, dest, SHA, fetchOk as typeof fetch)).rejects.toThrow('checksum mismatch')
        expect(existsSync(dest)).toBe(false)
    })

    it('fails on an HTTP error', async () => {
        const dest = resolve(root(), 'engine.tar.gz')
        const fetch403 = () => Promise.resolve(new Response('denied', { status: 403 }))
        await expect(downloadArtifact(ARTIFACT.url, dest, SHA, fetch403 as typeof fetch)).rejects.toThrow('HTTP 403')
    })
})

describe('extractArtifact and verifyRelease', () => {
    function tarball(dir: string, info: Record<string, unknown>): string {
        const src = resolve(dir, 'src')
        mkdirSync(resolve(src, 'dist', 'cli'), { recursive: true })
        writeFileSync(resolve(src, 'dist', 'cli', 'bin.js'), 'console.log(1)')
        writeFileSync(resolve(src, 'build-info.json'), JSON.stringify(info))
        const archive = resolve(dir, 'engine.tar.gz')
        execFileSync('tar', ['-czf', archive, '-C', src, '.'])
        return archive
    }

    it('unpacks a real tarball and accepts a release that matches', () => {
        const dir = root()
        const archive = tarball(dir, { commit: COMMIT, platform: process.platform, arch: process.arch })
        const out = resolve(dir, 'out')
        mkdirSync(out)
        extractArtifact(archive, out)
        expect(readFileSync(resolve(out, 'dist', 'cli', 'bin.js'), 'utf8')).toBe('console.log(1)')
        expect(() => verifyRelease(out, ARTIFACT)).not.toThrow()
        expect(() => verifyRelease(out, { ...ARTIFACT, commit: COMMIT.slice(0, 7) })).not.toThrow()
    })

    it('refuses a release built for another commit, platform or machine, or without its files', () => {
        const dir = root()
        expect(() => verifyRelease(release(dir, 'a', null), ARTIFACT)).toThrow('no build-info.json')
        expect(() => verifyRelease(release(dir, 'b', { commit: 'ffffff0' }), ARTIFACT)).toThrow('expected ' + COMMIT)
        expect(() => verifyRelease(release(dir, 'c', { commit: COMMIT, platform: 'win32' }), ARTIFACT)).toThrow('built for win32')
        expect(() => verifyRelease(release(dir, 'd', { commit: COMMIT, arch: 's390x' }), ARTIFACT)).toThrow('built for s390x')
        const noBin = release(dir, 'e', { commit: COMMIT })
        rmSync(resolve(noBin, 'dist'), { recursive: true })
        expect(() => verifyRelease(noBin, ARTIFACT)).toThrow('no dist/cli/bin.js')
    })
})

describe('placeRelease', () => {
    function artifactFor(dir: string): { archive: string; artifact: typeof ARTIFACT } {
        const src = resolve(dir, 'src')
        mkdirSync(resolve(src, 'dist', 'cli'), { recursive: true })
        writeFileSync(resolve(src, 'dist', 'cli', 'bin.js'), 'console.log(1)')
        writeFileSync(resolve(src, 'build-info.json'), JSON.stringify({ commit: COMMIT }))
        const archive = resolve(dir, 'engine.tar.gz')
        execFileSync('tar', ['-czf', archive, '-C', src, '.'])
        return { archive, artifact: { ...ARTIFACT, sha256: createHash('sha256').update(readFileSync(archive)).digest('hex') } }
    }

    it('hashes the download again, unpacks it and moves it under releases/', async () => {
        const dir = root()
        const { archive, artifact } = artifactFor(dir)
        expect(await placeRelease(dir, archive, artifact)).toBe('placed')
        expect(readFileSync(resolve(dir, 'releases', COMMIT, 'dist', 'cli', 'bin.js'), 'utf8')).toBe('console.log(1)')
        expect(readdirSync(resolve(dir, 'releases'))).toEqual([COMMIT])
        expect(await placeRelease(dir, archive, artifact)).toBe('already-on-disk')
    })

    it('places nothing from a tarball swapped after the download', async () => {
        const dir = root()
        const { archive, artifact } = artifactFor(dir)
        writeFileSync(archive, 'something else')
        await expect(placeRelease(dir, archive, artifact)).rejects.toThrow('checksum mismatch')
        expect(existsSync(resolve(dir, 'releases', COMMIT))).toBe(false)
    })

    it('leaves no half-unpacked folder behind when the release does not match', async () => {
        const dir = root()
        const { archive, artifact } = artifactFor(dir)
        await expect(placeRelease(dir, archive, { ...artifact, commit: 'fffffff' })).rejects.toThrow('expected fffffff')
        expect(readdirSync(resolve(dir, 'releases'))).toEqual([])
    })
})

describe('switchCurrent and rollbackRelease', () => {
    it('points current at the release and keeps the old one as previous, relative to the root', () => {
        const dir = root()
        const first = release(dir, 'aaaaaaa')
        const second = release(dir, 'bbbbbbb')
        expect(switchCurrent(dir, first)).toBeNull()
        expect(link(currentLink(dir))).toBe('releases/aaaaaaa')
        expect(link(previousLink(dir))).toBeNull()

        expect(switchCurrent(dir, second)).toBe(realpathSync(first))
        expect(link(currentLink(dir))).toBe('releases/bbbbbbb')
        expect(link(previousLink(dir))).toBe('releases/aaaaaaa')

        expect(switchCurrent(dir, second)).toBe(realpathSync(second))
        expect(link(previousLink(dir))).toBe('releases/aaaaaaa')
    })

    it('swaps current and previous on rollback, and refuses without a previous release', () => {
        const dir = root()
        expect(() => rollbackRelease(dir)).toThrow('no previous release')
        const first = release(dir, 'aaaaaaa')
        const second = release(dir, 'bbbbbbb')
        switchCurrent(dir, first)
        switchCurrent(dir, second)
        expect(rollbackRelease(dir)).toBe(realpathSync(first))
        expect(link(currentLink(dir))).toBe('releases/aaaaaaa')
        expect(link(previousLink(dir))).toBe('releases/bbbbbbb')
    })

    it('refuses to roll back onto the release already serving', () => {
        const dir = root()
        const first = release(dir, 'aaaaaaa')
        switchCurrent(dir, first)
        symlinkSync('releases/aaaaaaa', previousLink(dir))
        expect(() => rollbackRelease(dir)).toThrow('already on the previous release')
    })
})

describe('pruneReleases', () => {
    it('keeps current and previous, drops the rest and stale downloads only', () => {
        const dir = root()
        const first = release(dir, 'aaaaaaa')
        const second = release(dir, 'bbbbbbb')
        release(dir, 'ccccccc')
        switchCurrent(dir, first)
        switchCurrent(dir, second)
        const fresh = resolve(dir, 'releases', '.tmp-ddddddd')
        const stale = resolve(dir, 'releases', '.tmp-eeeeeee')
        mkdirSync(fresh)
        mkdirSync(stale)
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000)
        utimesSync(stale, twoHoursAgo, twoHoursAgo)

        expect(pruneReleases(dir).sort()).toEqual(['.tmp-eeeeeee', 'ccccccc'])
        expect(readdirSync(resolve(dir, 'releases')).sort()).toEqual(['.tmp-ddddddd', 'aaaaaaa', 'bbbbbbb'])
    })

    it('does nothing without a releases folder', () => {
        expect(pruneReleases(root())).toEqual([])
    })
})

describe('dropPreviousRelease', () => {
    it('removes previous and its folder, keeps current and a download in progress', () => {
        const dir = root()
        const first = release(dir, 'aaaaaaa')
        const second = release(dir, 'bbbbbbb')
        switchCurrent(dir, first)
        switchCurrent(dir, second)
        mkdirSync(resolve(dir, 'releases', '.tmp-ccccccc'))

        expect(dropPreviousRelease(dir)).toEqual(['aaaaaaa'])
        expect(link(previousLink(dir))).toBeNull()
        expect(link(currentLink(dir))).toBe('releases/bbbbbbb')
        expect(readdirSync(resolve(dir, 'releases')).sort()).toEqual(['.tmp-ccccccc', 'bbbbbbb'])
        expect(() => rollbackRelease(dir)).toThrow('no previous release')
    })

    it('removes a previous link left dangling, and does nothing on a box without one', () => {
        const dir = root()
        switchCurrent(dir, release(dir, 'aaaaaaa'))
        symlinkSync('releases/gone', previousLink(dir))
        expect(dropPreviousRelease(dir)).toEqual([])
        expect(() => readlinkSync(previousLink(dir))).toThrow()
        expect(dropPreviousRelease(dir)).toEqual([])
    })
})

describe('sweepLegacyCheckout', () => {
    it('removes the checkout and the caches around the release layout', () => {
        const dir = root()
        const home = root()
        for (const name of ['pnpm-workspace.yaml', 'package.json']) writeFileSync(resolve(dir, name), '')
        mkdirSync(resolve(dir, '.git'))
        writeFileSync(resolve(dir, '.git', 'config'), 'url = https://x-access-token:secret@github.com/org/repo.git')
        mkdirSync(resolve(dir, 'apps', 'engine', 'node_modules'), { recursive: true })
        release(dir, 'aaaaaaa')
        switchCurrent(dir, resolve(dir, 'releases', 'aaaaaaa'))
        mkdirSync(resolve(home, '.local', 'share', 'pnpm', 'store', 'v3'), { recursive: true })
        mkdirSync(resolve(home, '.cache', 'node', 'corepack'), { recursive: true })
        writeFileSync(resolve(dir, 'reserve'), '')

        const removed = sweepLegacyCheckout(dir, home)
        expect(removed).toEqual(expect.arrayContaining([resolve(dir, '.git'), resolve(dir, 'apps'), resolve(dir, 'pnpm-workspace.yaml'), resolve(home, '.local', 'share', 'pnpm', 'store'), resolve(home, '.cache', 'node', 'corepack')]))
        // RER-979: the engine can no longer create the reserve in a folder that belongs to root.
        expect(readdirSync(dir).sort()).toEqual(['current', 'releases', 'reserve'])
        expect(existsSync(resolve(home, '.local', 'share', 'pnpm'))).toBe(true)
        expect(existsSync(resolve(home, '.local', 'share', 'pnpm', 'store'))).toBe(false)
    })

    it('leaves a root that was never a checkout alone', () => {
        const dir = root()
        release(dir, 'aaaaaaa')
        writeFileSync(resolve(dir, 'notes.txt'), '')
        expect(sweepLegacyCheckout(dir, root())).toEqual([])
        expect(existsSync(resolve(dir, 'notes.txt'))).toBe(true)
    })
})

describe('sweepRootCaches', () => {
    it('removes root-owned caches in one rm, without looking for them first', () => {
        rootCalls.length = 0
        expect(sweepRootCaches(['/root/.npm', '/root/.cache'])).toEqual(['/root/.npm', '/root/.cache'])
        expect(rootCalls).toEqual([{ line: 'rm -rf /root/.npm /root/.cache', input: undefined }])
    })

    it('targets the pnpm store, the npm cache and the corepack cache of root by default', () => {
        rootCalls.length = 0
        sweepRootCaches()
        expect(rootCalls[0]?.line).toBe('rm -rf /root/.local/share/pnpm /root/.npm /root/.cache/node')
    })

    it('leaves the rest of /root/.cache alone: a service running as root keeps its Chromium there', () => {
        expect(ROOT_CACHE_DIRS).not.toContain('/root/.cache')
    })
})

describe('cleanAptCache', () => {
    it('lets apt drop its downloaded packages, as root', () => {
        rootCalls.length = 0
        cleanAptCache()
        expect(rootCalls).toEqual([{ line: 'apt-get clean', input: undefined }])
    })
})

describe('trimRootFilesystem', () => {
    it('discards the freed blocks of / as root', () => {
        rootCalls.length = 0
        trimRootFilesystem()
        expect(rootCalls).toEqual([{ line: 'fstrim --quiet-unsupported /', input: undefined }])
    })
})

describe('defaultLayoutOptions', () => {
    it('names the account it runs as, unless the installer says which account the service runs under', () => {
        vi.stubEnv('RERUN_SERVICE_USER', undefined)
        vi.stubEnv('RERUN_SERVICE', undefined)
        expect(defaultLayoutOptions()).toMatchObject({ service: 'rerun', user: userInfo().username, node: process.execPath, config: '/etc/rerun/config.env' })
        vi.stubEnv('RERUN_SERVICE_USER', 'rerun')
        vi.stubEnv('RERUN_SERVICE', 'rerun-staging')
        expect(defaultLayoutOptions()).toMatchObject({ service: 'rerun-staging', user: 'rerun', config: '/etc/rerun-staging/config.env' })
        vi.unstubAllEnvs()
    })
})

describe('layoutFiles and installLayout', () => {
    const options = { service: 'rerun', user: 'rerun', config: configFile('rerun'), node: '/usr/bin/node' }

    it('points the launcher and the unit at current, and arms a one-shot rollback', () => {
        const files = layoutFiles('/opt/rerun', options)
        expect(files.map(file => file.path)).toEqual(['/usr/local/bin/rerun', '/usr/local/bin/rerun-rollback', '/etc/systemd/system/rerun.service', '/etc/systemd/system/rerun-rollback.service'])
        const [launcher, rollback, unit, rollbackUnit] = files
        expect(launcher.content).toBe('#!/bin/sh\nexec "/usr/bin/node" "/opt/rerun/current/dist/cli/bin.js" "$@"\n')
        expect(launcher.mode).toBe('755')
        expect(unit.content).toContain('WorkingDirectory=/opt/rerun/current\n')
        expect(unit.content).toContain('ExecStart=/usr/bin/node /opt/rerun/current/dist/cli/bin.js run\n')
        expect(unit.content).toContain('EnvironmentFile=-/etc/rerun/config.env\n')
        expect(unit.content).toContain('Environment=TMPDIR=/tmp\n')
        expect(unit.content).toContain('User=rerun\n')
        expect(unit.content).toContain('OnFailure=rerun-rollback.service\n')
        expect(unit.content).toContain('StartLimitBurst=5\n')
        expect(unit.content).toContain('OOMPolicy=continue\n')
        expect(unit.content).toContain('Delegate=cpu memory pids\nDelegateSubgroup=engine\n')
        expect(unit.content).toContain('RestartMode=direct\n')
        expect(unit.content).toContain('RuntimeDirectory=rerun\nRuntimeDirectoryMode=0700\n')
        expect(rollback.content).toContain('ROOT="/opt/rerun"')
        expect(rollback.content).toContain('rm -f "$ROOT/previous"')
        expect(rollback.content).toContain('systemctl start "$SERVICE"')
        expect(rollbackUnit.content).toContain('ExecStart=/usr/local/bin/rerun-rollback\n')
    })

    function rootOwnedRelease(dir: string, commit: string): string {
        const path = release(dir, commit)
        mkdirSync(resolve(path, ROOT_OWNED_RELEASE_MARKER, '..'), { recursive: true })
        writeFileSync(resolve(path, ROOT_OWNED_RELEASE_MARKER), '')
        return path
    }

    function runRollback(
        result?: string,
        previous: 'good' | 'none' | 'same' = 'good',
        goodPredatesRootLayout = false,
    ): { current: string | null; previous: string | null; commands: string[] } {
        const dir = root()
        if (goodPredatesRootLayout) release(dir, 'good')
        else rootOwnedRelease(dir, 'good')
        rootOwnedRelease(dir, 'new')
        symlinkSync('releases/new', currentLink(dir))
        if (previous !== 'none') symlinkSync(previous === 'same' ? 'releases/new' : 'releases/good', previousLink(dir))
        const bin = resolve(dir, 'bin')
        const log = resolve(dir, 'commands.log')
        mkdirSync(bin)
        for (const command of ['systemctl', 'systemd-run', 'chown']) writeFileSync(resolve(bin, command), `#!/bin/sh\necho "${command} $*" >> "${log}"\n`, { mode: 0o755 })
        const script = layoutFiles(dir, options)[1].content
        execFileSync('sh', ['-c', script], { env: { PATH: `${bin}:${process.env.PATH}`, MONITOR_SERVICE_RESULT: result }, stdio: 'ignore' })
        const commands = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
        return { current: link(currentLink(dir)), previous: link(previousLink(dir)), commands: commands.map(line => line.replace(dir, '<root>')) }
    }

    const revive = `systemd-run --on-active=${ROLLBACK_WINDOW_SECONDS} --collect --unit=rerun-revive --timer-property=PartOf=rerun.service sh -c systemctl reset-failed "$1"; systemctl start "$1" sh rerun`

    it('keeps the release and leaves the engine stopped when a stop took too long', () => {
        expect(runRollback('timeout')).toEqual({ current: 'releases/new', previous: 'releases/good', commands: [] })
        expect(runRollback('timeout', 'none')).toEqual({ current: 'releases/new', previous: null, commands: [] })
    })

    it.skipIf(process.platform !== 'linux')('puts the previous release back once when the engine keeps crashing', () => {
        expect(runRollback('exit-code')).toEqual({ current: 'releases/good', previous: null, commands: ['systemctl reset-failed rerun', 'systemctl start rerun'] })
    })

    // RER-979: a release from before the root-owned layout writes its folders as the service user.
    it.skipIf(process.platform !== 'linux')('gives the tree back to the service user when the release it goes back to predates the root-owned layout', () => {
        expect(runRollback('exit-code', 'good', true)).toEqual({
            current: 'releases/good',
            previous: null,
            commands: ['chown -R rerun <root>', 'systemctl reset-failed rerun', 'systemctl start rerun'],
        })
    })

    it.skipIf(process.platform !== 'linux')('puts the previous release back on a systemd that does not say why it stopped', () => {
        expect(runRollback()).toEqual({ current: 'releases/good', previous: null, commands: ['systemctl reset-failed rerun', 'systemctl start rerun'] })
    })

    it.skipIf(process.platform !== 'linux')('starts the same release again after the window when there is nothing to go back to', () => {
        expect(runRollback('exit-code', 'none')).toEqual({ current: 'releases/new', previous: null, commands: [revive] })
        expect(runRollback('resources', 'same')).toEqual({ current: 'releases/new', previous: 'releases/new', commands: [revive] })
    })

    it('names the service everywhere when it is not the default', () => {
        const files = layoutFiles('/srv/rerun', { ...options, service: 'rerun-staging' })
        expect(files.map(file => file.path)).toEqual(['/usr/local/bin/rerun', '/usr/local/bin/rerun-rollback', '/etc/systemd/system/rerun-staging.service', '/etc/systemd/system/rerun-staging-rollback.service'])
        expect(files[2].content).toContain('OnFailure=rerun-staging-rollback.service')
        expect(files[1].content).toContain('SERVICE="rerun-staging"')
    })

    it('writes every file through root and reloads systemd', () => {
        expect(installLayout('/opt/rerun', options)).toEqual(['/usr/local/bin/rerun', '/usr/local/bin/rerun-rollback', '/etc/systemd/system/rerun.service', '/etc/systemd/system/rerun-rollback.service'])
        expect(rootCalls.map(call => call.line)).toEqual([
            'sh -c cat > "$1" && chmod "$2" "$1" sh /usr/local/bin/rerun 755',
            'sh -c cat > "$1" && chmod "$2" "$1" sh /usr/local/bin/rerun-rollback 755',
            'sh -c cat > "$1" && chmod "$2" "$1" sh /etc/systemd/system/rerun.service 644',
            'sh -c cat > "$1" && chmod "$2" "$1" sh /etc/systemd/system/rerun-rollback.service 644',
            'systemctl daemon-reload',
        ])
        expect(rootCalls[2].input).toContain('ExecStart=/usr/bin/node /opt/rerun/current/dist/cli/bin.js run')
    })

    it('touches nothing when every file already has its content', () => {
        const files = layoutFiles('/opt/rerun', options)
        const existing = (path: string): string | null => files.find(file => file.path === path)?.content ?? null
        expect(installLayout('/opt/rerun', options, existing)).toEqual([])
        expect(rootCalls).toEqual([])
    })

    it('rewrites only the file that drifted', () => {
        const files = layoutFiles('/opt/rerun', options)
        const existing = (path: string): string | null => (path === '/usr/local/bin/rerun' ? '#!/bin/sh\nexec node /opt/rerun/apps/engine/dist/cli/bin.js "$@"\n' : files.find(file => file.path === path)?.content ?? null)
        expect(installLayout('/opt/rerun', options, existing)).toEqual(['/usr/local/bin/rerun'])
        expect(rootCalls.map(call => call.line)).toEqual(['sh -c cat > "$1" && chmod "$2" "$1" sh /usr/local/bin/rerun 755', 'systemctl daemon-reload'])
    })
})

describe('runCliAsRoot', () => {
    it('runs this release CLI again through root, with the variables sudo would drop', () => {
        runCliAsRoot(['release', 'prune'], { RERUN_DATA_DIR: '/home/rerun/rerun', RERUN_SERVICE_USER: 'rerun' })
        expect(rootCalls.map(call => call.line)).toEqual([`env RERUN_DATA_DIR=/home/rerun/rerun RERUN_SERVICE_USER=rerun ${process.execPath} ${CLI_ENTRY} release prune`])
    })
})

// The two scripts run for real, with `chown`, `chmod` and `id` written to a log instead: a test
// is not root, and what matters is which file gets which owner.
function runAsRootScript(command: string[], log: string): string[] {
    const bin = resolve(log, '..', 'bin')
    mkdirSync(bin, { recursive: true })
    for (const name of ['chown', 'chmod']) writeFileSync(resolve(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 })
    writeFileSync(resolve(bin, 'id'), '#!/bin/sh\necho rerun\n', { mode: 0o755 })
    const [shell, ...args] = command
    execFileSync(shell!, args, { env: { PATH: `${bin}:${process.env.PATH}` }, stdio: 'ignore' })
    return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
}

describe('moveConfigOutOfDataDir', () => {
    function box(): { dir: string; legacy: string; config: string; log: string } {
        const dir = root()
        mkdirSync(resolve(dir, 'home', 'rerun'), { recursive: true })
        return { dir, legacy: resolve(dir, 'home', 'rerun', 'config.env'), config: resolve(dir, 'etc', 'rerun', 'config.env'), log: resolve(dir, 'root.log') }
    }

    it('moves the config out of the data-dir, owned by root and readable by the service group, and leaves a link behind', () => {
        const { legacy, config, log } = box()
        writeFileSync(legacy, 'RERUN_API_KEY=k\nRERUN_HOST=0.0.0.0\n')
        moveConfigOutOfDataDir(legacy, config, 'rerun')
        expect(runAsRootScript(rootCommands[0]!, log)).toEqual([`chown root:rerun ${config}`, `chmod 640 ${config}`])
        expect(readFileSync(config, 'utf8')).toBe('RERUN_API_KEY=k\nRERUN_HOST=0.0.0.0\n')
        expect(readlinkSync(legacy)).toBe(config)
    })

    it('keeps the moved config when an older script copied one back into the data-dir', () => {
        const { legacy, config, log } = box()
        mkdirSync(resolve(config, '..'), { recursive: true })
        writeFileSync(config, 'RERUN_API_KEY=current\n')
        writeFileSync(legacy, 'RERUN_API_KEY=stale\n')
        moveConfigOutOfDataDir(legacy, config, 'rerun')
        runAsRootScript(rootCommands[0]!, log)
        expect(readFileSync(config, 'utf8')).toBe('RERUN_API_KEY=current\n')
        expect(readlinkSync(legacy)).toBe(config)
    })

    it('touches nothing on a machine without a config', () => {
        const { legacy, config, log } = box()
        moveConfigOutOfDataDir(legacy, config, 'rerun')
        expect(runAsRootScript(rootCommands[0]!, log)).toEqual([])
        expect(existsSync(config)).toBe(false)
        expect(existsSync(legacy)).toBe(false)
    })
})

describe('lockReleaseTree', () => {
    it('gives every release to root and only the reserve to the service user', () => {
        const dir = root()
        const kept = release(dir, 'aaaaaaa')
        symlinkSync('releases/aaaaaaa', currentLink(dir))
        writeFileSync(resolve(kept, 'shared.js'), '')
        chmodSync(resolve(kept, 'shared.js'), 0o666)
        lockReleaseTree(dir, 'rerun')
        const log = runAsRootScript(rootCommands[0]!, resolve(dir, 'root.log'))
        const chowned = log.filter(line => line.startsWith('chown -h root:root ')).flatMap(line => line.slice('chown -h root:root '.length).split(' '))
        expect(chowned).toEqual(expect.arrayContaining([currentLink(dir), resolve(dir, 'releases'), resolve(kept, 'dist', 'cli', 'bin.js'), resolve(kept, 'build-info.json')]))
        expect(chowned).not.toContain(resolve(dir, 'reserve'))
        expect(log).toContain(`chmod go-w ${resolve(kept, 'shared.js')}`)
        expect(log.slice(-2)).toEqual([`chown rerun ${resolve(dir, 'reserve')}`, `chmod 600 ${resolve(dir, 'reserve')}`])
        expect(existsSync(resolve(dir, 'reserve'))).toBe(true)
    })

    it('leaves alone a data-dir an install put under the root', () => {
        const dir = root()
        const kept = release(dir, 'aaaaaaa')
        const data = resolve(dir, 'data')
        mkdirSync(resolve(data, 'agents'), { recursive: true })
        writeFileSync(resolve(data, 'rerun.db'), '')
        lockReleaseTree(dir, 'rerun', data)
        const log = runAsRootScript(rootCommands[0]!, resolve(dir, 'root.log'))
        const touched = log.filter(line => !line.startsWith('chown rerun ') && !line.startsWith('chmod 600 ')).join('\n')
        expect(touched).toContain(resolve(kept, 'dist', 'cli', 'bin.js'))
        expect(touched).not.toContain(data)
    })

    it('refuses a folder that holds no releases', () => {
        expect(() => lockReleaseTree(root(), 'rerun')).toThrow('holds no releases/')
        expect(rootCalls).toEqual([])
    })
})

describe('handBackToOlderRelease', () => {
    it('gives the tree to the service user when current is a release from before the root-owned layout', () => {
        const dir = root()
        release(dir, 'aaaaaaa')
        symlinkSync('releases/aaaaaaa', currentLink(dir))
        expect(handBackToOlderRelease(dir, 'rerun')).toBe(true)
        expect(rootCalls.map(call => call.line)).toEqual([`chown -R rerun ${dir}`])
    })

    it('keeps it with root when current carries the root-owned layout', () => {
        const dir = root()
        const kept = release(dir, 'bbbbbbb')
        mkdirSync(resolve(kept, ROOT_OWNED_RELEASE_MARKER, '..'), { recursive: true })
        writeFileSync(resolve(kept, ROOT_OWNED_RELEASE_MARKER), '')
        symlinkSync('releases/bbbbbbb', currentLink(dir))
        expect(handBackToOlderRelease(dir, 'rerun')).toBe(false)
        expect(rootCalls).toEqual([])
    })
})
