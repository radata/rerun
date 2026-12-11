import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { expect, vi } from 'vitest'

// What every ModelSelector test stands on: the mocked actions and session, the connections and
// coworkers it reads, and the way it mounts and drives the picker. `vi.mock` stays in each test file
// (it is hoisted there), its factories come from here.

const TRIALING = { id: 1, subscription_status: 'trialing', rerun_budget_micros: 0, rerun_used_micros: 0, rerun_topup_micros: 2_000_000 }

export function createModelSelectorMocks() {
    return { loadModelPinsAction: vi.fn(async () => [] as { connectionId: string; model: string }[]), toggleModelPinAction: vi.fn(), getAgentContextAction: vi.fn(), listAiConnectionsAction: vi.fn(), updateAgentConfigAction: vi.fn(), canManage: true, boardAgentIds: [] as string[], workspace: null as Record<string, unknown> | null, toastError: vi.fn() }
}
type Mocks = ReturnType<typeof createModelSelectorMocks>

export const agentActionsMock = (mocks: Mocks) => ({ getAgentContextAction: mocks.getAgentContextAction, updateAgentConfigAction: mocks.updateAgentConfigAction })

export const connectionActionsMock = (mocks: Mocks) => ({
    listAiConnectionsAction: mocks.listAiConnectionsAction,
    refreshAiConnectionsAction: vi.fn(),
    createAiConnectionAction: vi.fn(),
    deleteAiConnectionAction: vi.fn(),
    setDefaultModelAction: vi.fn(),
    loadModelPinsAction: mocks.loadModelPinsAction,
    toggleModelPinAction: mocks.toggleModelPinAction,
    setBackupModelsAction: vi.fn(),
    updateAiConnectionAction: vi.fn(),
    updateAiConnectionKeysAction: vi.fn(),
})

export const sessionMock = (mocks: Mocks) => ({
    useSession: () => ({ workspace: mocks.workspace ?? TRIALING }),
    useOptionalSession: () => null,
})

// Rerun Cloud's credit, whatever the build resolves @rerun/cloud/billing to.
export const billingMock = async () => ({
    ...(await vi.importActual<object>('@/cloud-oss/billing')),
    BILLING_ENABLED: true,
    rerunCreditTotalMicros: (await vi.importActual<typeof import('@/ee/lib/billing/plans')>('@/ee/lib/billing/plans')).rerunCreditTotalMicros,
})

export const boxAccessMock = (mocks: Mocks) => ({ useCanManageAgent: () => mocks.canManage, useCanPickAgentModel: (agentId: string) => mocks.canManage || !mocks.boardAgentIds.includes(agentId) })

export const boardStoreMock = (mocks: Mocks) => ({ useBoardStore: (select: (state: { agents: { id: string }[] }) => unknown) => select({ agents: mocks.boardAgentIds.map(id => ({ id })) }) })

export const connection = (id: string, provider: string, models: string[]) => ({
    id,
    name: id === 'rerun' ? 'Rerun' : 'Claude',
    provider,
    models,
    extraModels: [],
    createdAt: '2026-11-04T10:00:00.000Z',
    connected: true,
    credentialRejected: false,
    planLimits: null,
    cliModels: null,
    providerModels: null,
})

export const CLAUDE_DEFAULT = {
    connections: [connection('rerun', 'rerun', ['rerun-max', 'rerun-fast', 'rerun-smart']), connection('claude-1', 'claude', ['claude-sonnet-5-5', 'claude-opus-5-5'])],
    default: { connectionId: 'claude-1', model: 'claude-sonnet-5-5' },
    opencodeOffered: false,
    customOffered: false,
}

export const modelContext = (model: Record<string, unknown>) => ({ model: { connectionId: null, model: null, effort: null, resolvedConnectionId: null, resolvedModel: null, loaded: true, ...model }, setup: null })
export const FAILED_READ = modelContext({ loaded: false })
export const FOLLOWS_CLAUDE = modelContext({ resolvedConnectionId: 'claude-1', resolvedModel: 'claude-sonnet-5-5' })

let root: Root | null = null
let container: HTMLElement | null = null

export const view = () => container!

export async function settle() {
    for (let i = 0; i < 5; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 0)))
}

// happy-dom cancels the Web Animations motion starts, and vitest reports each cancel as an error.
export async function skipAnimations() {
    const { MotionGlobalConfig } = await import('motion')
    MotionGlobalConfig.skipAnimations = true
}

export async function renderInto(element: ReactElement) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => root!.render(element))
}

export async function mount(agentId: string, onReadyChange?: (ready: boolean) => void, props: { pickerKey?: string; onPicked?: () => void; conversationId?: string } = {}) {
    const { ModelSelector } = await import('@/components/agent/ModelSelector')
    await skipAnimations()
    await renderInto(createElement(ModelSelector, { agentId, agentName: 'Ava', onReadyChange, ...props }))
    await settle()
}

export function unmount() {
    act(() => root?.unmount())
    root = null
    container?.remove()
}

export async function openPicker() {
    const trigger = container!.querySelector('button')!
    await act(async () => {
        trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        trigger.click()
    })
    await settle()
}

export async function pickModel(label: string) {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.includes(label))
    expect(option).toBeDefined()
    await act(async () => option!.click())
    await settle()
}

// What the next message of the chat would send on top of the coworker's own model.
export async function carried(agentId: string, conversationId?: string) {
    const { readAgentModel } = await import('@/hooks/useAgentModel')
    return readAgentModel(agentId, conversationId)
}

// Each test imports ModelSelector afresh after vi.resetModules(), its whole module graph with it: on a
// loaded machine that alone can pass vitest's default 5 s.
export const REIMPORT_TIMEOUT = { timeout: 20_000 }
