#!/usr/bin/env node
// Run first by the root `postinstall`. pnpm reads the `engines` of an optional dependency with the Node it
// runs on itself, not the one on the PATH: the standalone pnpm 8 embeds Node 18, so it silently skips every
// native binding that asks for Node 20 or more (oxc-parser, rolldown, tailwind's oxide, sharp), and knip,
// the desktop app's build and image resizing then fail far from the cause (RER-976).

import { pathToFileURL } from 'node:url'

const MIN_NODE_MAJOR = 20

export function pnpmNodeProblem(userAgent) {
    const match = /^pnpm\/(\S+) .*\bnode\/v(\d+)\.(\S+)/.exec(userAgent ?? '')
    if (!match) return null
    const [, pnpmVersion, major, rest] = match
    if (Number(major) >= MIN_NODE_MAJOR) return null
    return [
        `pnpm ${pnpmVersion} runs on Node ${major}.${rest}, so it skipped the native bindings that need Node ${MIN_NODE_MAJOR} or more.`,
        'This is the standalone pnpm (~/Library/pnpm/pnpm on macOS), which embeds its own Node.',
        'Use a pnpm that runs on your Node instead: remove the standalone one, run `corepack enable pnpm`, then `pnpm install` again.',
    ].join('\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const problem = pnpmNodeProblem(process.env.npm_config_user_agent)
    if (problem) {
        process.stderr.write(`${problem}\n`)
        process.exit(1)
    }
}
