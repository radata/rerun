import { isWhiteLabel } from '@rerun/contracts'

import { workspaceBrand } from '@/lib/brand/workspace'
import { authConfigIdFor, signInProject } from '@/lib/composio/client'
import { AppError } from '@/lib/i18n/action-error'
import { isPreRegistered } from '@/lib/mcp-oauth'
import type { AuthMethod, ServiceManifest } from './manifest'

// A white label workspace never meets Rerun's name: not on a sign-in page, not on a consent screen,
// not in an address bar. So a way of connecting an app belongs to the editions it can serve that way:
// one that signs in to an OAuth app registered by Rerun (a managed provider, a client Rerun registered
// with an MCP server) to the classic cloud alone, a Composio one to the editions whose sign-in project
// (signInProject) it has an auth config in, everything else to both. An app shows where at least one
// of its methods does.
export type Edition = 'classic' | 'white_label'

export async function workspaceEdition(workspaceId: number): Promise<Edition> {
    return isWhiteLabel(await workspaceBrand(workspaceId)) ? 'white_label' : 'classic'
}

function hasRerunClient(url: string): boolean {
    try {
        return isPreRegistered(url)
    } catch {
        return false
    }
}

function signsInAsRerun(method: AuthMethod): boolean {
    if (method.kind === 'managed') return true
    return method.mcpServers.some(server => server.oauth && server.url !== undefined && hasRerunClient(server.url))
}

function methodServes(method: AuthMethod, edition: Edition): boolean {
    if (method.composio) return authConfigIdFor(method.composio, signInProject(edition)) !== undefined
    return edition === 'classic' || !signsInAsRerun(method)
}

export function servesEdition(manifest: Pick<ServiceManifest, 'authMethods'>, edition: Edition): boolean {
    return manifest.authMethods.some(method => methodServes(method, edition))
}

// The manifest as the workspace sees it: only the methods its edition offers. Null when none does.
export function manifestForEdition<T extends Pick<ServiceManifest, 'authMethods'>>(manifest: T, edition: Edition): T | null {
    const authMethods = manifest.authMethods.filter(method => methodServes(method, edition))
    if (authMethods.length === 0) return null
    if (authMethods.length === manifest.authMethods.length) return manifest
    return { ...manifest, authMethods: authMethods.some(method => method.recommended) ? authMethods : authMethods.map((method, index) => ({ ...method, recommended: index === 0 })) }
}

// The last guard before a consent screen: an app the catalog hides still reaches here from a custom
// server pointed at the same address, or from an entry installed before.
export async function assertSignInOffered(workspaceId: number, signIn: { managed: true; provider: string } | { mcpUrl: string }): Promise<void> {
    if ((await workspaceEdition(workspaceId)) === 'classic') return
    if ('managed' in signIn) throw new AppError('signInNotOffered', { provider: signIn.provider })
    if (hasRerunClient(signIn.mcpUrl)) throw new AppError('signInNotOffered', { provider: new URL(signIn.mcpUrl).hostname })
}
