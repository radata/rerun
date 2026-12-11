import { basename, relative } from 'node:path'
import { detectLayout } from '../../runtime/layout.js'
import { isRoot } from './exec.js'
import { defaultLayoutOptions, dropPreviousRelease, handBackToOlderRelease, placeRelease, pruneReleases, releaseDir, rollbackRelease, runCliAsRoot, sweepLegacyCheckout, switchCurrent } from './release.js'

function requiredFlag(args: string[], name: string): string {
    const i = args.indexOf(name)
    const value = i >= 0 ? args[i + 1] : undefined
    if (!value) throw new Error(`${name} is required`)
    return value
}

const say = (line: string): void => {
    process.stdout.write(`${line}\n`)
}

function handBackIfOlder(root: string, release: string): void {
    const { user } = defaultLayoutOptions()
    if (handBackToOlderRelease(root, user)) say(`gave ${root} back to ${user}: ${release} predates the root-owned layout`)
}

// `rerun release <action>`: what an update, a rollback or the engine itself does to the root-owned
// release folders (RER-979). Run as the service user, it runs itself again through sudo.
export async function releaseCommand(args: string[]): Promise<void> {
    if (!isRoot()) return runCliAsRoot(['release', ...args])
    const layout = detectLayout()
    if (layout.kind !== 'release' && layout.kind !== 'monorepo') throw new Error('rerun release needs a release layout')
    const root = layout.root
    const [action, ...rest] = args
    switch (action) {
        case 'place': {
            const commit = requiredFlag(rest, '--commit')
            const outcome = await placeRelease(root, requiredFlag(rest, '--tarball'), { url: '', sha256: requiredFlag(rest, '--sha256'), commit })
            say(outcome === 'placed' ? `placed release ${commit}` : `release ${commit} already on disk`)
            return
        }
        case 'switch': {
            const commit = requiredFlag(rest, '--commit')
            const previous = switchCurrent(root, releaseDir(root, commit))
            say(`current -> releases/${commit}${previous ? ` (previous: ${basename(previous)})` : ''}`)
            handBackIfOlder(root, commit)
            return
        }
        case 'rollback': {
            const previous = rollbackRelease(root)
            say(`current -> ${relative(root, previous)}`)
            handBackIfOlder(root, basename(previous))
            return
        }
        case 'prune':
            for (const name of pruneReleases(root)) say(`removed release ${name}`)
            return
        case 'drop-previous':
            for (const name of dropPreviousRelease(root)) say(`removed release ${name}`)
            return
        case 'sweep-legacy':
            for (const path of sweepLegacyCheckout(root, requiredFlag(rest, '--home'))) say(`removed legacy ${path}`)
            return
        default:
            throw new Error(`unknown release action: ${action ?? '(none)'}`)
    }
}
