// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CLAUDE_DEFAULT, FOLLOWS_CLAUDE, settle, mount, unmount, openPicker, REIMPORT_TIMEOUT } from './ModelSelector.harness'

const mocks = await vi.hoisted(async () => (await import('./ModelSelector.harness')).createModelSelectorMocks())

vi.mock('@/app/api/_actions/agent.actions', async () => (await import('./ModelSelector.harness')).agentActionsMock(mocks))
vi.mock('@/app/api/_actions/workspace-connection.actions', async () => (await import('./ModelSelector.harness')).connectionActionsMock(mocks))
vi.mock('@/supabase/session/SessionProvider', async () => (await import('./ModelSelector.harness')).sessionMock(mocks))
vi.mock('@rerun/analytics/client', () => ({ track: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))
vi.mock('@rerun/cloud/billing', async () => (await import('./ModelSelector.harness')).billingMock())
vi.mock('@/hooks/useBoxAccess', async () => (await import('./ModelSelector.harness')).boxAccessMock(mocks))
vi.mock('@/stores/board.store', async () => (await import('./ModelSelector.harness')).boardStoreMock(mocks))

// RER-763: the models a person pins sit in a section of their own at the top of the list, whatever
// their provider, and are saved on their membership so the mobile app reads the same list.
describe('ModelSelector pins', REIMPORT_TIMEOUT, () => {
    const OPUS = { connectionId: 'claude-1', model: 'claude-opus-5-5' }
    const SONNET = { connectionId: 'claude-1', model: 'claude-sonnet-5-5' }

    // Each group's heading and the model rows under it, in the order of the list.
    const sections = () =>
        [...document.querySelectorAll<HTMLElement>('[cmdk-group]')].map(group => ({
            heading: group.querySelector('[cmdk-group-heading]')?.textContent ?? '',
            rows: [...group.querySelectorAll<HTMLElement>('[role="option"]')].map(row => row.textContent ?? ''),
        }))
    const pinned = () => sections().find(section => section.heading === 'Pinned')

    async function clickPin(label: string) {
        const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
        expect(button).not.toBeNull()
        await act(async () => button!.click())
        await settle()
    }

    beforeEach(() => {
        vi.resetModules()
        localStorage.clear()
        mocks.getAgentContextAction.mockResolvedValue(FOLLOWS_CLAUDE)
        mocks.listAiConnectionsAction.mockResolvedValue(CLAUDE_DEFAULT)
        mocks.loadModelPinsAction.mockReset()
        mocks.toggleModelPinAction.mockReset()
        mocks.toastError.mockReset()
        mocks.updateAgentConfigAction.mockReset()
    })
    afterEach(() => {
        unmount()
        mocks.canManage = true
        mocks.boardAgentIds = []
        mocks.workspace = null
    })

    it('shows no section while nothing is pinned', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([])
        await mount('none')
        await openPicker()
        expect(pinned()).toBeUndefined()
    })

    it('lifts a pinned model out of its group', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([OPUS])
        await mount('saved')
        await openPicker()
        const headings = sections().map(section => section.heading)
        expect(headings.indexOf('Pinned')).toBe(headings.findIndex(heading => heading !== ''))
        expect(pinned()!.rows).toEqual([expect.stringContaining('Opus 5.5')])
        const claude = sections().find(section => section.heading.startsWith('Claude'))!
        expect(claude.rows.some(row => row.includes('Opus 5.5'))).toBe(false)
        expect(claude.rows.some(row => row.includes('Sonnet 5.5'))).toBe(true)
    })

    it('keeps the order they were pinned in, and drops a group left with no model', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([OPUS, SONNET])
        await mount('ordered')
        await openPicker()
        expect(pinned()!.rows).toEqual([expect.stringContaining('Opus 5.5'), expect.stringContaining('Sonnet 5.5')])
        expect(sections().some(section => section.heading.startsWith('Claude'))).toBe(false)
    })

    it('skips a pin whose connection is gone', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([{ connectionId: 'gone', model: 'gpt-5' }])
        await mount('gone')
        await openPicker()
        expect(pinned()).toBeUndefined()
    })

    it('pins a model at once and saves it for the person', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([])
        mocks.toggleModelPinAction.mockResolvedValue({ success: true, pins: [SONNET] })
        await mount('pin')
        await openPicker()
        await clickPin('Pin Sonnet 5.5')
        expect(mocks.toggleModelPinAction).toHaveBeenCalledWith({ ...SONNET, pinned: true })
        expect(pinned()!.rows).toEqual([expect.stringContaining('Sonnet 5.5')])
        expect(mocks.updateAgentConfigAction).not.toHaveBeenCalled()
    })

    it('puts an unpinned model back in its group', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([OPUS])
        mocks.toggleModelPinAction.mockResolvedValue({ success: true, pins: [] })
        await mount('unpin')
        await openPicker()
        await clickPin('Unpin Opus 5.5')
        expect(mocks.toggleModelPinAction).toHaveBeenCalledWith({ ...OPUS, pinned: false })
        expect(pinned()).toBeUndefined()
        expect(sections().find(section => section.heading.startsWith('Claude'))!.rows.some(row => row.includes('Opus 5.5'))).toBe(true)
    })

    it('lets someone who may not change the model pin it for themselves', async () => {
        mocks.canManage = false
        mocks.boardAgentIds = ['locked-pin']
        mocks.loadModelPinsAction.mockResolvedValue([])
        mocks.toggleModelPinAction.mockResolvedValue({ success: true, pins: [SONNET] })
        await mount('locked-pin')
        await openPicker()
        expect(document.querySelector('[aria-disabled="true"] button[aria-label="Pin Sonnet 5.5"]')).not.toBeNull()
        await clickPin('Pin Sonnet 5.5')
        expect(mocks.toggleModelPinAction).toHaveBeenCalledWith({ ...SONNET, pinned: true })
        expect(pinned()!.rows).toEqual([expect.stringContaining('Sonnet 5.5')])
    })

    it('takes off a pin the credit greyed since, and offers no pin on the other greyed rows', async () => {
        mocks.workspace = { id: 1, plan: 'lifetime', subscription_status: 'active', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 0 }
        const RERUN_MAX = { connectionId: 'rerun', model: 'rerun-max' }
        mocks.loadModelPinsAction.mockResolvedValue([RERUN_MAX])
        mocks.toggleModelPinAction.mockResolvedValue({ success: true, pins: [] })
        await mount('greyed-pin')
        await openPicker()
        const unpin = document.querySelector<HTMLButtonElement>('[aria-disabled="true"] button[aria-label^="Unpin"]')
        expect(unpin).not.toBeNull()
        await act(async () => unpin!.click())
        await settle()
        expect(mocks.toggleModelPinAction).toHaveBeenCalledWith({ ...RERUN_MAX, pinned: false })
        expect(pinned()).toBeUndefined()
        expect(document.querySelector('[aria-disabled="true"] button[aria-label^="Pin "]')).toBeNull()
    })

    it('says how many models fit when the list is full', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([])
        mocks.toggleModelPinAction.mockResolvedValue({ success: false, error: 'You can pin up to 20 models. Unpin one first.', code: 'modelPinsFull', params: { max: 20 } })
        await mount('full-pins')
        await openPicker()
        await clickPin('Pin Sonnet 5.5')
        expect(pinned()).toBeUndefined()
        expect(mocks.toastError).toHaveBeenCalledWith('You can pin up to 20 models. Unpin one first.')
    })

    it('puts the list back and says why when the pin is refused', async () => {
        mocks.loadModelPinsAction.mockResolvedValue([])
        mocks.toggleModelPinAction.mockResolvedValue({ success: false, error: 'Failed to pin the model', code: 'setModelPinFailed' })
        await mount('refused-pin')
        await openPicker()
        await clickPin('Pin Sonnet 5.5')
        expect(pinned()).toBeUndefined()
        expect(mocks.toastError).toHaveBeenCalledWith('Failed to pin the model')
    })
})
