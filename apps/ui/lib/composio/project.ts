import { workspaceEdition } from '@/lib/services/editions'
import { ComposioApiError, type ComposioConnectedAccount, type ComposioProject, composioConfigured, deleteConnectedAccount, getConnectedAccount, hasActiveAccount, signInProject } from './client'

// The project a workspace signs in through today. A connection made before stays in the project that
// made it: an agency's from before its workspaces had their own project, or one made before the
// workspace joined or left an organization. Every call about an existing connection asks Composio
// where it lives rather than assuming, so none of them is lost.
export async function composioProjectOf(workspaceId: number | undefined): Promise<ComposioProject> {
    if (workspaceId === undefined) return 'rerun'
    return signInProject(await workspaceEdition(workspaceId))
}

function otherProject(project: ComposioProject): ComposioProject | null {
    const other: ComposioProject = project === 'rerun' ? 'white_label' : 'rerun'
    return composioConfigured(other) ? other : null
}

const isNotFound = (err: unknown) => err instanceof ComposioApiError && err.status === 404

const PROJECT_CACHE_TTL_MS = 10 * 60 * 1000
const connectionProjects = new Map<string, { project: ComposioProject; at: number }>()

// Where a coworker's or a Vault entry's account of a toolkit lives: the workspace's own project unless
// only the other one holds an active account for it.
export async function connectionProject(workspaceId: number, userId: string, toolkit: string): Promise<ComposioProject> {
    const primary = await composioProjectOf(workspaceId)
    const other = otherProject(primary)
    if (!other) return primary
    const key = `${userId}:${toolkit}`
    const cached = connectionProjects.get(key)
    if (cached && Date.now() - cached.at < PROJECT_CACHE_TTL_MS) return cached.project
    let project = primary
    try {
        if (!(await hasActiveAccount(primary, userId, toolkit)) && (await hasActiveAccount(other, userId, toolkit))) project = other
    } catch (err) {
        console.warn(`[composio] could not tell which project holds ${key}, using the workspace's:`, err instanceof Error ? err.message : err)
        return primary
    }
    connectionProjects.set(key, { project, at: Date.now() })
    return project
}

// A sign-in just made an account in the workspace's project: the next call must not keep using the
// project an older account was found in.
export function forgetConnectionProject(userId: string, toolkit: string): void {
    connectionProjects.delete(`${userId}:${toolkit}`)
}

export async function findConnectedAccount(workspaceId: number, connectedAccountId: string): Promise<{ project: ComposioProject; account: ComposioConnectedAccount }> {
    const primary = await composioProjectOf(workspaceId)
    try {
        return { project: primary, account: await getConnectedAccount(primary, connectedAccountId) }
    } catch (err) {
        const other = otherProject(primary)
        if (!other || !isNotFound(err)) throw err
        return { project: other, account: await getConnectedAccount(other, connectedAccountId) }
    }
}

// A connection read without its workspace is looked for in Rerun's project first.
export async function deleteConnectedAccountOf(workspaceId: number | undefined, connectedAccountId: string): Promise<void> {
    const primary = await composioProjectOf(workspaceId)
    try {
        await deleteConnectedAccount(primary, connectedAccountId)
    } catch (err) {
        const other = otherProject(primary)
        if (!other || !isNotFound(err)) throw err
        await deleteConnectedAccount(other, connectedAccountId)
    }
}
