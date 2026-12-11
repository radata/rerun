import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, statfsSync, symlinkSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { basename, relative, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { dataDir } from '../../config/paths.js'
import { readBuildInfo } from '../../runtime/build-info.js'
import { BUILD_INFO_FILE } from '../../runtime/layout.js'
import { asRoot, run } from './exec.js'

// A prebuilt engine, as the hub names it: where to fetch it, what it must hash to, which commit it is.
export type Artifact = { url: string; sha256: string; commit: string; bytes?: number }

export function parseArtifactArgs(args: string[]): Artifact | null {
    const value = (flag: string): string | undefined => {
        const i = args.indexOf(flag)
        return i >= 0 ? args[i + 1] : undefined
    }
    const url = value('--artifact')
    const sha256 = value('--sha256')
    const commit = value('--commit')
    const bytes = value('--bytes')
    if (url === undefined && sha256 === undefined && commit === undefined) return null
    if (!url || !sha256 || !commit) throw new Error('--artifact, --sha256 and --commit go together')
    if (!/^https?:\/\//.test(url)) throw new Error('--artifact must be an http(s) URL')
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('--sha256 must be 64 hex characters')
    if (!/^[0-9a-f]{7,40}$/.test(commit)) throw new Error('--commit must be a git commit hash')
    const parsedBytes = bytes === undefined ? undefined : Number(bytes)
    if (parsedBytes !== undefined && (!Number.isInteger(parsedBytes) || parsedBytes <= 0)) throw new Error('--bytes must be a positive integer')
    return { url, sha256, commit, bytes: parsedBytes }
}

export function artifactArgs(artifact: Artifact): string[] {
    return ['--artifact', artifact.url, '--sha256', artifact.sha256, '--commit', artifact.commit, ...(artifact.bytes ? ['--bytes', String(artifact.bytes)] : [])]
}

export const releasesDir = (root: string): string => resolve(root, 'releases')
export const releaseDir = (root: string, commit: string): string => resolve(releasesDir(root), commit)
export const currentLink = (root: string): string => resolve(root, 'current')
export const previousLink = (root: string): string => resolve(root, 'previous')
export const releaseBin = (dir: string): string => resolve(dir, 'dist', 'cli', 'bin.js')

const DEFAULT_ARTIFACT_BYTES = 150 * 1024 * 1024
const FREE_SPACE_MARGIN = 1024 ** 3
const toMb = (bytes: number): number => Math.round(bytes / 1024 / 1024)

// The tarball, the tree it unpacks to, and room left for the engine to keep working.
export function requireFreeSpace(dir: string, bytes: number = DEFAULT_ARTIFACT_BYTES): void {
    const stats = statfsSync(dir)
    const available = Number(stats.bavail) * Number(stats.bsize)
    const needed = bytes * 3 + FREE_SPACE_MARGIN
    if (available < needed) throw new Error(`not enough free space in ${dir}: ${toMb(available)} MB available, ${toMb(needed)} MB needed`)
}

const DOWNLOAD_TIMEOUT_MS = 15 * 60_000

// Streams to disk while hashing, so a 100 MB artifact never sits in memory; a wrong checksum leaves nothing behind.
export async function downloadArtifact(url: string, dest: string, sha256: string, fetchImpl: typeof fetch = fetch): Promise<number> {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    if (!res.ok || !res.body) throw new Error(`artifact download failed: HTTP ${res.status}`)
    const hash = createHash('sha256')
    let bytes = 0
    const tap = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
            hash.update(chunk)
            bytes += chunk.length
            callback(null, chunk)
        },
    })
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), tap, createWriteStream(dest))
    const digest = hash.digest('hex')
    if (digest !== sha256) {
        rmSync(dest, { force: true })
        throw new Error(`artifact checksum mismatch: expected ${sha256}, got ${digest}`)
    }
    return bytes
}

async function fileSha256(path: string): Promise<string> {
    const hash = createHash('sha256')
    await pipeline(createReadStream(path), hash)
    return hash.digest('hex')
}

// GNU tar: present on every Debian, and the archive is built by the same tar.
export function extractArtifact(tarball: string, dir: string): void {
    run('tar', ['-xzf', tarball, '-C', dir, '--no-same-owner', '--no-same-permissions'])
}

// Run as root: the tarball sat in a folder the service user writes, so it is hashed again here
// before anything of it lands under the root-owned releases.
export async function placeRelease(root: string, tarball: string, artifact: Artifact): Promise<'placed' | 'already-on-disk'> {
    const target = releaseDir(root, artifact.commit)
    if (existsSync(target)) return 'already-on-disk'
    const digest = await fileSha256(tarball)
    if (digest !== artifact.sha256) throw new Error(`artifact checksum mismatch: expected ${artifact.sha256}, got ${digest}`)
    mkdirSync(releasesDir(root), { recursive: true })
    const tmp = resolve(releasesDir(root), `.tmp-${artifact.commit}`)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    try {
        extractArtifact(tarball, tmp)
        verifyRelease(tmp, artifact)
        renameSync(tmp, target)
    } catch (err) {
        rmSync(tmp, { recursive: true, force: true })
        throw err
    }
    return 'placed'
}

// The artifact's own build-info has to agree with what the hub announced and with this machine.
export function verifyRelease(dir: string, artifact: Artifact): void {
    const info = readBuildInfo(dir)
    if (!info) throw new Error(`artifact has no ${BUILD_INFO_FILE}`)
    if (!(info.commit.startsWith(artifact.commit) || artifact.commit.startsWith(info.commit))) throw new Error(`artifact is commit ${info.commit}, expected ${artifact.commit}`)
    if (info.platform && info.platform !== process.platform) throw new Error(`artifact built for ${info.platform}, this machine is ${process.platform}`)
    if (info.arch && info.arch !== process.arch) throw new Error(`artifact built for ${info.arch}, this machine is ${process.arch}`)
    if (!existsSync(releaseBin(dir))) throw new Error('artifact has no dist/cli/bin.js')
}

function linkTarget(link: string): string | null {
    try {
        return realpathSync(link)
    } catch {
        return null
    }
}

// A symlink cannot be rewritten in place: a fresh one renamed over the old is what readers see atomically.
function replaceSymlink(link: string, target: string): void {
    const tmp = `${link}.tmp`
    rmSync(tmp, { force: true })
    symlinkSync(target, tmp)
    renameSync(tmp, link)
}

// `current` moves to the new release in one rename; whatever it pointed at becomes `previous`.
export function switchCurrent(root: string, dir: string): string | null {
    const base = realpathSync(root)
    const old = linkTarget(currentLink(root))
    const next = realpathSync(dir)
    if (old && old !== next) replaceSymlink(previousLink(root), relative(base, old))
    replaceSymlink(currentLink(root), relative(base, next))
    return old
}

// Only a release from RER-979 on carries it: one before writes the release folders as the service
// user, and fails on a tree that belongs to root.
export const ROOT_OWNED_RELEASE_MARKER = 'dist/cli/commands/release-root.js'

// Once `current` points at a release older than RER-979, the tree goes back to the service user, so
// that release's updater can write it again; the next update onto a newer one gives it back to root.
export function handBackToOlderRelease(root: string, user: string): boolean {
    if (existsSync(resolve(currentLink(root), ROOT_OWNED_RELEASE_MARKER))) return false
    asRoot(['chown', '-R', user, root])
    return true
}

export function rollbackRelease(root: string): string {
    const previous = linkTarget(previousLink(root))
    if (!previous) throw new Error('no previous release to roll back to')
    const current = linkTarget(currentLink(root))
    if (current === previous) throw new Error('already on the previous release')
    const base = realpathSync(root)
    replaceSymlink(currentLink(root), relative(base, previous))
    if (current) replaceSymlink(previousLink(root), relative(base, current))
    return previous
}

const STALE_TMP_MS = 60 * 60_000

// Keeps the release that serves and, while it has one, the one to roll back to; a half-downloaded
// folder older than an hour is a leftover.
export function pruneReleases(root: string, now: number = Date.now()): string[] {
    const dir = releasesDir(root)
    if (!existsSync(dir)) return []
    const keep = new Set([linkTarget(currentLink(root)), linkTarget(previousLink(root))].filter((path): path is string => path !== null).map(path => basename(path)))
    const removed: string[] = []
    for (const name of readdirSync(dir)) {
        const path = resolve(dir, name)
        if (name.startsWith('.tmp-')) {
            if (now - statSync(path).mtimeMs < STALE_TMP_MS) continue
        } else if (keep.has(name)) continue
        rmSync(path, { recursive: true, force: true })
        removed.push(name)
    }
    return removed
}

// systemd rolls a release back after five failed starts within this window (`StartLimitIntervalSec`).
export const ROLLBACK_WINDOW_SECONDS = 300

// Once the release installed has served through the whole rollback window, nothing rolls back on its
// own any more: `previous` would only keep ~500 MB of the customer's disk (RER-440).
export function dropPreviousRelease(root: string): string[] {
    rmSync(previousLink(root), { force: true })
    return pruneReleases(root)
}

const RELEASE_LAYOUT_ENTRIES = new Set(['releases', 'current', 'previous', 'current.tmp', 'previous.tmp', 'reserve'])

// A box born as a git checkout keeps that checkout beside `releases/` until a release has booted and
// served: then the checkout, its node_modules, the pnpm store and the corepack cache only cost disk.
export function sweepLegacyCheckout(root: string, home: string = homedir()): string[] {
    if (!existsSync(resolve(root, 'pnpm-workspace.yaml')) || !existsSync(resolve(root, '.git'))) return []
    const removed: string[] = []
    for (const name of readdirSync(root)) {
        if (RELEASE_LAYOUT_ENTRIES.has(name)) continue
        rmSync(resolve(root, name), { recursive: true, force: true })
        removed.push(resolve(root, name))
    }
    for (const cache of [resolve(home, '.local', 'share', 'pnpm', 'store'), resolve(home, '.cache', 'node', 'corepack')]) {
        if (!existsSync(cache)) continue
        rmSync(cache, { recursive: true, force: true })
        removed.push(cache)
    }
    return removed
}

// The git-era installer ran pnpm and npm as root, and `update-cli-tools` still fills root's npm
// cache: ~2.4 GiB a box never reads again. Only the node caches of /root/.cache go: when the service
// runs as root, /root/.cache is its own home and holds the patchright Chromium (ms-playwright).
// There is no existence check, `rm -rf` is the check.
export const ROOT_CACHE_DIRS = ['/root/.local/share/pnpm', '/root/.npm', '/root/.cache/node'] as const

export function sweepRootCaches(dirs: readonly string[] = ROOT_CACHE_DIRS): string[] {
    asRoot(['rm', '-rf', ...dirs])
    return [...dirs]
}

// Only the downloaded .deb files go: an `rm` of the apt folders would leave apt without the
// directories it expects.
export function cleanAptCache(): void {
    asRoot(['apt-get', 'clean'])
}

// A box only hands freed blocks back to the host's thin volume on a discard: without it, the
// release just pruned stays allocated on the host until the guest's weekly fstrim. A filesystem
// without discard (a VPS, LVM without issue_discards) is not an error worth a line at every update.
export function trimRootFilesystem(): void {
    asRoot(['fstrim', '--quiet-unsupported', '/'])
}

export type LayoutOptions = { service: string; user: string; config: string; node: string }

// Outside the data-dir, which the service user owns: a coworker's `rm` there would take the engine's
// key and its listening address with it (RER-979).
export const configFile = (service: string): string => `/etc/${service}/config.env`

// Where installers before RER-979 wrote it; a link to configFile stays there, so an older release
// rolled back to still finds it.
export const legacyConfigFile = (): string => resolve(dataDir(), 'config.env')

// The installer runs as root and names the account the service runs under; an update runs as that
// account itself.
export function defaultLayoutOptions(): LayoutOptions {
    const service = process.env.RERUN_SERVICE ?? 'rerun'
    return { service, user: process.env.RERUN_SERVICE_USER ?? userInfo().username, config: configFile(service), node: process.execPath }
}

// Resolved through symlinks by Node, so this is the bin.js of the release that is running.
export const CLI_ENTRY = fileURLToPath(new URL('../bin.js', import.meta.url))

// sudo starts from a clean environment: the variables the command reads are passed on by hand.
export function layoutEnv(options: LayoutOptions = defaultLayoutOptions()): Record<string, string> {
    return { RERUN_DATA_DIR: dataDir(), RERUN_SERVICE: options.service, RERUN_SERVICE_USER: options.user }
}

// The release folders belong to root (RER-979), so whatever writes there is this CLI again, as root.
export function runCliAsRoot(args: string[], env: Record<string, string> = layoutEnv()): void {
    asRoot(['env', ...Object.entries(env).map(([key, value]) => `${key}=${value}`), process.execPath, CLI_ENTRY, ...args])
}

const MOVE_CONFIG_SCRIPT = [
    'set -eu',
    'legacy="$1"; config="$2"; user="$3"',
    '[ "$legacy" != "$config" ] || exit 0',
    'if [ ! -f "$config" ] && [ -f "$legacy" ]; then',
    '    mkdir -p "$(dirname "$config")"',
    '    cp "$legacy" "$config.tmp"',
    '    mv -f "$config.tmp" "$config"',
    'fi',
    '[ -f "$config" ] || exit 0',
    'chown root:"$(id -gn "$user")" "$config"',
    'chmod 640 "$config"',
    'if [ -d "$(dirname "$legacy")" ]; then ln -sfn "$config" "$legacy"; fi',
].join('\n')

export function moveConfigOutOfDataDir(legacy: string, config: string, user: string): void {
    asRoot(['sh', '-c', MOVE_CONFIG_SCRIPT, 'sh', legacy, config, user])
}

// Everything under the root but the reserve, which the engine empties and takes again itself, and the
// data-dir of an install that put it there.
const LOCK_RELEASES_SCRIPT = [
    'set -eu',
    'root="$1"; user="$2"; data="$3"; reserve="$root/reserve"',
    'chown root:root "$root"',
    'chmod 755 "$root"',
    'find "$root" -mindepth 1 \\( -path "$reserve" -o -path "$data" \\) -prune -o \\( ! -user root -o ! -group root \\) -exec chown -h root:root {} +',
    'find "$root" -mindepth 1 \\( -path "$reserve" -o -path "$data" \\) -prune -o ! -type l -perm /022 -exec chmod go-w {} +',
    '[ -e "$reserve" ] || : > "$reserve"',
    'chown "$user" "$reserve"',
    'chmod 600 "$reserve"',
].join('\n')

export function lockReleaseTree(root: string, user: string, data: string = dataDir()): void {
    if (!existsSync(releasesDir(root))) throw new Error(`${root} holds no releases/: refusing to change its owner`)
    asRoot(['sh', '-c', LOCK_RELEASES_SCRIPT, 'sh', root, user, resolve(data)])
}

export type LayoutFile = { path: string; content: string; mode: string }

// The files outside `root` that point at `current`: the launcher, the unit and its rollback.
export function layoutFiles(root: string, options: LayoutOptions): LayoutFile[] {
    const current = currentLink(root)
    const rollbackScript = '/usr/local/bin/rerun-rollback'
    return [
        {
            path: '/usr/local/bin/rerun',
            mode: '755',
            content: `#!/bin/sh\nexec "${options.node}" "${releaseBin(current)}" "$@"\n`,
        },
        {
            path: rollbackScript,
            mode: '755',
            content: [
                '#!/bin/sh',
                `# Runs once when ${options.service}.service gives up on a release: the previous one comes back.`,
                'set -eu',
                // systemd also runs this when a stop outlives its timeout: the release is not the problem,
                // and starting the engine again would put it back up under a backup.
                '[ "${MONITOR_SERVICE_RESULT:-}" != timeout ] || exit 0',
                `ROOT="${root}"`,
                `SERVICE="${options.service}"`,
                `SERVICE_USER="${options.user}"`,
                'PREVIOUS=$(readlink "$ROOT/previous" 2>/dev/null || true)',
                'CURRENT=$(readlink "$ROOT/current" 2>/dev/null || true)',
                // Nothing to go back to: the same release tries again once the window has passed, instead of
                // staying down until someone notices (RER-686). A stop of the service cancels it: a backup or a
                // restore that stopped the engine keeps it stopped.
                'if [ -z "$PREVIOUS" ] || [ "$PREVIOUS" = "$CURRENT" ]; then',
                `    systemd-run --on-active=${ROLLBACK_WINDOW_SECONDS} --collect --unit="$SERVICE-revive" --timer-property=PartOf="$SERVICE.service" sh -c 'systemctl reset-failed "$1"; systemctl start "$1"' sh "$SERVICE" || true`,
                `    echo "starting $SERVICE again in ${ROLLBACK_WINDOW_SECONDS} s"`,
                '    exit 0',
                'fi',
                'ln -sfn "$PREVIOUS" "$ROOT/current.tmp"',
                'mv -Tf "$ROOT/current.tmp" "$ROOT/current"',
                // The same rule as handBackToOlderRelease.
                `[ -e "$ROOT/current/${ROOT_OWNED_RELEASE_MARKER}" ] || chown -R "$SERVICE_USER" "$ROOT"`,
                // Gone on purpose: a second failure must not swap back and forth forever.
                'rm -f "$ROOT/previous"',
                'echo "rolled $SERVICE back to $PREVIOUS"',
                'systemctl reset-failed "$SERVICE" || true',
                'systemctl start "$SERVICE"',
                '',
            ].join('\n'),
        },
        {
            path: `/etc/systemd/system/${options.service}.service`,
            mode: '644',
            content: [
                '[Unit]',
                'Description=rerun-engine',
                'After=network.target',
                `StartLimitIntervalSec=${ROLLBACK_WINDOW_SECONDS}`,
                'StartLimitBurst=5',
                `OnFailure=${options.service}-rollback.service`,
                '',
                '[Service]',
                'Type=simple',
                `User=${options.user}`,
                `WorkingDirectory=${current}`,
                `EnvironmentFile=-${options.config}`,
                // Unset, a coworker's `rm -rf $TMPDIR/*` is `rm -rf /*` (RER-979).
                'Environment=TMPDIR=/tmp',
                `ExecStart=${options.node} ${releaseBin(current)} run`,
                // A command of a coworker that fills the memory is killed alone, the engine and its other runs stay.
                'OOMPolicy=continue',
                // The engine splits its cgroup in two: itself, and what its coworkers start (runtime/resources/cgroups.ts).
                'Delegate=cpu memory pids',
                // Once the engine hands the controllers down, the service's own cgroup can hold no process: a
                // restart after a crash with coworker processes alive would be refused there (EBUSY, RER-686).
                'DelegateSubgroup=engine',
                'Restart=always',
                // Otherwise systemd 254+ runs OnFailure on every crash, not only once the start limit is reached.
                'RestartMode=direct',
                'RestartSec=3',
                // In memory, gone when the service stops: the files an MCP server reads its credentials from.
                `RuntimeDirectory=${options.service}`,
                'RuntimeDirectoryMode=0700',
                '',
                '[Install]',
                'WantedBy=multi-user.target',
                '',
            ].join('\n'),
        },
        {
            path: `/etc/systemd/system/${options.service}-rollback.service`,
            mode: '644',
            content: ['[Unit]', `Description=rerun-engine rollback to the previous release`, '', '[Service]', 'Type=oneshot', `ExecStart=${rollbackScript}`, ''].join('\n'),
        },
    ]
}

function readText(path: string): string | null {
    try {
        return readFileSync(path, 'utf8')
    } catch {
        return null
    }
}

// Writes only what differs, so an update on a box already in the release layout touches nothing as root.
export function installLayout(root: string, options: LayoutOptions = defaultLayoutOptions(), readExisting: (path: string) => string | null = readText): string[] {
    const written: string[] = []
    for (const file of layoutFiles(root, options)) {
        if (readExisting(file.path) === file.content) continue
        asRoot(['sh', '-c', 'cat > "$1" && chmod "$2" "$1"', 'sh', file.path, file.mode], file.content)
        written.push(file.path)
    }
    if (written.length > 0) asRoot(['systemctl', 'daemon-reload'])
    return written
}
