import { isIPv4 } from 'node:net'
import { z } from 'zod'
import { env } from '../config/env.js'
import { productText } from '../brand/brand.js'
import { NonPublicHostError, assertPublicUrl, isHttpUrl } from '../lib/public-fetch.js'

export const PUBLIC_HTTP_URL_MESSAGE = 'only http and https URLs on public hosts are accepted'

export const publicHttpUrl = z.string().url().refine(isHttpUrl, { message: PUBLIC_HTTP_URL_MESSAGE })

// Judged by how the host is written, never by where it resolves: a public name pointing at
// 127.0.0.1 stays a public name that lies, and is refused.
export function isLoopbackSpelling(url: string): boolean {
    let hostname: string
    try {
        hostname = new URL(url).hostname
    } catch {
        return false
    }
    return hostname === 'localhost' || hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'))
}

// The engine listens on the loopback too. A model looking for "the web panel" of a site guessed
// http://127.0.0.1:3000, read the engine's 401 as the site's session expired and asked the user to
// sign in again (RER-782).
export function isEngineAddress(url: string): boolean {
    if (!isLoopbackSpelling(url)) return false
    const { protocol, port } = new URL(url)
    return Number(port || (protocol === 'https:' ? 443 : 80)) === env().RERUN_PORT
}

export class EngineAddressError extends NonPublicHostError {
    constructor(url: string) {
        super(new URL(url).host)
        this.message = productText(`${new URL(url).origin} is the Rerun engine of this machine, not an app nor the site you are looking for: it answers Unauthorized to any browser, whatever the site's session. Open the site by its public address (https://...), and an app you started on this machine on the port it printed.`)
        this.name = 'EngineAddressError'
    }
}

// The files of the coworker's workspace, served to its own browser by the browser itself: Chromium
// never looks a *.localhost name up, and nothing listens behind it (RER-755).
export const WORKSPACE_PREVIEW_ORIGIN = 'http://workspace.localhost'

export function isWorkspacePreview(url: string): boolean {
    return URL.canParse(url) && new URL(url).origin === WORKSPACE_PREVIEW_ORIGIN
}

// The browser opens the apps the coworker runs on its own machine, the files of its workspace, and public hosts.
export async function assertOpenableUrl(url: string): Promise<void> {
    if (isWorkspacePreview(url)) return
    if (isHttpUrl(url) && isEngineAddress(url)) throw new EngineAddressError(url)
    if (isHttpUrl(url) && isLoopbackSpelling(url)) return
    await assertPublicUrl(url)
}
