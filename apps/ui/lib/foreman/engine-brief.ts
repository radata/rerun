import { FULL_ACCESS, type CheckinReason, type ForemanBrief, type ForemanToolGroup, type ForemanToolSpec, type WorkspaceFeatures } from '@rerun/contracts'

import { toolAllowed } from '@/lib/workspace/feature-tools'

import { isMobileApp, type ForemanState } from './phase'
import { foremanCheckinInstructions } from './checkin-prompt'
import { foremanEngineInstructions } from './prompt'
import { FOREMAN_BOX_TOOL_DEFS, FOREMAN_BRAIN_SKILL_TOOL_NAMES, FOREMAN_CLIENT_TOOL_DEFS, FOREMAN_DOCS_TOOL_DEFS, FOREMAN_INBOX_TOOL_DEFS, FOREMAN_MCP_TOOL_NAMES, FOREMAN_ONBOARDING_TOOL_DEFS, FOREMAN_SELF_TOOL_DEFS, FOREMAN_VAULT_TOOL_DEFS, FOREMAN_VAULT_TOOL_NAMES, accountToolDef, type ForemanClientToolName, type ForemanToolDef } from './tool-defs'

// The belt of the foreman that runs on the engine. Everything the hub executes goes through
// POST /api/hub; the board gestures only reach the browser, as transient data parts, so nothing
// here waits on the user except the engine's own ask_user and request_approval. Its files, shell,
// web and sub-agents are the engine's own builtins, not declared here.
//
// Left out on purpose: the widgets (a plan card, a checkout), which the engine cannot render, the
// attachment tools, since a file sent to it lands in its own workspace where its fs_ tools already
// read it, and the onboarding writes (profile, needs), which belong to a person going through
// it on the hub, never to the foreman that takes over once the team is built.

const ENGINE_INTENT_TOOL_NAMES = new Set<ForemanClientToolName>(['focus_agent', 'show_agents', 'open_settings', 'open_connector_setup', 'open_template_card', 'recenter_board', 'open_brain_page'])
const VAULT_INTENT_TOOL_NAMES = new Set<ForemanClientToolName>(['open_vault'])

export const FOREMAN_ENGINE_ONBOARDING_TOOL_NAMES: ReadonlySet<string> = new Set(['analyze_website', 'list_templates', 'install_template', 'install_shared_agent', 'start_agent_setup'])

// createAgent and createBoxes read then write without a transaction: two in the same step would
// take the same handle, the same cell, or the same free slot of the plan. An install creates agents
// the same way.
const SERIAL_TOOL_NAMES = new Set<string>(['create_agent', 'create_boxes', 'install_template', 'install_shared_agent', 'invite_members'])

// The foreman holds a database of its own under the engine's db_query and db_execute, the names every
// coworker has: the account tools that reach a coworker's database take another name on its belt, so
// neither replaces the other. The account MCP server keeps the original names.
const BELT_NAMES: Readonly<Record<string, string>> = { db_query: 'coworker_db_query', db_execute: 'coworker_db_execute' }
const ACCOUNT_NAMES: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(BELT_NAMES).map(([account, belt]) => [belt, account]))
const RENAMED_MENTION = /(?<!\w)(db_query|db_execute)(?!\w)/g

export function accountToolNameOf(beltName: string): string {
    return ACCOUNT_NAMES[beltName] ?? beltName
}

function onBelt(def: ForemanToolDef): ForemanToolDef {
    return { ...def, name: BELT_NAMES[def.name] ?? def.name, description: def.description.replace(RENAMED_MENTION, name => BELT_NAMES[name]) }
}

const HUB_TOOL_DEFS: ForemanToolDef[] = [...FOREMAN_MCP_TOOL_NAMES.map(accountToolDef), ...FOREMAN_BOX_TOOL_DEFS, ...FOREMAN_DOCS_TOOL_DEFS, ...FOREMAN_SELF_TOOL_DEFS, ...FOREMAN_INBOX_TOOL_DEFS, ...FOREMAN_ONBOARDING_TOOL_DEFS.filter(def => FOREMAN_ENGINE_ONBOARDING_TOOL_NAMES.has(def.name))].map(onBelt)

// The account MCP server tells an outside assistant that signing in stays in the app. The Chief of
// Staff adds through add_vault_entry and opens the Vault on what is left for the user.
const VAULT_ADDING_IN_THE_APP = 'Signing an entry in and typing its credentials happen in the Rerun app (workspace menu, Vault), never here: add_vault_entry adds an app or a custom MCP server without any.'
const VAULT_ADDING_BY_THE_FOREMAN = 'Nothing is ever typed here: add an entry with add_vault_entry, a key with request_secret and its vault option, and open_vault on one that waits on a sign-in.'

function foremanVaultDef(def: ForemanToolDef): ForemanToolDef {
    return { ...def, description: def.description.replace(VAULT_ADDING_IN_THE_APP, VAULT_ADDING_BY_THE_FOREMAN) }
}

const VAULT_HUB_TOOL_DEFS: ForemanToolDef[] = [...FOREMAN_VAULT_TOOL_NAMES.map(accountToolDef).map(foremanVaultDef), ...FOREMAN_VAULT_TOOL_DEFS]

// A box with ENGINE_CAPABILITY_SERVICE_TARGET keeps the agentId of suggest_service: a paid app goes to
// its coworker from a card in the chat. An older one drops it, so the Vault stays the way in.
const PAID_APP_FROM_THE_VAULT = 'A paid app (LinkedIn Pro, WhatsApp Pro) is not added here: open_vault without an entry, and they add it from there.'
const PAID_APP_FROM_A_CARD = 'A paid app (LinkedIn Pro, WhatsApp Pro) is not added here: offer it with suggest_service, with the agentId of the coworker that needs it, and the user picks or adds its account on the card.'
const PAID_APP_ON_A_COWORKER = "A paid app (LinkedIn Pro, WhatsApp Pro) is never attached here: offer it with suggest_service and the coworker's agentId, and the user picks its account on the card in this chat."

function withServiceTarget(def: ForemanToolDef): ForemanToolDef {
    return { ...def, description: def.description.replace(PAID_APP_FROM_THE_VAULT, PAID_APP_FROM_A_CARD) }
}

const BRAIN_SKILL_HUB_TOOL_DEFS: ForemanToolDef[] = FOREMAN_BRAIN_SKILL_TOOL_NAMES.map(accountToolDef)

// What the box can take beyond the belt every box takes: `vault` is a box with ENGINE_CAPABILITY_FOREMAN_VAULT,
// `brainSkills` one with ENGINE_CAPABILITY_BRAIN_SKILL_AUDIENCE,
// `serviceTarget` one with ENGINE_CAPABILITY_SERVICE_TARGET.
export type ForemanBoxFeatures = { vault?: boolean; brainSkills?: boolean; serviceTarget?: boolean }

function hubToolDefs({ vault = false, brainSkills = false, serviceTarget = false }: ForemanBoxFeatures): ForemanToolDef[] {
    const defs = [...HUB_TOOL_DEFS, ...(brainSkills ? BRAIN_SKILL_HUB_TOOL_DEFS : []), ...(vault ? VAULT_HUB_TOOL_DEFS : [])]
    return serviceTarget ? defs.map(withServiceTarget) : defs
}

// The tools the hub runs for a box, whatever it can take: a turn the box started on an older brief
// still reaches them.
export const FOREMAN_ENGINE_HUB_TOOL_NAMES: ReadonlySet<string> = new Set([...HUB_TOOL_DEFS, ...BRAIN_SKILL_HUB_TOOL_DEFS, ...VAULT_HUB_TOOL_DEFS].map(def => def.name))

// What a check-in may call on the hub: reads, nothing that creates, changes, sends or runs anything.
// Named one by one, so a tool added to the belt stays out of a check-in until someone puts it here.
export const FOREMAN_READ_TOOL_NAMES: ReadonlySet<string> = new Set([
    'list_spaces',
    'list_agents',
    'get_team_status',
    'get_agent',
    'list_ai_connections',
    'list_skills',
    'get_skill',
    'read_skill_file',
    'list_brain_skills',
    'list_schedules',
    'list_runs',
    'get_run',
    'list_triggers',
    'search_connectors',
    'list_agent_connectors',
    'list_connectors',
    'list_tables',
    'coworker_db_query',
    'list_space_tables',
    'space_db_query',
    'list_agent_shares',
    'search_docs',
    'list_pending_cards',
    'list_vault',
])

// The hub tools the engine does not send on every step: the Chief of Staff finds them with tool_search
// and runs them with tool_call. Two kinds of group go here, each one whole:
// - the twin of an engine family that is itself on demand (its own schedule_, trigger_ and app catalog
//   tools): left in the list beside a twin the model cannot see, the hub tool gets used in its place,
//   on the wrong coworker;
// - a group few conversations need (a month of calls, RER-616: under one run in ten).
// A board gesture is never here: it only works called right away.
export const FOREMAN_ON_DEMAND_GROUPS: readonly ForemanToolGroup[] = [
    {
        name: 'coworker_schedules',
        description: 'The scheduled tasks of any coworker of the workspace, named by its id: list them, create or change one, run one now, delete one. Your own scheduled tasks are the schedule_ tools.',
        tools: ['list_schedules', 'upsert_schedule', 'run_schedule_now', 'delete_schedule'],
    },
    {
        name: 'coworker_triggers',
        description: 'The webhook triggers of any coworker of the workspace, named by its id: list them, create or change one, test one, give one a new token, delete one. Your own triggers are the trigger_ tools.',
        tools: ['list_triggers', 'upsert_trigger', 'test_trigger', 'rotate_trigger_token', 'delete_trigger'],
    },
    {
        name: 'coworker_apps',
        description: 'The apps of a coworker: search the catalog, list what a coworker has, attach an app to it or detach one. Your own apps are the rerun_hub_service_ tools.',
        tools: ['search_connectors', 'list_connectors', 'list_agent_connectors', 'attach_connector', 'detach_connector'],
    },
    {
        name: 'shares',
        description: 'Share a coworker as a template other workspaces install: check what a share would carry, create it, list the shares, revoke one.',
        tools: ['plan_agent_share', 'create_agent_share', 'list_agent_shares', 'revoke_agent_share'],
    },
    {
        name: 'vault',
        description: 'The Vault of the workspace, where the apps, keys and MCP servers of the coworkers are kept: list its entries, add one, attach one to a coworker or detach it, share, rename or delete one.',
        tools: ['list_vault', 'add_vault_entry', 'attach_vault_entry', 'detach_vault_entry', 'share_vault_entry', 'rename_vault_entry', 'delete_vault_entry'],
    },
]

// Only the tools this brief carries, and no group left empty: a box without the Vault has no vault group.
function toolsOnDemand(tools: ForemanToolSpec[], { serviceTarget = false }: ForemanBoxFeatures): ForemanToolGroup[] {
    const held = new Set(tools.filter(tool => tool.kind === 'hub').map(tool => tool.name))
    return FOREMAN_ON_DEMAND_GROUPS.map(group => ({ ...group, description: serviceTarget && group.name === 'coworker_apps' ? `${group.description} ${PAID_APP_ON_A_COWORKER}` : group.description, tools: group.tools.filter(name => held.has(name)) })).filter(group => group.tools.length > 0)
}

function spec(def: ForemanToolDef, kind: ForemanToolSpec['kind']): ForemanToolSpec {
    return { name: def.name, description: def.description, inputSchema: def.inputSchema as Record<string, unknown>, kind, serial: SERIAL_TOOL_NAMES.has(def.name) }
}

// The brief of a check-in: its charter, and only the hub tools that read. No board gesture: nobody
// is watching.
export function foremanCheckinBrief(state: ForemanState, reason: CheckinReason, features: ForemanBoxFeatures = {}): ForemanBrief {
    return {
        instructions: foremanCheckinInstructions(state, reason),
        tools: hubToolDefs(features)
            .filter(def => FOREMAN_READ_TOOL_NAMES.has(def.name))
            .map(def => spec(def, 'hub')),
    }
}

// `allowed`: what the organization that runs the workspace leaves its client; a tool it closed is
// refused by the hub anyway, so the Chief of Staff is not handed it to offer.
// `planCard`: the turn is read where the plan card is drawn (drawsPlanCard), so offer_subscription is on the belt.
export function foremanEngineBrief(state: ForemanState, options: { greeting?: boolean; typed?: boolean; allowed?: WorkspaceFeatures; planCard?: boolean } & ForemanBoxFeatures = {}): ForemanBrief {
    const allowed = options.allowed ?? FULL_ACCESS
    const tools = [...hubToolDefs(options).filter(def => toolAllowed(allowed, def.name)).map(def => spec(def, 'hub')), ...FOREMAN_CLIENT_TOOL_DEFS.filter(def => ENGINE_INTENT_TOOL_NAMES.has(def.name) || (options.planCard && def.name === 'offer_subscription') || (options.vault && !isMobileApp(state) && VAULT_INTENT_TOOL_NAMES.has(def.name))).map(def => spec(def, 'intent'))]
    return { instructions: foremanEngineInstructions(state, options), tools, toolsOnDemand: toolsOnDemand(tools, options) }
}
