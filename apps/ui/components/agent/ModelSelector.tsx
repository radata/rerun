'use client'

import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { DotSpinner } from '@/components/ui/dot-spinner'
import { MarqueeText } from '@/components/ui/marquee-text'
import { useWorkspaceConnections } from '@/hooks/useWorkspaceConnections'
import { AddProviderItem, SUBSCRIPTION_PROVIDERS, SubscriptionNudge, SubscriptionPitch, type AddableProvider, type SubscriptionProvider } from '@/components/agent/ModelPickerProviders'
import { useBrand } from '@/components/brand/BrandProvider'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ModelPillTrigger, type PillConfirmation } from '@/components/agent/ModelPillTrigger'
import { PlanLimitDetail, PlanLimitHint, RerunCreditHint, usePlanWindowsSummary, useRerunCreditDetail } from '@/components/agent/PlanLimitHint'
import { ModelTierRow } from '@/components/agent/ModelTierRow'
import { PinnedRowLabel, PinToggle, type PinnedRow } from '@/components/agent/ModelPickerPins'
import { ModelRowMenu, useHoverSubmenu } from '@/components/agent/ModelRowMenu'
import { usePinnedModels } from '@/hooks/usePinnedModels'
import { useClaudePlanOffered } from '@/components/connections/NoPlanNotice'
import { MachineWaitPill } from '@/components/machine/MachineTransition'
import { useMachineAway } from '@/components/machine/useMachineTransition'
import { useWorkspaceFeatures } from '@/components/workspace/workspace-features'
import { IntelligenceLevel } from '@/components/ui/intelligence-level'
import { TooltipDisabledReason, TooltipLabeled } from '@/components/ui/tooltip'
import { patchAgentModel } from '@/hooks/useAgentContext'
import { readAgentModel, useAgentModel, type ModelSelection } from '@/hooks/useAgentModel'
import { useAvailableModels, type ConnectionGroup } from '@/hooks/useAvailableModels'
import { useCanPickAgentModel } from '@/hooks/useBoxAccess'
import { useErrorText } from '@/hooks/useErrorText'
import type { SuccessResult } from '@/lib/i18n/action-error'
import { pickedModelLabel, refusedModelReason } from '@/lib/engine/model-groups'
import { useRerunCredit } from '@/hooks/useRerunCredit'
import { creditGatesModels, pillUsage } from '@/lib/engine/ai-sources'
import { ProviderIcon } from '@/lib/engine/provider-icons'
import { CheckIcon, ChevronDownIcon, Settings2Icon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { useModelPickerStore } from '@/stores/model-picker.store'
import { useWorkspaceSettingsStore } from '@/stores/workspace-settings.store'
import { track } from '@rerun/analytics/client'
import { effortFor, REASONING_EFFORT_KEY as EFFORT_KEY, reasoningEffortsOf, RERUN_CONNECTION_ID, type ReasoningEffort } from '@rerun/contracts'
import { useTranslations } from 'next-intl'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'

// The check of the current pick leads the row, since the arrow to the reasoning levels holds the end:
// the kit's own trailing check is turned off on these rows (`--command-check`).
const LEADING_CHECK_ROW = '[--command-check:none]'

function LeadingCheck({ checked }: { checked: boolean }) {
    return <CheckIcon className={cn('size-3.5 shrink-0', checked ? 'opacity-100' : 'opacity-0')} />
}

// The pin, the intelligence brain and, last, the arrow to the reasoning levels each keep a fixed
// column at the end of every row, empty when the row has none, so they line up across rows.
export function ModelRowControls({ pin, effortMenu, power }: { pin?: ReactNode; effortMenu?: ReactNode; power?: number }) {
    return (
        <span className="flex shrink-0 items-center gap-2">
            {pin !== undefined && <span className="flex w-4 justify-end">{pin}</span>}
            <span className="flex w-4 justify-end">
                <IntelligenceLevel power={power} />
            </span>
            <span className="flex w-4 justify-end">{effortMenu}</span>
        </span>
    )
}

const CONFIRMATION_MS = 2600

// The pill says "Default for Ava" for a moment after each change of the coworker's model. A change
// made meanwhile restarts that moment and bounces the check, it never adds a second one.
function useModelConfirmation() {
    const [state, setState] = useState({ shown: false, key: 0 })
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])
    const confirm = useCallback(() => {
        clearTimeout(timer.current)
        setState(current => ({ shown: true, key: current.key + 1 }))
        timer.current = setTimeout(() => setState(current => ({ ...current, shown: false })), CONFIRMATION_MS)
    }, [])
    return { ...state, confirm }
}

type ModelSelectorProps = {
    agentId: string
    // Notified whenever the effective model becomes usable (an active connection + a picked model)
    // or not — lets the composer block sending until a connection is set up.
    onReadyChange?: (ready: boolean) => void
    // Notified whether the Box holds a connection of its own beyond the keyless Rerun one — lets
    // the composer pitch bringing an AI subscription only to those who have none.
    onOwnConnectionChange?: (hasOwn: boolean) => void
    // Notified of the connection the next turn runs on, so an auth error can open that one.
    onConnectionChange?: (connectionId: string | null) => void
    // Notified of why the subscription refuses the model the next turn would run, or null: the
    // composer says it while it holds the message back.
    onRefusedModelChange?: (reason: string | null) => void
    // The key a notice outside the composer requests this picker open by (see model-picker.store).
    pickerKey?: string
    // A model picked in a picker that notice opened: the chat carries the turn the notice was about on.
    onPicked?: () => void
    // The conversation that carries a pick while the engine saves it (see useAgentModel).
    conversationId?: string
    // Named by the confirmation the pill shows once the pick is the coworker's model.
    agentName: string
}

// In-chat model picker shown in the prompt footer. One group per Box connection, so two Claude
// subscriptions read as two distinct choices rather than one ambiguous "Claude". Picking a model, a
// level or the workspace default changes the model the coworker runs, in every conversation and on
// every device: there is no choice that covers only this chat (RER-624). The pill confirms it.
export function ModelSelector({ agentId, agentName, onReadyChange, onOwnConnectionChange, onConnectionChange, onRefusedModelChange, pickerKey, onPicked, conversationId }: ModelSelectorProps) {
    const t = useTranslations('agent.modelSelector')
    const tShared = useTranslations('agent.modelsShared')
    const { name: brandName } = useBrand()
    const creditDetail = useRerunCreditDetail()
    const windowsSummary = usePlanWindowsSummary()
    const [open, setOpen] = useState(false)
    const openedOnRequestRef = useRef(false)
    const { availableGroups, connectionOf, pinnedModel, pinnedConnectionId, pinnedEffort, resolvedModel, resolvedConnectionId, followsBoxDefault, supportsBoxDefault, boxDefaultPick, setDefault, followBoxDefault, refreshConnections, loading } =
        useAvailableModels(agentId)
    const machineAway = useMachineAway()
    const { selection, select } = useAgentModel(agentId, conversationId)
    const { shown: confirming, key: confirmationKey, confirm: confirmChange } = useModelConfirmation()
    const errorText = useErrorText()
    // Someone who only uses the coworker's Box sees the rows greyed.
    const canSetDefault = useCanPickAgentModel(agentId)
    const features = useWorkspaceFeatures()
    const rerunCredit = useRerunCredit()
    const openAiProviders = useWorkspaceSettingsStore(state => state.openAiProviders)
    const addAiProvider = useWorkspaceSettingsStore(state => state.addAiProvider)
    const pickerRequestedFor = useModelPickerStore(state => state.openFor)
    const consumePickerRequest = useModelPickerStore(state => state.consume)

    const model = selection.model ?? pinnedModel ?? resolvedModel
    const connectionId = selection.connectionId ?? pinnedConnectionId ?? resolvedConnectionId
    // As the engine reads it: the conversation's level, else the coworker's on the model it was set for.
    const effort = selection.model && selection.effort !== undefined ? selection.effort : model === pinnedModel ? pinnedEffort : null
    const hasAvailable = availableGroups.length > 0
    const hasOwnConnection = availableGroups.some(group => group.connectionId !== RERUN_CONNECTION_ID)
    // Only when nothing at all was chosen: an override on this conversation is still a choice, and
    // the trigger has to say which model that turn will bill.
    const showingBoxDefault = followsBoxDefault && !selection.model
    // The engine resolves an agent that follows the Box on every run, so there is nothing to repair
    // here: an override written for it would freeze the conversation on whatever the picker read.
    const engineResolvesModel = showingBoxDefault && supportsBoxDefault

    // The pick is only usable when the connection it names still serves the model. A connection
    // deleted from the Box, or a model switched off on it, lands here.
    const active = useMemo(() => {
        const group = availableGroups.find(g => g.connectionId === connectionId)
        return group?.models.some(m => m.id === model) ? group : undefined
    }, [availableGroups, connectionId, model])

    // A pick the subscription refuses is kept, not swapped behind the user's back: the message is
    // held and the picker offers the models the plan does serve.
    const refusedReason = refusedModelReason(active, model)
    const modelText = model ? pickedModelLabel(availableGroups, connectionId, model, brandName) : t('select')
    const refusedMessage = refusedReason ? t(canSetDefault ? 'refused' : 'refusedLocked', { model: modelText, reason: refusedReason }) : null

    // A pin or an override that no longer resolves (a template just imported, a connection removed)
    // is repointed at whatever the Box can actually run, the Box default first: Rerun only heads the
    // list, it is not what the owner chose. Writing the override rather than just the display
    // matters: the chat transport sends the stored selection.
    useEffect(() => {
        if (loading || active || !hasAvailable || engineResolvesModel) return
        const boxDefaultGroup = availableGroups.find(group => group.connectionId === boxDefaultPick?.connectionId)
        const fallback = connectionOf(model, connectionId) ?? boxDefaultGroup ?? availableGroups[0]
        // The Box default's connection lists its models in its own order: its first one is not the
        // model the owner made the default (RER-730, a ChatGPT default on Sol repointed to Astra).
        const fallbackModel = fallback === boxDefaultGroup && boxDefaultPick && fallback.models.some(m => m.id === boxDefaultPick.model) ? boxDefaultPick.model : fallback.defaultModel
        const nextModel = model && fallback.models.some(m => m.id === model) ? model : fallbackModel
        select({ connectionId: fallback.connectionId, model: nextModel, effort: nextModel === model ? effort : null })
    }, [loading, active, hasAvailable, engineResolvesModel, availableGroups, connectionOf, boxDefaultPick, model, connectionId, effort, select])

    // With nothing to pick from, the request lands where a model gets set up.
    useEffect(() => {
        if (!pickerKey || pickerRequestedFor !== pickerKey || loading) return
        consumePickerRequest()
        if (hasAvailable) {
            openedOnRequestRef.current = true
            setOpen(true)
        } else if (features.aiProviders) openAiProviders('plans')
    }, [pickerRequestedFor, pickerKey, loading, hasAvailable, consumePickerRequest, openAiProviders, features.aiProviders])

    const close = useCallback(() => {
        openedOnRequestRef.current = false
        setOpen(false)
    }, [])
    // A pick that writes the agent's config waits for it: the turn picked back up resolves its model
    // from that config on the engine.
    const closeOnPick = useCallback(
        (saved?: Promise<unknown>) => {
            const requested = openedOnRequestRef.current
            close()
            if (!requested || !onPicked) return
            if (saved) void saved.catch(() => {}).then(onPicked)
            else onPicked()
        },
        [close, onPicked]
    )
    const changeOpen = useCallback((next: boolean) => (next ? setOpen(true) : close()), [close])

    // A picker otherwise only loads the connections once per session, and a plan's limits move with
    // every run: opening the list is the moment someone is about to read them.
    useEffect(() => {
        if (open) void refreshConnections()
    }, [open, refreshConnections])

    // The conversation carries the pick until the engine has it as the coworker's model: a message sent
    // meanwhile runs on what the pill says. A save the engine refuses puts the coworker back as it was,
    // unless a later pick took over in the meantime.
    // A new chat that opens its session meanwhile moves the carry there: it is looked up where the
    // conversation is once the engine answers, not where it was at the click.
    const carrierRef = useRef({ conversationId, select })
    useLayoutEffect(() => {
        carrierRef.current = { conversationId, select }
    }, [conversationId, select])
    const saveChoice = useCallback(
        async (carry: ModelSelection, write: () => Promise<SuccessResult>) => {
            const previous = { connectionId: pinnedConnectionId, model: pinnedModel, effort: pinnedEffort, resolvedConnectionId, resolvedModel }
            select(carry)
            const result = await write().catch((): SuccessResult => ({ success: false }))
            const carrier = carrierRef.current
            const latest = readAgentModel(agentId, carrier.conversationId) === carry
            if (latest) carrier.select({})
            if (result.success) {
                confirmChange()
                return
            }
            if (latest) patchAgentModel(agentId, previous)
            toast.error(errorText(result))
        },
        [pinnedConnectionId, pinnedModel, pinnedEffort, resolvedConnectionId, resolvedModel, select, agentId, confirmChange, errorText]
    )

    // One click, one statement: this agent stops choosing and follows the Box, now and whenever the
    // Box default changes.
    const useBoxDefault = useCallback(() => closeOnPick(saveChoice({}, followBoxDefault)), [closeOnPick, saveChoice, followBoxDefault])

    useEffect(() => {
        // Don't report "not ready" while still loading — that would block the composer and flash a
        // false "no model" state before the fetch resolves.
        if (loading) return
        onReadyChange?.((Boolean(active) || (engineResolvesModel && hasAvailable)) && !refusedMessage)
        onOwnConnectionChange?.(hasOwnConnection)
        onConnectionChange?.(connectionId)
        onRefusedModelChange?.(refusedMessage)
    }, [loading, active, engineResolvesModel, hasAvailable, hasOwnConnection, connectionId, refusedMessage, onReadyChange, onOwnConnectionChange, onConnectionChange, onRefusedModelChange])

    // The level a row shows and keeps when it is picked: the conversation's on the current row, the
    // coworker's on its default, the provider's everywhere else, brought within what the model takes.
    const rowEffort = useCallback(
        (group: ConnectionGroup, rowModel: string): ReasoningEffort | null => {
            if (active?.connectionId === group.connectionId && model === rowModel) return effortFor(group.provider, rowModel, effort)
            return pinnedConnectionId === group.connectionId && pinnedModel === rowModel ? effortFor(group.provider, rowModel, pinnedEffort) : null
        },
        [active, model, effort, pinnedConnectionId, pinnedModel, pinnedEffort]
    )

    const selectModel = useCallback(
        (group: ConnectionGroup, nextModel: string, nextEffort: ReasoningEffort | null) =>
            closeOnPick(saveChoice({ connectionId: group.connectionId, model: nextModel, effort: nextEffort }, () => setDefault(group.connectionId, nextModel, group.provider, nextEffort))),
        [closeOnPick, saveChoice, setDefault]
    )

    const manage = useCallback(() => {
        close()
        openAiProviders()
    }, [close, openAiProviders])

    const addProvider = useCallback(
        (provider: AddableProvider) => {
            close()
            addAiProvider(provider)
        },
        [close, addAiProvider]
    )

    const usage = active ? pillUsage(active, rerunCredit) : null
    const usageOfCredit = active?.connectionId === RERUN_CONNECTION_ID
    const usageLabel = !usage || !active ? null : usageOfCredit ? creditDetail(rerunCredit) : windowsSummary(usage.windows, active.provider)
    const usageDetail = !usage || !active ? null : usageOfCredit ? usageLabel : <PlanLimitDetail windows={active.planWindows} provider={active.provider} />

    const activeEffort = active && model ? rowEffort(active, model) : null
    const pillConfirmation: PillConfirmation = { label: t('defaultFor', { name: agentName }), shown: confirming, key: confirmationKey }
    const label = !hasAvailable ? t('setUp') : engineResolvesModel ? t('defaultLabel', { model: modelText }) : !active ? t('select') : activeEffort ? t('pillWithEffort', { model: modelText, effort: t(EFFORT_KEY[activeEffort]) }) : modelText

    const trigger = (
        <PopoverTrigger asChild>
            <ModelPillTrigger provider={active?.provider} label={label} usage={usage} usageLabel={usageLabel} confirmation={pillConfirmation} className={refusedReason ? 'text-destructive hover:bg-destructive/10 hover:text-destructive aria-expanded:text-destructive' : undefined} />
        </PopoverTrigger>
    )

    if (!features.modelPicker) return null

    if (loading && machineAway) return <MachineWaitPill state={machineAway} />

    if (loading) {
        return (
            <div className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground">
                <DotSpinner variant="light" size="xs" />
                {t('loading')}
                <ChevronDownIcon className="size-3" />
            </div>
        )
    }

    if (!hasAvailable) {
        if (!features.aiProviders) return null
        return (
            <button
                type="button"
                onClick={manage}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 hover:text-destructive"
            >
                {label}
                <Settings2Icon className="size-3" />
            </button>
        )
    }

    return (
        <Popover open={open} onOpenChange={changeOpen}>
            {usageDetail ? (
                <TooltipLabeled label={usageDetail} side="top">
                    {trigger}
                </TooltipLabeled>
            ) : (
                trigger
            )}
            <PopoverContent align="start" className="w-80 gap-0 p-0">
                <ModelPickerList
                    groups={availableGroups}
                    defaultRow={
                        supportsBoxDefault && boxDefaultPick
                            ? { model: boxDefaultPick.model, checked: showingBoxDefault, disabledReason: canSetDefault ? undefined : tShared('boxManageReason') }
                            : null
                    }
                    onPickDefault={useBoxDefault}
                    isChecked={(group, rowModel) => active?.connectionId === group.connectionId && model === rowModel}
                    rowEffort={rowEffort}
                    onPick={selectModel}
                    lockedReason={canSetDefault ? undefined : tShared('boxManageReason')}
                    onAddProvider={addProvider}
                    onManage={manage}
                />
            </PopoverContent>
        </Popover>
    )
}

type ModelPickerDefaultRow = { model: string; checked: boolean; disabledReason?: string }

type ModelPickerListProps = {
    groups: ConnectionGroup[]
    // The "Workspace default" row, with the model it stands for. Null where it has no meaning.
    defaultRow: ModelPickerDefaultRow | null
    onPickDefault: () => void
    isChecked: (group: ConnectionGroup, model: string) => boolean
    // The reasoning level a row shows and keeps when it is picked.
    rowEffort: (group: ConnectionGroup, model: string) => ReasoningEffort | null
    onPick: (group: ConnectionGroup, model: string, effort: ReasoningEffort | null) => void
    // Why no model row can be picked here: the person may not change what the coworker runs.
    lockedReason?: string
    onAddProvider: (provider: AddableProvider) => void
    onManage: () => void
}

// The list of the model picker, controlled: the chat's picker for a coworker that exists, and the New
// coworker dialog for one that does not yet.
export function ModelPickerList({ groups, defaultRow, onPickDefault, isChecked, rowEffort, onPick, lockedReason, onAddProvider, onManage }: ModelPickerListProps) {
    const t = useTranslations('agent.modelSelector')
    const tShared = useTranslations('agent.modelsShared')
    const tManaged = useTranslations('managed.credit')
    const { name: brandName } = useBrand()
    const rerunCredit = useRerunCredit()
    const claudePlanOffered = useClaudePlanOffered()
    const { grokOffered } = useWorkspaceConnections()
    const connectedProviders = useMemo(() => new Set(groups.map(group => group.provider)), [groups])
    const missingSubscriptions = SUBSCRIPTION_PROVIDERS.filter(provider => !connectedProviders.has(provider) && (claudePlanOffered || provider !== 'claude') && (grokOffered || provider !== 'grok'))
    const hasOwnConnection = groups.some(group => group.connectionId !== RERUN_CONNECTION_ID)
    const aiProviders = useWorkspaceFeatures().aiProviders

    const { pins, isPinned, togglePin } = usePinnedModels()
    const hover = useHoverSubmenu()
    const pinnedRows: PinnedRow[] = pins.flatMap(pin => {
        const group = groups.find(candidate => candidate.connectionId === pin.connectionId)
        const model = group?.models.find(candidate => candidate.id === pin.model)
        return group && model ? [{ group, model }] : []
    })
    const sharedProviders = new Set(groups.filter((group, index) => groups.findIndex(other => other.provider === group.provider) !== index).map(group => group.provider))

    const renderRow = (group: ConnectionGroup, m: ConnectionGroup['models'][number], inPinned: boolean) => {
        const levelOfRow = rowEffort(group, m.id)
        const value = `${inPinned ? 'pinned ' : ''}${group.label} ${m.label} ${m.id}`
        const key = `${inPinned ? 'pinned:' : ''}${group.connectionId}:${m.id}`
        const disabledReason = lockedReason ?? (group.connectionId !== RERUN_CONNECTION_ID || !creditGatesModels(rerunCredit) ? m.unavailable : rerunCredit.none ? (rerunCredit.managed ? tManaged('notGiven', { manager: brandName }) : tShared('creditNotIncluded')) : rerunCredit.paused ? tShared('creditPaused') : m.unavailable)
        const label = inPinned ? <PinnedRowLabel row={{ group, model: m }} showConnection={sharedProviders.has(group.provider)} /> : null
        const pinned = isPinned(group.connectionId, m.id)
        const pin = <PinToggle modelName={m.label} pinned={pinned} onToggle={() => togglePin(group.connectionId, m.id)} />
        if (disabledReason) {
            // A pin is the person's own: they pin even what they may not pick, and take off a pin the
            // credit or the provider greyed since.
            return (
                <TooltipDisabledReason key={key} reason={disabledReason} side="right" className="group/model flex w-full">
                    <CommandItem className={cn('flex-1', LEADING_CHECK_ROW)} value={value} disabled>
                        <LeadingCheck checked={false} />
                        {label ?? <ModelTierRow label={m.label} description={m.description} />}
                        <ModelRowControls pin={lockedReason || pinned ? pin : null} power={m.power} />
                    </CommandItem>
                </TooltipDisabledReason>
            )
        }
        const levels = reasoningEffortsOf(group.provider, m.id)
        const effortMenu = levels.length > 0 ? <ModelRowMenu menuKey={key} hover={hover} modelName={m.label} levels={levels} effort={levelOfRow} onPickEffort={level => onPick(group, m.id, level)} /> : null
        const effortLabel = levelOfRow && <span className="shrink-0 text-[11px] text-muted-foreground">{t(EFFORT_KEY[levelOfRow])}</span>
        const controls = <ModelRowControls pin={pin} effortMenu={effortMenu} power={m.power} />
        const checked = isChecked(group, m.id)
        const itemProps = { className: cn('group/model', LEADING_CHECK_ROW), value, 'data-checked': checked, onSelect: () => onPick(group, m.id, levelOfRow) }
        const leading = <LeadingCheck checked={checked} />
        if (label) {
            return (
                <CommandItem key={key} {...itemProps}>
                    {leading}
                    {label}
                    {effortLabel}
                    {controls}
                </CommandItem>
            )
        }
        if (m.description) {
            return (
                <CommandItem key={key} {...itemProps}>
                    {leading}
                    <ModelTierRow
                        label={m.label}
                        description={m.description}
                        trailing={
                            <>
                                {effortLabel}
                                {controls}
                            </>
                        }
                    />
                </CommandItem>
            )
        }
        return (
            <CommandItem key={key} {...itemProps}>
                {leading}
                <MarqueeText className="flex-1">{m.label}</MarqueeText>
                {effortLabel}
                {controls}
            </CommandItem>
        )
    }

    const connectSubscription = (provider: SubscriptionProvider) => {
        track('connection_cta_clicked', { source: 'model_picker' })
        onAddProvider(provider)
    }

    return (
        <Command>
            <CommandList className="max-h-[min(32rem,70vh)]">
                <CommandEmpty>{t('empty')}</CommandEmpty>
                {defaultRow && (
                    <CommandGroup>
                        <TooltipDisabledReason reason={defaultRow.disabledReason} side="right" className="flex w-full">
                            <CommandItem className={cn('flex-1', LEADING_CHECK_ROW)} value="workspace default model" data-checked={defaultRow.checked} disabled={Boolean(defaultRow.disabledReason)} onSelect={onPickDefault}>
                                <LeadingCheck checked={defaultRow.checked} />
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate">{t('workspaceDefault')}</span>
                                    <MarqueeText className="text-[11px] text-muted-foreground">{pickedModelLabel(groups, null, defaultRow.model, brandName)}</MarqueeText>
                                </span>
                                <ModelRowControls />
                            </CommandItem>
                        </TooltipDisabledReason>
                    </CommandGroup>
                )}
                {pinnedRows.length > 0 && <CommandGroup heading={t('pinned')}>{pinnedRows.map(row => renderRow(row.group, row.model, true))}</CommandGroup>}
                {groups.map(group => {
                    const models = group.models.filter(m => !isPinned(group.connectionId, m.id))
                    if (models.length === 0) return null
                    return (
                        <CommandGroup
                            key={group.connectionId}
                            heading={
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <ProviderIcon provider={group.provider} className="size-3.5 shrink-0" />
                                    <span className="truncate">{group.label}</span>
                                    {group.connectionId === RERUN_CONNECTION_ID ? <RerunCreditHint credit={rerunCredit} /> : <PlanLimitHint windows={group.planWindows} provider={group.provider} />}
                                </span>
                            }
                        >
                            {models.map(m => renderRow(group, m, false))}
                        </CommandGroup>
                    )
                })}
                {aiProviders && missingSubscriptions.length > 0 &&
                    (hasOwnConnection ? <SubscriptionNudge providers={missingSubscriptions} onConnect={connectSubscription} /> : <SubscriptionPitch providers={missingSubscriptions} onConnect={connectSubscription} />)}
                {aiProviders && (
                    <>
                        <CommandSeparator />
                        <CommandGroup>
                            <AddProviderItem connectedProviders={connectedProviders} claudePlanOffered={claudePlanOffered} grokOffered={grokOffered} onConnect={onAddProvider} onManage={onManage} />
                        </CommandGroup>
                    </>
                )}
            </CommandList>
        </Command>
    )
}
