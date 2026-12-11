import 'server-only'
import { ORGANIZATION_OPERATION_NAMES, organizationApi, type OrganizationApiAccess } from '@rerun/contracts'

import type { UserActor } from '@/app/api/_auth/access'
import { withAuditCall, type AuditBy } from '@/app/api/_services/audit.service'
import { dispatchAccountTool } from '@/app/api/_services/mcp-account.service'
import { joinOrganizationWorkspaceAsStaff } from '@/ee/services/organization-staff.service'
import type { OrganizationContext } from '@/ee/services/organization-context.service'
import { ACCOUNT_TOOL_DEFS } from '@/lib/mcp/account-tools'
import { scopeRefusal, TOOL_ACCESS, withoutCredentialUrls } from '@/lib/mcp/key-access'
import { LIBRARY_TOOL_DEFS } from '@/lib/mcp/library-tools'
import { OrganizationApiFailure } from './errors'

// The tools of a workspace's own MCP server that the organization reaches in its clients' workspaces.
// Those of Rerun's template library stay out: the organization has templates of its
// own, served by its operations (listTemplates, installTemplates…).
const TEMPLATE_TOOLS = new Set<string>(LIBRARY_TOOL_DEFS.map(def => def.name))

type AccountToolDef = (typeof ACCOUNT_TOOL_DEFS)[number]

// The audit log of a client's workspace signs what the organization's keys do with its brand, as
// done through the API.
export const ORGANIZATION_AUDIT_CALL = { source: 'api', by: { kind: 'organization' } satisfies AuditBy } as const

export const WORKSPACE_TOOL_DEFS: readonly AccountToolDef[] = ACCOUNT_TOOL_DEFS.filter(def => !TEMPLATE_TOOLS.has(def.name) && TOOL_ACCESS[def.name])

const WORKSPACE_TOOLS = new Set<string>(WORKSPACE_TOOL_DEFS.map(def => def.name))

// The tools an operation of the registry already serves under its own name (list_boxes for
// list_spaces): the organization's MCP server lists them once.
export const TOOLS_SERVED_BY_OPERATIONS = new Set<string>(['list_spaces', ...ORGANIZATION_OPERATION_NAMES.flatMap(name => {
    const op = organizationApi[name]
    return 'accountTool' in op && op.accountTool ? [op.accountTool] : []
})])

export function workspaceToolAccess(name: string): OrganizationApiAccess {
    return TOOL_ACCESS[name]?.write === false ? 'read' : 'write'
}

// A read key of the organization reads like a read only key of a workspace; a write key like an
// account key.
export function keyReachOf(access: OrganizationApiAccess) {
    return access === 'read' ? ({ scope: 'read_only', toolAccess: null } as const) : ({ scope: 'account', toolAccess: null } as const)
}

// What the organization's team does in a client's workspace is done by the person who created the key,
// as staff: an admin the client never lists, whose own open workspace does not change.
export function staffActor(ctx: OrganizationContext, workspaceId: number): UserActor {
    return { kind: 'user', userId: ctx.userId, workspaceId, role: 'admin', boxScope: 'all', organizationStaff: true }
}

export async function runAccountTool(ctx: OrganizationContext, access: OrganizationApiAccess, workspaceId: number, name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!WORKSPACE_TOOLS.has(name)) throw new OrganizationApiFailure(404, 'not_found', `There is no workspace tool named "${name}".`)
    const reach = keyReachOf(access)
    const refusal = scopeRefusal(reach, name)
    if (refusal) throw new OrganizationApiFailure(403, 'read_only_key', refusal)
    if (workspaceToolAccess(name) === 'write' && ctx.organization.status !== 'active') throw new OrganizationApiFailure(403, 'organization_suspended', 'Your organization is suspended: it can read, not change anything.')

    await joinOrganizationWorkspaceAsStaff(ctx, workspaceId)
    let out: unknown
    try {
        out = await withAuditCall(ORGANIZATION_AUDIT_CALL, () => dispatchAccountTool(staffActor(ctx, workspaceId), name, args, { actorUserId: ctx.userId }))
    } catch (err) {
        // The tool's own words for what is wrong with the arguments, as the workspace's MCP server says them.
        if (err instanceof Error && err.constructor === Error) throw new OrganizationApiFailure(422, 'refused', err.message)
        throw err
    }
    return withoutCredentialUrls(reach, name, out)
}
