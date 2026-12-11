import type { Database } from '@/app/api/database.types'
import { type AgentKind, type CoworkerLook, parseCoworkerLook } from '@rerun/contracts'

export type AgentRow = Database['public']['Tables']['agents']['Row']
export type AgentInsert = Database['public']['Tables']['agents']['Insert']
export type SessionRow = Database['public']['Tables']['sessions']['Row']
export type SpaceRow = Database['public']['Tables']['spaces']['Row']
export type SpacePublic = Pick<SpaceRow, 'id' | 'workspace_id' | 'name' | 'col_start' | 'row_start' | 'col_end' | 'row_end' | 'created_at'> & Partial<Pick<SpaceRow, 'visibility' | 'sidebar_order'>>
export type SpaceInsert = Database['public']['Tables']['spaces']['Insert']
export type SpaceUpdate = Database['public']['Tables']['spaces']['Update']
export type SessionStatus = Database['public']['Enums']['session_status']
export type AgentStatus = Database['public']['Enums']['agent_status']
export type InteractionMode = 'select' | 'space'

export const BOX_NAME_MAX = 60


export type SessionEntry = {
    id: string
    agentId: string
    originAgentId: string | null
    status: SessionStatus
    // Set while the conversation's run waits for its plan to reset, and carries on by itself then.
    limitResumesAt?: string | null
}

// "Live" link between two agents: a call in progress (call_agent) from `source` to `target`.
// Derived in real time from the engine's runs/sessions (see checkAllAgentsHealth).
export type AgentLink = {
    source: string
    target: string
}

// String-keyed (not Record<SessionStatus>) so the awaiting_* values work before
// the session_status enum migration lands in the generated DB types.
const STATUS_PRIORITY: Record<string, number> = {
    working: 3,
    awaiting_approval: 2.5,
    awaiting_question: 2.5,
    awaiting_connector: 2.5,
    awaiting_ack: 2.5,
    error: 2,
    waiting_human: 1,
    idle: 0,
}

function priorityOf(status: string): number {
    return STATUS_PRIORITY[status] ?? 0
}

export function computeAgentStatus(sessions: SessionEntry[], isOnline: boolean, engineBusy = false): AgentStatus {
    if (!isOnline) return 'offline'
    if (engineBusy) return 'working'
    let best: string = 'idle'
    for (const s of sessions) {
        if (priorityOf(s.status) > priorityOf(best)) {
            best = s.status
        }
    }
    if (best === 'awaiting_question' || best === 'awaiting_approval' || best === 'awaiting_connector' || best === 'awaiting_ack') return 'waiting_human'
    return best as AgentStatus
}

export type GridPosition = { col: number; row: number }

export type IsoAgent = {
    id: string
    name: string
    handle: string | null
    description: string | null
    // The template this agent was installed from, null when it was built by hand.
    templateId: string | null
    status: AgentStatus
    position: GridPosition
    workspaceId: number
    spaceId: string
    // Switched off: the agent exists in full but nothing can run it. Orthogonal to `status`, which
    // describes what a live agent is doing right now.
    disabledAt: string | null
    disabledReason: string | null
    // Where it sits in its Box in the Simple view's list, absent where the row was read without it.
    createdAt?: string
    sidebarOrder?: number | null
    // The look it was given, null when its buddy keeps the one hashed from its id. Absent where the
    // row was read without it.
    look?: CoworkerLook | null
    // Absent on a tile of the board, which is always a coworker.
    kind?: AgentKind
}

// A tile of the board: a coworker, always in a Box.
type AgentRowFields = Pick<AgentRow, 'id' | 'name' | 'handle' | 'description' | 'template_id' | 'status' | 'col' | 'row' | 'workspace_id' | 'disabled_at' | 'disabled_reason'> & { space_id: string } & Partial<Pick<AgentRow, 'created_at' | 'sidebar_order' | 'look'>>

export function agentFromRow(row: AgentRowFields): IsoAgent {
    return {
        id: row.id,
        name: row.name,
        handle: row.handle,
        description: row.description,
        templateId: row.template_id,
        status: (row.status as AgentStatus) || 'idle',
        position: { col: row.col, row: row.row },
        workspaceId: row.workspace_id,
        spaceId: row.space_id,
        disabledAt: row.disabled_at,
        disabledReason: row.disabled_reason,
        ...(row.created_at !== undefined && { createdAt: row.created_at }),
        ...(row.sidebar_order !== undefined && { sidebarOrder: row.sidebar_order }),
        ...(row.look !== undefined && { look: parseCoworkerLook(row.look) }),
    }
}

// `agents.disabled_reason`: the plan had no slot for it (null is an older row of that same cause),
// or someone switched it off by hand. A template revocation writes its own reason.
export const PLAN_LIMIT_REASON = 'plan_limit'
export const SWITCHED_OFF_BY_HAND = 'manual'

export function isPlanLimitedReason(disabledReason: string | null): boolean {
    return disabledReason === null || disabledReason === PLAN_LIMIT_REASON
}

// What the user may switch back on themselves, as opposed to one held by a template subscription
// that has ended.
export function canSwitchBackOnReason(disabledReason: string | null): boolean {
    return isPlanLimitedReason(disabledReason) || disabledReason === SWITCHED_OFF_BY_HAND
}

export function isSwitchedOffByHand(agent: Pick<IsoAgent, 'disabledReason'>): boolean {
    return agent.disabledReason === SWITCHED_OFF_BY_HAND
}

// The tabs of the agent side panel. Declared here rather than in AgentPanel so the board store and
// the foreman's tool belt can name one without importing the component it drives. The panel groups
// them into the screens of `agent-sheet-views.ts`.
export const AGENT_FOCUS_TABS = ['chat', 'actions', 'services', 'mcp', 'skills', 'data', 'memories', 'files', 'published', 'scheduled', 'triggers', 'tools', 'monitoring', 'logs', 'settings'] as const

export type AgentFocusTab = (typeof AGENT_FOCUS_TABS)[number]

export const AGENT_TAB_LABELS: Record<AgentFocusTab, string> = {
    chat: 'Chat',
    actions: 'To handle',
    services: 'Apps',
    mcp: 'MCP',
    skills: 'Skills',
    data: 'Database',
    memories: 'Knowledge',
    files: 'Files',
    published: 'Published',
    scheduled: 'Routines',
    triggers: 'Triggers',
    tools: 'Capabilities',
    monitoring: 'Monitoring',
    logs: 'Logs',
    settings: 'Settings',
}

// The foreman hears the tab the way the user names it, which is the label they read ("Apps",
// "Capabilities") as often as the id, so both resolve to the id.
export function resolveTab<T extends string>(value: string, labels: Record<T, string>): T | null {
    const wanted = value.trim().toLowerCase()
    const match = (Object.entries(labels) as [T, string][]).find(([id, label]) => id === wanted || label.toLowerCase() === wanted)
    return match ? match[0] : null
}
