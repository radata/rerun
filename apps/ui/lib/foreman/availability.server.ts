import 'server-only'

import { hasChiefOfStaff } from '@rerun/contracts'

import { COWORKER_NOT_FOUND } from '@/app/api/_auth/access'
import { AuthorizationError } from '@/app/api/_auth/ownership'
import { workspaceBrand } from '@/lib/brand/workspace'

// A white label workspace has no Chief of Staff: its routes answer as for a coworker that does not exist.
export async function workspaceHasChiefOfStaff(workspaceId: number): Promise<boolean> {
    return hasChiefOfStaff(await workspaceBrand(workspaceId))
}

export async function assertChiefOfStaff(workspaceId: number): Promise<void> {
    if (!(await workspaceHasChiefOfStaff(workspaceId))) throw new AuthorizationError(COWORKER_NOT_FOUND)
}

export function chiefOfStaffRefusal(): Response {
    return Response.json({ error: COWORKER_NOT_FOUND }, { status: 404 })
}
