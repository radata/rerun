'use client'

import { AutoScrollActivator, closestCenter, DndContext, DragOverlay, KeyboardSensor, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useBrand } from '@/components/brand/BrandProvider'
import { DetailBlock } from '@/components/connections/DetailBlock'
import { ModelPickerFrame, PickerModelRow } from '@/components/connections/ModelPickerPreview'
import { IntelligenceLevel } from '@/components/ui/intelligence-level'
import { TooltipLabeled } from '@/components/ui/tooltip'
import { cliUnavailableReason, enabledModels, isModelEnabled, offeredModels } from '@/lib/engine/ai-sources'
import type { CatalogModel } from '@/lib/engine/models'
import type { BoxConnection } from '@/lib/engine/types'
import { GripVerticalIcon, PlusIcon, StarIcon } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { beamAngle, RERUN_CONNECTION_ID } from '@rerun/contracts'
import { BorderBeam } from '@rerun/ui'
import { useTranslations } from 'next-intl'
import { useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

type Bucket = 'available' | 'hidden'

// The page scrolls only when the pointer itself reaches its very top or bottom: by default the lifted
// row near an edge was enough, and a row picked up low on a scrolled page slid away from under it.
const AUTO_SCROLL = { activator: AutoScrollActivator.Pointer, threshold: { x: 0, y: 0.08 } }

type Lists = Record<Bucket, string[]>

const BUCKETS: Bucket[] = ['available', 'hidden']
const isBucket = (id: string): id is Bucket => id === 'available' || id === 'hidden'

const MODEL_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5'

// The lone model of a source with nothing to choose from (Rerun's tiers, a custom endpoint's only model).
function ChipFace({ model }: { model: CatalogModel }) {
    return (
        <span className="relative flex w-full flex-col gap-2 rounded-md border bg-background p-3">
            <span className="flex h-5 items-end">
                <IntelligenceLevel power={model.power} />
            </span>
            <span className="truncate text-xs font-medium">{model.label}</span>
            <BorderBeam angle={beamAngle(model.id)} outset={1} />
        </span>
    )
}

// `quietBrain` when the whole row already carries a tooltip: the brain's own would open over it.
function RowFace({ model, muted, lifted, quietBrain, corner, grip = true }: { model: CatalogModel; muted?: boolean; lifted?: boolean; quietBrain?: boolean; corner?: ReactNode; grip?: boolean }) {
    return (
        <span className={cn('flex h-9 w-full items-center gap-2 rounded-md border bg-background ps-1.5 pe-2.5 text-xs', muted && 'text-muted-foreground', lifted && 'cursor-grabbing shadow-lg ring-1 ring-foreground/10')}>
            {grip ? <GripVerticalIcon className="size-3.5 shrink-0 text-muted-foreground/60" /> : <span className="w-0.5" />}
            <span className="min-w-0 flex-1 truncate font-medium">{model.label}</span>
            {corner}
            <IntelligenceLevel power={model.power} tooltip={!quietBrain} className={muted ? 'opacity-50' : ''} />
        </span>
    )
}

// `unavailable` is why the subscription's CLI cannot run the model on this box: still curated like any
// other, shown muted so a model that is switched on but cannot run does not read as ready.
type ModelRowProps = {
    model: CatalogModel
    bucket: Bucket
    isDefault: boolean
    lockReason?: string
    unavailable?: string
    readOnly: boolean
    onMove: () => void
}

// A row of the picker, or of "Turned off": dragged within its list to set the order, or across to the
// other one. A turned-off row also comes back with the button it shows on hover.
function ModelRow({ model, bucket, isDefault, lockReason, unavailable, readOnly, onMove }: ModelRowProps) {
    const t = useTranslations('connections.models')
    const { setNodeRef, listeners, attributes, isDragging, transform, transition } = useSortable({ id: model.id, disabled: readOnly })
    const reason = lockReason ?? unavailable
    const muted = bucket === 'hidden' || !!unavailable

    const corner = isDefault ? (
        <StarIcon aria-label={t('defaultModel')} className="size-3.5 text-yellow-400 [&_polygon]:fill-current" />
    ) : (
        bucket === 'hidden' &&
        !readOnly && (
            <button
                type="button"
                aria-label={t('turnOn', { model: model.label })}
                onClick={onMove}
                onPointerDown={e => e.stopPropagation()}
                onKeyDown={e => e.stopPropagation()}
                className="flex size-5 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/chip:opacity-100 hover:text-foreground focus-visible:opacity-100"
            >
                <PlusIcon className="size-3" />
            </button>
        )
    )

    const row = (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            {...listeners}
            {...attributes}
            className={cn('group/chip touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring', readOnly ? 'cursor-default' : 'cursor-grab', isDragging && 'opacity-30')}
        >
            {bucket === 'available' ? <PickerModelRow model={model} muted={muted} leading={!readOnly && <GripVerticalIcon className="size-3.5 text-muted-foreground/60" />} action={corner} /> : <RowFace model={model} muted={muted} quietBrain={!!reason} corner={corner} grip={!readOnly} />}
        </div>
    )

    return reason ? <TooltipLabeled label={reason}>{row}</TooltipLabeled> : row
}

// Lit while a dragged row hovers the list or any of its rows.
function useListDrop(bucket: Bucket, rowIds: string[]) {
    const { setNodeRef, isOver, active, over } = useDroppable({ id: bucket })
    return { setNodeRef, dragging: !!active, isOver: isOver || (!!over && rowIds.includes(String(over.id))) }
}

function PickerBox({ connection, empty, rowIds, children }: { connection: BoxConnection; empty: string; rowIds: string[]; children: ReactNode }) {
    const { setNodeRef, dragging, isOver } = useListDrop('available', rowIds)
    return (
        <div ref={setNodeRef} className={cn('rounded-lg transition-shadow', dragging && 'ring-1 ring-foreground/20', isOver && 'ring-2 ring-foreground/40')}>
            <ModelPickerFrame connection={connection}>{rowIds.length === 0 ? <p className="px-2 py-1.5 text-[11px] text-muted-foreground">{empty}</p> : children}</ModelPickerFrame>
        </div>
    )
}

function TurnedOffBox({ empty, rowIds, children }: { empty: string; rowIds: string[]; children: ReactNode }) {
    const { setNodeRef, dragging, isOver } = useListDrop('hidden', rowIds)
    return (
        <div ref={setNodeRef} className={cn('flex min-h-12 flex-col gap-1 rounded-lg border border-dashed p-2 transition-colors', rowIds.length === 0 && 'justify-center', dragging && 'border-foreground/20', isOver && 'border-solid border-foreground/40 bg-accent/60')}>
            {rowIds.length === 0 ? <span className="px-1 text-[11px] text-muted-foreground">{empty}</span> : children}
        </div>
    )
}

type ModelBucketsProps = {
    connection: BoxConnection
    // The workspace default when it sits on this connection, which can never be turned off.
    defaultModel: string | null
    // A member reads the list: nothing drags.
    readOnly?: boolean
    // Settles once the save is answered, so a new order shows from the drop until then.
    onModelsChange: (models: string[]) => Promise<unknown> | void
}

// Which of a connection's models agents may pick, and in which order: the chat's model picker itself,
// whose rows drag to reorder, beside the models turned off. A row moves across by dragging or with the
// button it shows on hover. The order is the connection's own `models` list.
export function ModelBuckets({ connection: saved, defaultModel, readOnly = false, onModelsChange }: ModelBucketsProps) {
    const t = useTranslations('connections.models')
    const tConnections = useTranslations('connections')
    const { name: brandName } = useBrand()
    const [dragging, setDragging] = useState<CatalogModel | null>(null)
    // Where every row sits while one is dragged: a row taken across shows in its new list at once.
    const [draft, setDraft] = useState<Lists | null>(null)
    const [savingOrder, setSavingOrder] = useState<string[] | null>(null)
    const connection = savingOrder ? { ...saved, models: savingOrder } : saved
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 3 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
    const offered = offeredModels(connection, brandName)
    const available = enabledModels(connection, brandName)
    const hidden = offered.filter(m => !isModelEnabled(connection, m.id))

    if (connection.id === RERUN_CONNECTION_ID || offered.length <= 1) {
        // A custom endpoint's lone model is still the one thing saying what the server answered.
        if (available.length === 0 || (available.length === 1 && connection.provider !== 'custom')) return null
        return (
            <DetailBlock title={t('title')}>
                <div className={MODEL_GRID}>
                    {available.map(model => (
                        <ChipFace key={model.id} model={model} />
                    ))}
                </div>
            </DetailBlock>
        )
    }

    const lists: Lists = draft ?? { available: available.map(m => m.id), hidden: hidden.map(m => m.id) }
    const modelOf = (id: string) => offered.find(m => m.id === id)
    const listOf = (id: string): Bucket | undefined => (isBucket(id) ? id : BUCKETS.find(bucket => lists[bucket].includes(id)))

    const lockReason = (model: CatalogModel) => {
        if (model.id === defaultModel) return t('lockDefault')
        if (connection.extraModels.includes(model.id)) return t('lockCustom')
        if (lists.available.length === 1 && lists.available[0] === model.id) return t('lockLast')
        return undefined
    }

    const save = (enabledInOrder: string[]) => {
        const offeredIds = new Set(offered.map(m => m.id))
        const models = [...enabledInOrder.filter(id => !connection.extraModels.includes(id) || connection.models.includes(id)), ...connection.models.filter(id => !offeredIds.has(id))]
        if (models.length === connection.models.length && models.every((id, at) => id === connection.models[at])) return
        setSavingOrder(models)
        void Promise.resolve(onModelsChange(models)).finally(() => setSavingOrder(current => (current === models ? null : current)))
    }

    const move = (modelId: string, to: Bucket) => {
        const model = modelOf(modelId)
        if (!model || isModelEnabled(connection, model.id) === (to === 'available')) return
        if (to === 'hidden' && lockReason(model)) return
        save(to === 'available' ? [...lists.available, model.id] : lists.available.filter(id => id !== model.id))
    }

    // The pointer picks the list it is in, then the row of that list nearest to it: a row dropped on the
    // picker's heading, between two rows or below the last one still lands. The keyboard has no pointer:
    // the nearest row wins, or an empty list.
    const collision: CollisionDetection = args => {
        const rowsOf = (bucket: Bucket) => args.droppableContainers.filter(c => lists[bucket].includes(String(c.id)))
        const zone = args.pointerCoordinates ? pointerWithin({ ...args, droppableContainers: args.droppableContainers.filter(c => isBucket(String(c.id))) })[0] : undefined
        if (zone) {
            const bucket = zone.id as Bucket
            const rows = rowsOf(bucket)
            return rows.length > 0 ? closestCenter({ ...args, droppableContainers: rows }) : [zone]
        }
        if (args.pointerCoordinates) return []
        return closestCenter({ ...args, droppableContainers: args.droppableContainers.filter(c => !isBucket(String(c.id)) || lists[c.id as Bucket].length === 0) })
    }

    const onDragStart = (event: DragStartEvent) => {
        setDragging(modelOf(String(event.active.id)) ?? null)
        setDraft(lists)
    }

    const onDragOver = ({ active, over }: DragOverEvent) => {
        if (!over || !draft) return
        const activeId = String(active.id)
        const overId = String(over.id)
        const from = listOf(activeId)
        const to = listOf(overId)
        if (!from || !to || from === to) return
        const model = modelOf(activeId)
        if (to === 'hidden' && model && lockReason(model)) return
        const moved = active.rect.current.translated
        const belowOverRow = !!moved && moved.top + moved.height / 2 > over.rect.top + over.rect.height / 2
        setDraft(current => {
            if (!current) return current
            const target = current[to].filter(id => id !== activeId)
            const overAt = target.indexOf(overId)
            const at = isBucket(overId) || overAt === -1 ? target.length : overAt + (belowOverRow ? 1 : 0)
            return { ...current, [from]: current[from].filter(id => id !== activeId), [to]: [...target.slice(0, at), activeId, ...target.slice(at)] }
        })
    }

    const onDragEnd = ({ active, over }: DragEndEvent) => {
        const settled = lists
        setDragging(null)
        setDraft(null)
        if (!over) return
        const activeId = String(active.id)
        const overId = String(over.id)
        const enabled = settled.available
        const from = enabled.indexOf(activeId)
        const to = enabled.indexOf(overId)
        save(from !== -1 && to !== -1 && from !== to ? arrayMove(enabled, from, to) : enabled)
    }

    const row = (id: string, bucket: Bucket) => {
        const model = modelOf(id)
        if (!model) return null
        return (
            <ModelRow
                key={id}
                model={model}
                bucket={bucket}
                isDefault={bucket === 'available' && id === defaultModel}
                lockReason={bucket === 'available' ? lockReason(model) : undefined}
                unavailable={cliUnavailableReason(connection, id, tConnections)}
                readOnly={readOnly}
                onMove={() => move(id, bucket === 'available' ? 'hidden' : 'available')}
            />
        )
    }

    const pickerBox = (
        <PickerBox connection={connection} empty={t('availableEmpty')} rowIds={lists.available}>
            <SortableContext items={lists.available} strategy={verticalListSortingStrategy}>
                {lists.available.map(id => row(id, 'available'))}
            </SortableContext>
        </PickerBox>
    )

    const turnedOffBox = (
        <TurnedOffBox empty={t('hiddenEmpty')} rowIds={lists.hidden}>
            <SortableContext items={lists.hidden} strategy={verticalListSortingStrategy}>
                {lists.hidden.map(id => row(id, 'hidden'))}
            </SortableContext>
        </TurnedOffBox>
    )

    return (
        <DndContext
            sensors={sensors}
            autoScroll={AUTO_SCROLL}
            collisionDetection={collision}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onDragCancel={() => {
                setDragging(null)
                setDraft(null)
            }}
        >
            <div className="grid items-start gap-5 sm:grid-cols-2 sm:gap-4">
                <DetailBlock title={t('picker.title')}>
                    <p className="-mt-1 text-[11px] text-muted-foreground">{t('picker.hint')}</p>
                    {pickerBox}
                </DetailBlock>
                <DetailBlock title={t('hidden')}>
                    <p className="-mt-1 text-[11px] text-muted-foreground">{t('hiddenHint')}</p>
                    {turnedOffBox}
                </DetailBlock>
            </div>
            {/* PanelSteps slides with a transform, which would pin a fixed overlay to the panel instead of the viewport. */}
            {typeof document !== 'undefined' && createPortal(<DragOverlay dropAnimation={null}>{dragging && <RowFace model={dragging} muted={!lists.available.includes(dragging.id)} lifted />}</DragOverlay>, document.body)}
        </DndContext>
    )
}
