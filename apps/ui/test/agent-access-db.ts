import { fakeSupabase } from '@/test/supabase-fake'

// The database a sign-in callback reads to know whether the caller may act for the coworker it lands
// for: the coworker in its Box, the workspace's Chief of Staff, and the caller's membership. `access` is
// read at every call, so a test changes it after the fake is built.
export type AgentAccess = { agentWorkspace: number; memberOfAgentWorkspace: boolean; role: 'admin' | 'member' }

export function agentAccessDb(access: () => AgentAccess) {
    let foremanWorkspace = 0
    return fakeSupabase((table, calls) => {
        const { agentWorkspace, memberOfAgentWorkspace, role } = access()
        const filtered = (column: string, value: unknown) => calls.some(call => call.method === 'eq' && call.args[0] === column && call.args[1] === value)
        if (table === 'agents' && filtered('kind', 'foreman')) {
            foremanWorkspace = calls.find(call => call.method === 'eq' && call.args[0] === 'workspace_id')?.args[1] as number
            return { data: { id: 'cos-1' } }
        }
        if (table === 'agents' && filtered('id', 'cos-1')) return { data: { id: 'cos-1', workspace_id: foremanWorkspace, kind: 'foreman', space_id: null, engine_agent_id: 'foreman', template_id: null, disabled_at: null, disabled_reason: null, space: null } }
        if (table === 'agents') return { data: { workspace_id: agentWorkspace, space_id: 'space-1', engine_agent_id: 'engine-agent', template_id: null, disabled_at: null, disabled_reason: null, workspaces: { subscription_status: 'active' }, space: { visibility: 'workspace' } } }
        if (table === 'spaces') return { data: { id: 'space-1', workspace_id: agentWorkspace, visibility: 'workspace' } }
        if (table === 'workspace_members') return { data: memberOfAgentWorkspace ? { user_id: 'user-1', role, box_scope: 'all' } : null }
        return undefined
    })
}
