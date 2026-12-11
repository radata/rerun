import { fetchRawFile } from '@/lib/engine/client'
import type { EngineConnection } from '@/lib/engine/types'
import { discardBody } from '@/lib/net/discard-body'

// A file a coworker names by its path, to hand to a service on its behalf (a Gmail attachment, a
// WhatsApp document) without ever making it public.

type BoxFileLocation = { base: string; path: string }

// What the coworker reads when the path leads nowhere, as opposed to a failure of the box itself.
export class BoxFileRefusal extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'BoxFileRefusal'
    }
}

// The engine tells a coworker the absolute paths of its workspace and of the shared space, so either
// form comes back. A relative path is what its fs_ tools take as much as its shared_ tools, so it is
// looked for in its workspace first, then in the shared space. The engine confines the path to the
// root it is read from.
function boxFileLocations(path: string, engineAgentId: string): BoxFileLocation[] {
    const ownFiles = `/agents/${engineAgentId}/files`
    const sharedFiles = '/shared/files'
    if (!path.startsWith('/')) return [{ base: ownFiles, path }, { base: sharedFiles, path }]
    const workspaceMarker = `/agents/${engineAgentId}/workspace/`
    const inWorkspace = path.indexOf(workspaceMarker)
    if (inWorkspace >= 0) return [{ base: ownFiles, path: path.slice(inWorkspace + workspaceMarker.length) }]
    if (path.includes('/agents/')) return []
    const inShared = path.indexOf('/shared/')
    if (inShared >= 0) return [{ base: sharedFiles, path: path.slice(inShared + '/shared/'.length) }]
    return []
}

// The open response of the first place the file is found: the caller reads or cancels its body.
export async function findBoxFile(conn: EngineConnection, engineAgentId: string, requested: string): Promise<{ location: BoxFileLocation; res: Response }> {
    const locations = boxFileLocations(requested, engineAgentId)
    if (locations.length === 0) throw new BoxFileRefusal(`Give the path of a file in your workspace or in the shared space, not ${requested}.`)
    for (const location of locations) {
        const res = await fetchRawFile(conn, location.base, location.path)
        if (res.ok) return { location, res }
        discardBody(res)
        if (res.status !== 404 && res.status !== 400) throw new Error(`the box answered ${res.status} for ${requested}`)
    }
    throw new BoxFileRefusal(`No file at ${requested} in your files or the shared space.`)
}
