// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CLAUDE_DEFAULT, modelContext, FOLLOWS_CLAUDE, view, settle, mount, unmount, openPicker, pickModel, carried, REIMPORT_TIMEOUT } from './ModelSelector.harness'

const mocks = await vi.hoisted(async () => (await import('./ModelSelector.harness')).createModelSelectorMocks())

vi.mock('@/app/api/_actions/agent.actions', async () => (await import('./ModelSelector.harness')).agentActionsMock(mocks))
vi.mock('@/app/api/_actions/workspace-connection.actions', async () => (await import('./ModelSelector.harness')).connectionActionsMock(mocks))
vi.mock('@/supabase/session/SessionProvider', async () => (await import('./ModelSelector.harness')).sessionMock(mocks))
vi.mock('@rerun/analytics/client', () => ({ track: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@rerun/cloud/billing', async () => (await import('./ModelSelector.harness')).billingMock())
vi.mock('@/hooks/useBoxAccess', async () => (await import('./ModelSelector.harness')).boxAccessMock(mocks))
vi.mock('@/stores/board.store', async () => (await import('./ModelSelector.harness')).boardStoreMock(mocks))

// The usage limit notice opens the picker so the stopped turn goes on with the model picked there.
// Any other way of changing the model must not send a turn the user never asked for.
describe('ModelSelector opened by a notice', REIMPORT_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        unmount()
    })

    async function requestPicker(pickerKey: string) {
        const { useModelPickerStore } = await import('@/stores/model-picker.store')
        await act(async () => useModelPickerStore.getState().request(pickerKey))
        await settle()
    }

    it('says a model was picked in a picker the notice opened', async () => {
        const onPicked = vi.fn()
        await mount('noticed', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await pickModel('Opus 5.5')
        expect(onPicked).toHaveBeenCalledTimes(1)
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('noticed', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
    })

    it('waits for the coworker to follow the Box before saying the Box default was picked', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        let saveConfig!: (result: { success: boolean }) => void
        mocks.updateAgentConfigAction.mockReturnValue(new Promise(resolve => (saveConfig = resolve)))
        const onPicked = vi.fn()
        await mount('pinned', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await pickModel('Workspace default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('pinned', { connectionId: null, provider: null, model: null })
        expect(onPicked).not.toHaveBeenCalled()
        await act(async () => saveConfig({ success: true }))
        await settle()
        expect(onPicked).toHaveBeenCalledTimes(1)
    })

    it('stays quiet for a model picked in a picker opened by hand', async () => {
        const onPicked = vi.fn()
        await mount('by-hand', undefined, { pickerKey: 'tab-1', onPicked })
        await openPicker()
        await pickModel('Opus 5.5')
        expect(onPicked).not.toHaveBeenCalled()
    })

    it('stays quiet when the notice picker closes without a pick and a model is picked later', async () => {
        const onPicked = vi.fn()
        await mount('dismissed', undefined, { pickerKey: 'tab-1', onPicked })
        await requestPicker('tab-1')
        await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
        await settle()
        expect(document.querySelector('[role="option"]')).toBeNull()
        await openPicker()
        await pickModel('Opus 5.5')
        expect(onPicked).not.toHaveBeenCalled()
    })

    it('stays quiet when it repoints a pin that no longer resolves', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'gone', model: 'gpt-6-astra', resolvedConnectionId: 'gone', resolvedModel: 'gpt-6-astra' }))
        const onPicked = vi.fn()
        await mount('repointed', undefined, { pickerKey: 'tab-1', onPicked })
        expect(await carried('repointed')).toEqual({ connectionId: 'claude-1', model: 'claude-sonnet-5-5', effort: null })
        expect(onPicked).not.toHaveBeenCalled()
    })
})

// The settings icon of a model row opens the Reasoning submenu; a level picked there picks the row
// with it. A model that takes no effort (the Rerun tiers) has no icon at all.
describe('ModelSelector reasoning effort', REIMPORT_TIMEOUT, () => {
    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.updateAgentConfigAction.mockReset()
        mocks.updateAgentConfigAction.mockResolvedValue({ success: true })
    })
    afterEach(() => {
        unmount()
    })

    const pill = () => view().querySelector('button')!.textContent

    async function pickEffort(model: string, level: string) {
        const gear = document.querySelector<HTMLButtonElement>(`button[aria-label="Reasoning of ${model}"]`)
        expect(gear).not.toBeNull()
        await act(async () => gear!.click())
        await settle()
        const option = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => !view().contains(button) && button.textContent?.startsWith(level) && button.querySelector('svg'))
        expect(option).toBeDefined()
        await act(async () => option!.click())
        await settle()
    }

    it('offers a level on the Claude models and none on the Rerun tiers', async () => {
        await mount('icons')
        await openPicker()
        const gears = [...document.querySelectorAll('button[aria-label^="Reasoning of"]')].map(button => button.getAttribute('aria-label'))
        expect(gears).toEqual(['Reasoning of Sonnet 5.5', 'Reasoning of Opus 5.5'])
    })

    it('saves the model with the level as the coworker model, and the pill says it', async () => {
        await mount('high')
        await openPicker()
        await pickEffort('Opus 5.5', 'High')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('high', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: 'high' })
        expect(pill()).toContain('Opus 5.5 · High')
    })

    it("lists the model's native levels, and saves the one picked as the coworker's", async () => {
        await mount('native-levels')
        await openPicker()
        await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Reasoning of Opus 5.5"]')!.click())
        await settle()
        const menu = [...document.querySelectorAll('p')].find(title => title.textContent === 'Reasoning')!.parentElement!
        const levels = [...menu.querySelectorAll('button')].map(button => button.querySelector('span')?.textContent)
        expect(levels).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max'])
        const max = [...menu.querySelectorAll<HTMLButtonElement>('button')].find(button => button.querySelector('span')?.textContent === 'Max')!
        await act(async () => max.click())
        await settle()
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('native-levels', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: 'max' })
        expect(pill()).toContain('Opus 5.5 · Max')
    })

    // The level sits by the model's name: in the settings button it widened it out of the column the
    // other rows keep it in.
    it('writes the picked level by the name, not in the settings button', async () => {
        await mount('level-label')
        await openPicker()
        await pickEffort('Opus 5.5', 'High')
        await openPicker()
        const gear = document.querySelector<HTMLButtonElement>('button[aria-label="Reasoning of Opus 5.5"]')!
        expect(gear.textContent).toBe('')
        expect(gear.closest('[data-slot="command-item"]')!.textContent).toContain('High')
    })

    // An engine older than the setting answers 403 to the field on the Chief of Staff.
    it('sends no effort on the Default level when none was saved, and keeps the bare name', async () => {
        await mount('default-level')
        await openPicker()
        await pickEffort('Opus 5.5', 'Default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('default-level', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude' })
        expect(pill()).not.toContain('·')
    })

    it('clears a saved level when Default is picked', async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'low', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        await mount('unlevel')
        await openPicker()
        await pickEffort('Opus 5.5', 'Default')
        expect(mocks.updateAgentConfigAction).toHaveBeenCalledWith('unlevel', { connectionId: 'claude-1', model: 'claude-opus-5-5', provider: 'claude', effort: null })
    })

    it("shows the coworker's own level when the conversation picked nothing", async () => {
        mocks.getAgentContextAction.mockResolvedValue(modelContext({ connectionId: 'claude-1', model: 'claude-opus-5-5', effort: 'low', resolvedConnectionId: 'claude-1', resolvedModel: 'claude-opus-5-5' }))
        await mount('pinned-level')
        expect(pill()).toContain('Opus 5.5 · Low')
        expect(await carried('pinned-level')).toEqual({})
    })
})

// A lifetime plan carries no Rerun credit: its Rerun models stay in sight, greyed with the reason,
// instead of running into a refusal that says the credit ran out (RER-498).
describe('ModelSelector on a plan without Rerun credit', REIMPORT_TIMEOUT, () => {
    const rerunRows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(item => /rerun/i.test(item.getAttribute('data-value') ?? ''))

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
    })
    afterEach(() => {
        unmount()
        mocks.workspace = null
    })

    it('greys the Rerun models of a lifetime workspace', async () => {
        mocks.workspace = { id: 1, plan: 'lifetime', subscription_status: 'active', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }
        await mount('lifetime')
        await openPicker()
        expect(rerunRows().length).toBeGreaterThan(0)
        for (const row of rerunRows()) expect(row.getAttribute('aria-disabled')).toBe('true')
        expect(document.body.textContent).toContain('Not included')
    })

    // RER-502: a client of an agency has no plan, only an agency that gave it no credit.
    it('says so in the words of a workspace its organization never gave credit', async () => {
        mocks.workspace = { id: 1, plan: 'organization', organization_id: 'org-nordlys', subscription_status: 'active', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }
        await mount('managed')
        await openPicker()
        const [row] = rerunRows()
        expect(row.getAttribute('aria-disabled')).toBe('true')
        const wrapper = row.closest<HTMLElement>('[tabindex="0"]')!
        await act(async () => wrapper.focus())
        await settle()
        const reason = document.querySelector('[role="tooltip"]')?.textContent ?? ''
        expect(reason).toContain('gave this workspace no credits')
        expect(reason).not.toContain('Your plan')
    })

    it('leaves them open to a workspace that holds some credit', async () => {
        await mount('trialing')
        await openPicker()
        expect(rerunRows().length).toBeGreaterThan(0)
        for (const row of rerunRows()) expect(row.getAttribute('aria-disabled')).not.toBe('true')
    })
})
