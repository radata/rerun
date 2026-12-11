import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FOREMAN_AGENT_ID } from '@rerun/contracts'

import type { ForemanClientGates } from './foremanClientTools'

const mocks = vi.hoisted(() => ({ openWorkspacePanel: vi.fn(), openVault: vi.fn(), openBilling: vi.fn(), focusAgentOnBoard: vi.fn(), selectAgent: vi.fn() }))

vi.mock('@/stores/workspace-settings.store', () => ({ useWorkspaceSettingsStore: { getState: () => ({ openWorkspacePanel: mocks.openWorkspacePanel, openVault: mocks.openVault }) } }))
vi.mock('@/stores/billing.store', () => ({ useBillingStore: { getState: () => ({ openBilling: mocks.openBilling }) } }))
vi.mock('@/stores/board.store', () => ({ useBoardStore: { getState: () => ({ agents: [], focusAgentOnBoard: mocks.focusAgentOnBoard, selectAgent: mocks.selectAgent, selectSpace: vi.fn() }) } }))
vi.mock('@/stores/account.store', () => ({ useAccountStore: { getState: () => ({}) } }))
vi.mock('@/stores/notifications.store', () => ({ useNotificationsStore: { getState: () => ({}) } }))
vi.mock('@/stores/shortcuts.store', () => ({ useShortcutsStore: { getState: () => ({}) } }))
vi.mock('@/stores/template-flow.store', () => ({ useTemplateFlowStore: { getState: () => ({}) } }))

const { runForemanClientTool } = await import('./foremanClientTools')
const { useForemanStore } = await import('@/stores/foreman.store')
const { useSimpleDetailsStore } = await import('@/stores/simple-details.store')

const admin = { apiEntitled: true, isAdmin: true, vaultOpen: true }
const member = { ...admin, isAdmin: false }

describe('open_settings', () => {
    beforeEach(() => vi.clearAllMocks())

    // The workspace menu greys these two for a member: the foreman's door has to be shut the same way,
    // or the dialog opens with buttons the server then refuses.
    it('refuses the workspace settings and the API keys to a member, with a reason the foreman can say', () => {
        for (const panel of ['workspace', 'api_keys']) {
            const out = runForemanClientTool('open_settings', { panel }, member)
            expect(out.ok).toBe(false)
            expect(out.ok ? '' : out.error).toContain('Only an admin')
        }
        expect(mocks.openWorkspacePanel).not.toHaveBeenCalled()
    })

    it('still opens the members and the AI providers to a member, and everything to an admin', () => {
        expect(runForemanClientTool('open_settings', { panel: 'members' }, member).ok).toBe(true)
        expect(runForemanClientTool('open_settings', { panel: 'ai_providers' }, member).ok).toBe(true)
        expect(runForemanClientTool('open_settings', { panel: 'api_keys' }, admin).ok).toBe(true)
        expect(mocks.openWorkspacePanel.mock.calls.map(call => call[0])).toEqual(['members', 'ai_providers', 'api_keys'])
    })
})

describe('open_vault', () => {
    beforeEach(() => vi.clearAllMocks())

    it('opens the Vault on the entry it names, or on its list', () => {
        expect(runForemanClientTool('open_vault', { entryId: 'item-notion' }, member).ok).toBe(true)
        expect(runForemanClientTool('open_vault', {}, member).ok).toBe(true)
        expect(mocks.openVault.mock.calls).toEqual([['item-notion'], [undefined]])
    })

    // The workspace menu greys the Vault without a plan.
    it('stays shut without a plan, with a reason the foreman can say', () => {
        const out = runForemanClientTool('open_vault', { entryId: 'item-notion' }, { ...admin, vaultOpen: false })
        expect(out.ok ? '' : out.error).toContain('active plan')
        expect(mocks.openVault).not.toHaveBeenCalled()
    })
})

// The Chief of Staff is not a tile of the board: a tab of its own lives on its card (RER-973).
describe('focus_agent on the Chief of Staff', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        useForemanStore.setState({ open: true, tab: 'assistant', cardScreen: null, hasCard: true, hasAgentScreens: true })
        useSimpleDetailsStore.setState({ wanted: false })
    })

    const focusSelf = (tab: string, gates: ForemanClientGates = admin) => runForemanClientTool('focus_agent', { agentId: FOREMAN_AGENT_ID, tab }, gates)

    it('opens its own card on the screen asked for, never a board panel', () => {
        expect(focusSelf('skills').ok).toBe(true)
        expect(useForemanStore.getState()).toMatchObject({ cardScreen: 'skills', tab: 'routines' })
        expect(mocks.focusAgentOnBoard).not.toHaveBeenCalled()
    })

    it('opens the card beside the chat in the Simple view', () => {
        expect(focusSelf('skills', { ...admin, simpleView: true }).ok).toBe(true)
        expect(useForemanStore.getState()).toMatchObject({ cardScreen: 'skills', tab: 'assistant' })
        expect(useSimpleDetailsStore.getState().wanted).toBe(true)
    })

    it('takes the middle back from a coworker in the Simple view', () => {
        useForemanStore.setState({ open: false })
        expect(focusSelf('skills', { ...admin, simpleView: true }).ok).toBe(true)
        expect(useForemanStore.getState()).toMatchObject({ open: true, cardScreen: 'skills' })
        expect(mocks.selectAgent).toHaveBeenCalledWith(null)
        expect(useSimpleDetailsStore.getState().wanted).toBe(true)
    })

    it('opens the parked column to show its card', () => {
        useForemanStore.setState({ open: false })
        focusSelf('files')
        expect(useForemanStore.getState()).toMatchObject({ open: true, cardScreen: 'files', tab: 'routines' })
    })

    it('brings its own conversation back for the chat', () => {
        useForemanStore.setState({ tab: 'routines', cardScreen: 'skills' })
        expect(focusSelf('chat').ok).toBe(true)
        expect(useForemanStore.getState()).toMatchObject({ cardScreen: null, tab: 'assistant' })
    })

    it('shows the card itself when its engine does not open that screen yet', () => {
        useForemanStore.setState({ open: false, hasAgentScreens: false })
        expect(focusSelf('settings').ok).toBe(false)
        expect(useForemanStore.getState()).toMatchObject({ open: true, cardScreen: null, tab: 'routines' })
    })

    it('says so when its engine keeps no card', () => {
        useForemanStore.setState({ hasCard: false, hasAgentScreens: false })
        const out = focusSelf('skills')
        expect(out.ok ? '' : out.error).toContain('no screens')
        expect(useForemanStore.getState().cardScreen).toBeNull()
    })
})
