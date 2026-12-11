'use client'

import { FOREMAN_AGENT_ID, FULL_ACCESS, type WorkspaceFeature, type WorkspaceFeatures } from '@rerun/contracts'

import { readAgentPicks } from '@/components/foreman/widgets/agent-picks'
import { openAgentPick } from '@/components/foreman/widgets/AgentPickerCard'
import { AGENT_SHEET_VIEWS, agentSheetViewOf, isAgentViewTab } from '@/lib/board/agent-sheet-views'
import { AGENT_TAB_LABELS, resolveTab, type AgentFocusTab } from '@/lib/board/types'
import { isSubscriptionOfferMoment } from '@/lib/foreman/subscription-offer'
import { isForemanClientTool, type ForemanClientToolName } from '@/lib/foreman/tool-defs'
import { SETTINGS_PANEL_LABELS, type SettingsPanel } from '@/lib/settings/panels'
import { agentTabAllowed } from '@/lib/workspace/feature-tools'
import { useAccountStore } from '@/stores/account.store'
import { useBillingStore } from '@/stores/billing.store'
import { useBoardStore } from '@/stores/board.store'
import { FOREMAN_AGENT_SCREENS, showForemanCardScreen, useForemanStore } from '@/stores/foreman.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useShortcutsStore } from '@/stores/shortcuts.store'
import { useTemplateFlowStore } from '@/stores/template-flow.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'

// The other half of lib/foreman/tool-defs.ts: the tools the server declares but cannot run. Each
// one is an action the user already has under the mouse, so they go through the board store rather
// than a second write path.

type ToolOutput = { ok: true; note?: string } | { ok: false; error: string }

// What the workspace menu knows and a tool call does not: which of its sections exist here. The
// session lives in a React context, so the caller reads it and hands it over.
// `vaultOpen`: the workspace menu opens the Vault only on an active plan or trial.
// `managed`: an organization runs the workspace and handles its plan.
// `features`: what that organization leaves its client, all of it when left out.
// `simpleView`: the chat sits in the middle of the Simple view, so its own card opens beside it.
export type ForemanClientGates = { apiEntitled: boolean; isAdmin: boolean; vaultOpen: boolean; managed?: boolean; features?: WorkspaceFeatures; simpleView?: boolean }

const PANEL_FEATURES: Partial<Record<SettingsPanel, WorkspaceFeature>> = {
    billing: 'billing',
    ai_providers: 'aiProviders',
    api_keys: 'apiKeys',
    knowledge_base: 'brain',
}

const CLOSED_BY_ORGANIZATION = 'is switched off in this workspace by the team that runs it. Say so in one line, without offering a way around it.'

function unknownTab(requested: string, labels: Record<string, string>, noun = 'tab'): string {
    const choices = Object.entries(labels).map(([id, label]) => `${id} ("${label}")`)
    return `Unknown ${noun} "${requested}". Pick one of: ${choices.join(', ')}.`
}

// The Chief of Staff has no tile on the board: its tabs are the screens of its own card (RER-973).
function focusOwnCard(tab: AgentFocusTab, simpleView: boolean): ToolOutput {
    const foreman = useForemanStore.getState()
    if (!isAgentViewTab(tab)) {
        foreman.setCardScreen(null)
        foreman.setTab('assistant')
        return { ok: true, note: 'Your own conversation is in front of the user.' }
    }
    if (!foreman.hasCard) return { ok: false, error: 'Your own card has no screens on this engine. Say so in one line, and show what they asked for in the chat instead.' }
    const screenOpener: AgentFocusTab = AGENT_SHEET_VIEWS[agentSheetViewOf(tab)][0]
    // The card itself, rather than nothing: the engine already told the model it opened.
    if (!foreman.hasAgentScreens && (FOREMAN_AGENT_SCREENS as readonly AgentFocusTab[]).includes(screenOpener)) {
        showForemanCardScreen(null, simpleView)
        return { ok: false, error: `Your own ${AGENT_TAB_LABELS[tab]} screen does not open on this engine yet. Say so in one line.` }
    }
    showForemanCardScreen(tab, simpleView)
    return { ok: true, note: `Your own card is open on its ${AGENT_TAB_LABELS[tab]} screen in front of the user.` }
}

function arg(input: unknown, key: string): unknown {
    return input && typeof input === 'object' ? (input as Record<string, unknown>)[key] : undefined
}

function asString(input: unknown, key: string): string | null {
    const value = arg(input, key)
    return typeof value === 'string' && value ? value : null
}

export function runForemanClientTool(name: ForemanClientToolName, input: unknown, gates: ForemanClientGates): ToolOutput {
    const board = useBoardStore.getState()
    const features = gates.features ?? FULL_ACCESS

    switch (name) {
        case 'focus_agent': {
            const agentId = asString(input, 'agentId')
            const requested = asString(input, 'tab') ?? 'chat'
            if (!agentId) return { ok: false, error: 'focus_agent needs agentId.' }
            const tab = resolveTab(requested, AGENT_TAB_LABELS)
            if (!tab) return { ok: false, error: unknownTab(requested, AGENT_TAB_LABELS) }
            if (!agentTabAllowed(features, tab)) return { ok: false, error: `The ${AGENT_TAB_LABELS[tab]} tab ${CLOSED_BY_ORGANIZATION}` }
            if (agentId === FOREMAN_AGENT_ID) return focusOwnCard(tab, gates.simpleView ?? false)
            openAgentPick({ agentId, tab, conversationId: asString(input, 'conversationId'), runId: asString(input, 'runId') })
            return { ok: true }
        }

        case 'show_agents': {
            const agentIds = readAgentPicks(input).map(pick => pick.agentId)
            if (agentIds.length === 0) return { ok: false, error: 'show_agents needs at least one agentId.' }
            const unknown = agentIds.filter(agentId => !board.agents.some(agent => agent.id === agentId))
            if (unknown.length === agentIds.length) return { ok: false, error: 'None of these ids is a coworker on the board. Take them from the board map.' }
            const shown = 'The list is under your message and nothing opened: they click a row to go there, so do not write the names out again.'
            return { ok: true, note: unknown.length ? `${shown} Left out, no such coworker on the board: ${unknown.join(', ')}.` : shown }
        }

        case 'open_settings': {
            const requested = asString(input, 'panel')
            if (!requested) return { ok: false, error: 'open_settings needs panel.' }
            const panel = resolveTab(requested, SETTINGS_PANEL_LABELS)
            if (!panel) return { ok: false, error: unknownTab(requested, SETTINGS_PANEL_LABELS, 'panel') }
            const panelFeature = PANEL_FEATURES[panel]
            if (panelFeature && !features[panelFeature]) return { ok: false, error: `The ${SETTINGS_PANEL_LABELS[panel]} panel ${CLOSED_BY_ORGANIZATION}` }
            if ((panel === 'workspace' || panel === 'api_keys') && !gates.isAdmin) {
                return { ok: false, error: `Only an admin of the workspace can open the ${SETTINGS_PANEL_LABELS[panel]} panel, and this user is a member. Say so, and suggest they ask an admin.` }
            }
            if (gates.managed && panel === 'billing') {
                return { ok: false, error: 'This workspace has no billing panel: its plan, its credits and its payments are handled by the team that runs it. Say so in one line.' }
            }
            if (gates.managed && panel === 'api_keys' && !gates.apiEntitled) {
                return { ok: false, error: 'This workspace is paused, so its API keys and MCP client are closed. Say so, and that the team that runs it can bring it back.' }
            }
            if (panel === 'api_keys' && !gates.apiEntitled) {
                return { ok: false, error: 'API keys and the MCP client need an active subscription, and this workspace has none. Say so, and offer to open the billing panel instead.' }
            }
            switch (panel) {
                case 'workspace':
                case 'members':
                case 'api_keys':
                case 'ai_providers':
                case 'knowledge_base':
                    useWorkspaceSettingsStore.getState().openWorkspacePanel(panel)
                    break
                case 'billing':
                    useBillingStore.getState().openBilling(undefined, 'foreman')
                    break
                case 'notifications':
                    useNotificationsStore.getState().openNotifications()
                    break
                case 'shortcuts':
                    useShortcutsStore.getState().openShortcuts()
                    break
                case 'delete_account':
                    useAccountStore.getState().openAccount('delete')
                    break
            }
            return { ok: true, note: `The ${SETTINGS_PANEL_LABELS[panel]} panel is open in front of the user. They set it themselves from there, so wait for them rather than walking them through it.` }
        }

        case 'open_brain_page': {
            if (!features.brain) return { ok: false, error: `The Brain ${CLOSED_BY_ORGANIZATION}` }
            const settings = useWorkspaceSettingsStore.getState()
            const slug = asString(input, 'slug')
            if (arg(input, 'proposals') === true) settings.openKnowledgeBase('proposals')
            else if (slug) settings.openBrainPage(slug)
            else settings.openKnowledgeBase('company')
            return { ok: true, note: 'The Brain is open in front of the user.' }
        }

        case 'open_connector_setup': {
            const agentId = asString(input, 'agentId')
            const slug = asString(input, 'slug')
            if (!agentId || !slug) return { ok: false, error: 'open_connector_setup needs agentId and slug.' }
            if (!features.connectApps) return { ok: false, error: `Connecting apps ${CLOSED_BY_ORGANIZATION}` }
            return { ok: true, note: `A row leading to the Apps tab is under your message. Tell them to connect ${slug} from there, and do not ask for the credential yourself.` }
        }

        case 'offer_subscription': {
            if (!isSubscriptionOfferMoment(arg(input, 'moment'))) return { ok: false, error: 'offer_subscription needs moment: first_coworker or low_credit.' }
            return { ok: true, note: 'The card is under your message and nothing opened: they pick a plan there or answer "Not now", so do not list the plans yourself.' }
        }

        case 'open_vault': {
            if (!features.vault) return { ok: false, error: `The Vault ${CLOSED_BY_ORGANIZATION}` }
            if (!gates.vaultOpen) return { ok: false, error: 'The Vault opens on an active plan or trial, and this workspace has none. Say so, and offer to open the billing panel instead.' }
            const entryId = asString(input, 'entryId')
            useWorkspaceSettingsStore.getState().openVault(entryId ?? undefined)
            return { ok: true, note: entryId ? 'The Vault is open on that entry in front of the user. They sign in or type the key there themselves: say in one line what to do, then wait.' : 'The Vault is open in front of the user. Wait for them rather than walking them through it.' }
        }

        case 'open_template_card': {
            const slug = asString(input, 'slug')
            if (!slug) return { ok: false, error: 'open_template_card needs slug.' }
            useTemplateFlowStore.getState().openLink(slug)
            return { ok: true, note: 'The template card is open in front of the user. They install it from there; wait for them rather than narrating the steps.' }
        }

        case 'recenter_board': {
            board.recenterBoard()
            return { ok: true, note: 'The board is framed on everything it holds. Say what you built, not that you moved the camera.' }
        }
    }
}

export { isForemanClientTool }
export type { ForemanClientToolName }
