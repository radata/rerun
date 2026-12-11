import { mobileApi, planRings, type AgentModels, type ModelChoice, type ModelPinInput, type Provider, type SetAgentModelInput } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'
import type { Model, ModelProvider } from '@/types/model'

export async function fetchAgentModels(caller: Caller, agentId: string): Promise<AgentModels> {
    return hub(mobileApi.getAgentModels, { ...caller, params: { id: agentId } })
}

export async function setAgentModel(caller: Caller, agentId: string, choice: SetAgentModelInput): Promise<void> {
    await hub(mobileApi.setAgentModel, { ...caller, params: { id: agentId }, body: choice })
}

// The caller's own pins, for every picker of the workspace: answers the whole list once saved.
export async function setModelPin(caller: Caller, input: ModelPinInput): Promise<ModelChoice[]> {
    return (await hub(mobileApi.setModelPin, { ...caller, body: input })).pins
}

// The mark a connection's provider shows under: seven logos cover every provider the engine runs.
export function logoOf(provider: Provider): ModelProvider {
    if (provider === 'grok') return 'grok'
    if (provider === 'custom') return 'custom'
    if (provider === 'rerun' || provider === 'openrouter') return 'rerun'
    if (provider === 'anthropic' || provider === 'claude') return 'claude'
    if (provider === 'openai' || provider === 'codex') return 'codex'
    if (provider === 'opencode') return 'opencode'
    return 'google'
}

// The model a coworker runs today, as the chip names it. A connection this build is not sent (or one
// removed since) still names its model, under the server mark of an endpoint the app cannot tell.
export function runningModel(models: AgentModels | null): Model | undefined {
    const running = models?.resolved ?? models?.boxDefault
    if (!models || !running?.model) return undefined
    const group = models.groups.find(entry => entry.connectionId === running.connectionId)
    const model = group?.models.find(entry => entry.id === running.model)
    const usage = group ? planRings(group.planWindows ?? []) : null
    return { id: running.model, label: model?.label ?? running.model, provider: group ? logoOf(group.provider) : 'custom', ...(usage ? { usage } : {}) }
}

// The running model as the chat and the details name it: "Default (X)" while the coworker follows the workspace.
export function modelChip(models: AgentModels | null, defaultLabel: (model: string) => string): Model | undefined {
    const chip = runningModel(models)
    return chip && !models?.pinned ? { ...chip, label: defaultLabel(chip.label) } : chip
}
