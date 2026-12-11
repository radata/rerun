import type { CoworkerConfigAccess, WorkspaceFeature, WorkspaceFeatures, WorkspaceSearchHit } from '@rerun/contracts'

import type { AgentFocusTab } from '@/lib/board/types'

// What a tool needs of the workspace's features: a feature open, or a level of access to a coworker's
// make-up. The tools of the account's MCP server, of the Chief of Staff and of the coworkers' hub all
// read this one list; a tool missing from it needs nothing.
export type FeatureNeed = { feature: WorkspaceFeature } | { coworkerConfig: Exclude<CoworkerConfigAccess, 'hidden'> }

const feature = (name: WorkspaceFeature): FeatureNeed => ({ feature: name })
const reads: FeatureNeed = { coworkerConfig: 'view' }
const edits: FeatureNeed = { coworkerConfig: 'edit' }

const TOOL_NEEDS: Readonly<Record<string, FeatureNeed>> = {
    create_boxes: feature('createCoworkers'),
    rename_box: feature('createCoworkers'),
    delete_box: feature('createCoworkers'),
    create_agent: feature('createCoworkers'),
    delete_agent: feature('createCoworkers'),
    install_template: feature('createCoworkers'),
    install_shared_agent: feature('createCoworkers'),
    start_agent_setup: feature('createCoworkers'),

    get_agent: reads,
    update_agent: edits,
    list_skills: reads,
    get_skill: reads,
    read_skill_file: reads,
    upsert_skill: edits,
    delete_skill: edits,
    list_memories: reads,
    recall_memories: reads,
    write_memory: edits,
    update_memory: edits,
    delete_memory: edits,

    list_ai_connections: feature('aiProviders'),
    set_default_model: feature('modelPicker'),
    set_backup_models: feature('aiProviders'),

    invite_members: feature('inviteMembers'),

    list_brain_pages: feature('brain'),
    get_brain_page: feature('brain'),
    search_brain: feature('brain'),
    write_brain_page: feature('brain'),
    delete_brain_page: feature('brain'),
    list_brain_skills: feature('brain'),
    share_skill_to_brain: feature('brain'),
    set_brain_skill_audience: feature('brain'),

    list_vault: feature('vault'),
    add_vault_entry: feature('vault'),
    attach_vault_entry: feature('vault'),
    detach_vault_entry: feature('vault'),
    share_vault_entry: feature('vault'),
    rename_vault_entry: feature('vault'),
    delete_vault_entry: feature('vault'),

    list_files: feature('computer'),
    read_file: feature('computer'),

    search_connectors: feature('connectApps'),
    list_connectors: feature('connectApps'),
    list_agent_connectors: feature('connectApps'),
    attach_connector: feature('connectApps'),
    detach_connector: feature('connectApps'),
    service_search: feature('connectApps'),
    service_details: feature('connectApps'),
    service_install: feature('connectApps'),
    service_uninstall: feature('connectApps'),

    list_schedules: feature('routines'),
    upsert_schedule: feature('routines'),
    run_schedule_now: feature('routines'),
    delete_schedule: feature('routines'),
    list_triggers: feature('routines'),
    upsert_trigger: feature('routines'),
    test_trigger: feature('routines'),
    rotate_trigger_token: feature('routines'),
    delete_trigger: feature('routines'),
    trigger_url: feature('routines'),

    plan_agent_share: feature('shareLinks'),
    create_agent_share: feature('shareLinks'),
    list_agent_shares: feature('shareLinks'),
    revoke_agent_share: feature('shareLinks'),

    list_published_pages: feature('publish'),
    publish_file: feature('publish'),
    update_published_page: feature('publish'),
    unpublish_page: feature('publish'),
    unpublish_file: feature('publish'),
    list_published: feature('publish'),
    show_published: feature('publish'),
}

// Choosing a model rides along a call that is otherwise allowed: creating a coworker, a routine.
const MODEL_ARGS = ['model', 'connectionId', 'effort', 'backups'] as const
const TOOLS_WITH_MODEL_ARGS = new Set(['create_agent', 'update_agent', 'upsert_schedule', 'upsert_trigger'])

export function toolFeatureNeeds(tool: string, args: Record<string, unknown> = {}): FeatureNeed[] {
    const needs = TOOL_NEEDS[tool] ? [TOOL_NEEDS[tool]] : []
    if (TOOLS_WITH_MODEL_ARGS.has(tool) && MODEL_ARGS.some(arg => args[arg] !== undefined && args[arg] !== null)) needs.push(feature('modelPicker'))
    return needs
}

// A change to a coworker's configuration: its model is the model picker's, the rest is its make-up.
// Letting it spend on paid data without asking is neither, the card of a conversation sets it.
export const AGENT_MODEL_FIELDS: ReadonlySet<string> = new Set(['connectionId', 'provider', 'model', 'effort'])
const CONFIG_FIELDS_OPEN_TO_ALL: ReadonlySet<string> = new Set(['paidDataAlwaysAllow'])

export function agentConfigNeeds(patch: Record<string, unknown>): FeatureNeed[] {
    const fields = Object.keys(patch)
    const needs: FeatureNeed[] = []
    // Its backup models are the model picker's too, but a coworker's own make-up: they also take `edits`.
    if (fields.some(field => AGENT_MODEL_FIELDS.has(field) || field === 'backups')) needs.push(feature('modelPicker'))
    if (fields.some(field => !AGENT_MODEL_FIELDS.has(field) && !CONFIG_FIELDS_OPEN_TO_ALL.has(field))) needs.push(edits)
    return needs
}

const CONFIG_RANK: Record<CoworkerConfigAccess, number> = { hidden: 0, view: 1, edit: 2 }

export function meetsNeed(features: WorkspaceFeatures, need: FeatureNeed): boolean {
    if ('feature' in need) return features[need.feature]
    return CONFIG_RANK[features.coworkerConfig] >= CONFIG_RANK[need.coworkerConfig]
}

export function toolAllowed(features: WorkspaceFeatures, tool: string, args?: Record<string, unknown>): boolean {
    return toolFeatureNeeds(tool, args).every(need => meetsNeed(features, need))
}

// What a tab of a coworker's panel needs, for the panel itself and for the Chief of Staff opening it.
const TAB_NEEDS: Partial<Record<AgentFocusTab, FeatureNeed>> = {
    services: feature('connectApps'),
    mcp: feature('connectApps'),
    skills: reads,
    memories: reads,
    tools: reads,
    settings: reads,
    files: feature('computer'),
    published: feature('publish'),
    scheduled: feature('routines'),
    triggers: feature('routines'),
    monitoring: feature('usage'),
}

export function agentTabAllowed(features: WorkspaceFeatures, tab: AgentFocusTab): boolean {
    const need = TAB_NEEDS[tab]
    return !need || meetsNeed(features, need)
}

// A hit of the workspace search, read where the search runs and where its rows are drawn. A hit that
// names no coworker comes from what the workspace shares, which the Brain opens.
export function searchHitAllowed(features: WorkspaceFeatures, hit: WorkspaceSearchHit): boolean {
    if (hit.kind === 'brain' || hit.agentId === null) return features.brain
    if (hit.kind === 'coworker' || hit.kind === 'skill') return features.coworkerConfig !== 'hidden'
    if (hit.kind === 'file') return features.computer
    return true
}
