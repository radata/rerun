'use client'

import { IsoGrid, SPACE_COLOR, agentTileStyle, type Container, type ContainerSide, type IsoCamera, type IsoFocusRequest, type PlacementRefusal, type TileResults } from '@rerun/ui/iso-grid'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '@rerun/ui/primitives/use-is-mobile'
import { AnimatePresence, motion } from 'motion/react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { type PlacementQueue, placementLabel, refuseUnmanagedBox, useBoardStore } from '@/stores/board.store'
import { useBoardCoverStore } from '@/stores/board-cover.store'
import { useForemanStore } from '@/stores/foreman.store'
import { useBillingStore } from '@/stores/billing.store'
import { hasPendingStart, useOnboardingStore } from '@/stores/onboarding.store'
import { isSubscriptionEntitled } from '@rerun/cloud/billing'
import { isManagedWorkspace } from '@/lib/workspace/managed'
import { readHeroAgentApps, readHeroAgentName } from '@/lib/onboarding/hero-handoff'
import { useResumePendingStart } from '@/lib/onboarding/useResumePendingStart'
import { nameAgentFromPromptAction } from '@/app/api/_actions/onboarding.actions'
import { useSession } from '@/supabase/session/SessionProvider'
import { BOX_FIRST_INTRO, ClaimSpaceDialog, type ClaimSpaceTarget } from '@/components/dialogs/ClaimSpaceDialog'
import { CursorOverlay } from '@/components/layout/CursorOverlay'
import { BoardContextMenu, type BoardContextTarget } from '@/components/builder/BoardContextMenu'
import { BoardDiscoveries } from '@/components/builder/discoveries/BoardDiscoveries'
import { useCompanyDiscoveries } from '@/components/builder/discoveries/useCompanyDiscoveries'
import { useDiscoveriesStore } from '@/stores/discoveries.store'
import { useTeamCursors } from '@/supabase/useTeamCursors'
import { usePageAttention } from '@/hooks/usePageAttention'
import { useWorkspaceAccess } from '@/hooks/useWorkspaceAccess'
import { useWorkspaceFeature } from '@/components/workspace/workspace-features'
import { useBoxViewer, useManageableSpaceIds } from '@/hooks/useBoxAccess'
import { boxContainerFor, boxTileFor, emptyBoardOffersBox, placementNeedsBoxFirst } from '@/lib/board/box-controls'
import { flushCamera, readCamera, writeCamera } from '@/lib/camera-storage'
import { attentionCountByAgent } from '@/lib/board/attention'
import { useNextRuns } from '@/hooks/useNextRuns'
import { useCountedUnseenGroups } from '@/hooks/useUnseenGroups'
import { wasOpenedHere } from '@/hooks/useSessionTabs'
import { useUnseenRunsStore } from '@/stores/unseen-runs.store'
import { containerFromSpace, linksFromSessions, tileFromAgent } from '@/lib/board/iso-adapter'
import { useKitTranslations } from '@rerun/ui/locale'
import { useAgentIdeas } from '@/lib/agent-ideas/useAgentIdeas'
import { boxCtaExamples, boxCtaLabel } from '@/lib/onboarding/box-themes'
import { localizeSuggestion } from '@/lib/onboarding/localize-suggestion'
import { useOnboardingIndustry } from '@/lib/onboarding/useOnboardingIndustry'
import { AGENT_SPAN } from '@/lib/board/iso'
import { freeRectOnSide } from '@/lib/board/space-layout'
import { SIDE_PANEL_GAP, loadSidePanelWidth } from '@/lib/side-panel-width'
import { orderBoxesForShortcuts } from '@/lib/board/board-shortcuts'
import { BoardKeyHud } from '@/components/builder/BoardKeyHud'
import { agentPanelInset, useBoardShortcuts } from '@/components/builder/useBoardShortcuts'
import type { SpacePublic } from '@/lib/board/types'


const PLACEHOLDER_ID = '__placeholder__'

// Ghost container 8×8 centred on the grid (GRID_SIZE=12): the footprint matches SPACE_SIZE=8
// (space.actions.ts) so the placeholder is the size of the space really created. The diamond spans
// col_start to col_end+1, so (2 → 9) gives centre = (2 + 10) / 2 = 6 = GRID_SIZE / 2: it appears
// mid-screen.
const PLACEHOLDER_CONTAINER: Container = { id: PLACEHOLDER_ID, label: null, color: SPACE_COLOR, col_start: 2, row_start: 2, col_end: 9, row_end: 9, variant: 'placeholder' }
// A member with no Box open to them starts from a Box of their own, not from the workspace's first
// coworker: nothing can be dropped on it, a click names the Box.
const MEMBER_PLACEHOLDER_CONTAINER: Container = { ...PLACEHOLDER_CONTAINER, readOnly: true }

// SidePanel's `md:` breakpoint.
const PANEL_SHEET_QUERY = '(max-width: 767.98px)'

// Every refused tap of a placement replaces the same toast rather than stacking one per tap.
const PLACEMENT_REFUSED_TOAST_ID = 'placement-refused'

// The placeholder label animates character by character on one unbroken line: an editorial template
// title (unbounded) would overflow the diamond.
function clampLabel(title: string): string {
    return title.length > 24 ? `${title.slice(0, 23)}…` : title
}

export function IsoBoard({ onRequestRecruitAgent, onRequestBoxAgent, initialSpaces = [] }: { onRequestRecruitAgent?: () => void; onRequestBoxAgent?: (spaceId: string) => void; initialSpaces?: SpacePublic[] }) {
    const t = useTranslations('builder.isoBoard')
    const tKit = useKitTranslations()
    const tErrors = useTranslations('errors')
    const tToasts = useTranslations('builder.boardToasts')
    const { workspace } = useSession()
    const { access: workspaceAccess, needsMachineReason } = useWorkspaceAccess()
    const createCoworkers = useWorkspaceFeature('createCoworkers')
    const { cursors, onPointerWorldMove } = useTeamCursors(workspace?.id)
    const agents = useBoardStore(s => s.agents)
    const spaces = useBoardStore(s => s.spaces)
    const sessions = useBoardStore(s => s.sessions)
    const liveLinks = useBoardStore(s => s.liveLinks)
    const mode = useBoardStore(s => s.mode)
    const selectedAgentId = useBoardStore(s => s.selectedAgentId)
    const justPlacedAgentId = useBoardStore(s => s.justPlacedAgentId)
    const recenterSignal = useBoardStore(s => s.recenterSignal)
    const cameraFocus = useBoardStore(s => s.cameraFocus)
    const selectedSpaceId = useBoardStore(s => s.selectedSpaceId)
    // Under md the side panel and the foreman are bottom sheets, the board stays live above them
    // until the side panel's fills the screen (SidePanel).
    const foremanFunnel = useForemanStore(s => s.funnel)
    const belowMd = useIsMobile(PANEL_SHEET_QUERY)
    const dialogCoversBoard = useBoardCoverStore(s => s.covers > 0)
    const windowFocused = usePageAttention() === 'focused'
    const placingAgentId = useBoardStore(s => s.placingAgentId)
    const placement = useBoardStore(s => s.placement)
    const startingFirstAgent = useBoardStore(s => s.startingFirstAgent)
    const hydrated = useBoardStore(s => s.hydrated)

    const pendingTemplate = useOnboardingStore(s => s.pendingTemplate)
    const setPendingFirstAgent = useOnboardingStore(s => s.setPendingFirstAgent)
    const setPendingTemplate = useOnboardingStore(s => s.setPendingTemplate)
    const setPendingShareLink = useOnboardingStore(s => s.setPendingShareLink)
    const markFirstAgentFromPrompt = useOnboardingStore(s => s.markFirstAgentFromPrompt)

    const selectAgent = useBoardStore(s => s.selectAgent)
    const selectSpace = useBoardStore(s => s.selectSpace)
    const pushPlacement = useBoardStore(s => s.pushPlacement)
    const confirmPlacement = useBoardStore(s => s.confirmPlacement)
    const cancelPlacement = useBoardStore(s => s.cancelPlacement)
    const moveAgent = useBoardStore(s => s.moveAgent)
    const updateSpace = useBoardStore(s => s.updateSpace)
    const moveSpace = useBoardStore(s => s.moveSpace)
    const _localUpdateSpace = useBoardStore(s => s._localUpdateSpace)
    const _setResizingSpaceId = useBoardStore(s => s._setResizingSpaceId)
    const recenterBoard = useBoardStore(s => s.recenterBoard)
    const viewer = useBoxViewer()
    const manageableSpaceIds = useManageableSpaceIds()

    // Before client hydration, use the data fetched on the server (no flash). After it, the store is
    // the source of truth and live changes take over.
    const useServerData = !hydrated
    const realSpaces = useServerData ? initialSpaces : spaces

    // Incentive "ghost" block: no space created. It is the entry point for recruiting the first agent
    // (on click: the profiling survey, then the template library). During a placement the container
    // stays the drop zone but switches to the "default" variant (a plain coloured zone that lights up
    // on hover), without the incentive visuals (border beam, glow, "Click to recruit" label).
    const showPlaceholder = realSpaces.length === 0
    const memberWithoutBox = emptyBoardOffersBox(viewer.role, realSpaces.length)
    const [ownBoxOpen, setOwnBoxOpen] = useState(false)
    // A queue whose last tile is placed is no longer a placement: it lives on only to keep its tiles on
    // screen until the real ones arrive.
    const placingFromQueue = !!placement && !placement.installing
    const placing = placingFromQueue || !!placingAgentId
    // A parked template (shared link) replaces the "recruit your first agent" promise with what will
    // actually land, while waiting and while loading.
    const parkedTitle = pendingTemplate ? clampLabel(pendingTemplate.title) : null
    // A workspace not onboarded yet, until the server said where it stands: the welcome page takes it
    // from there, and the board stays empty rather than offering a ghost nobody comes to fill. The
    // states that say something true (an attribution running, a parked template, a placement) keep
    // their ghost, like an onboarded account whose Box was deleted: the placeholder is its only way
    // to the library.
    const guidedByForeman = foremanFunnel === 'unknown' && !workspace?.onboarded_at
    const emptyOnboardingBoard = !memberWithoutBox && guidedByForeman && !startingFirstAgent && !placing && !parkedTitle
    // What the company search finds, laid over the board while it only has the preview to show. The
    // full exploration is read again only once the welcome card is rendered and the account created:
    // before that, the card's stream feeds the same cards.
    const discoveries = useDiscoveriesStore(s => s.state)
    const discoveriesDomain = useDiscoveriesStore(s => s.domain)
    useCompanyDiscoveries(emptyOnboardingBoard)
    const showDiscoveries = emptyOnboardingBoard && !!discoveriesDomain && discoveries.entries.length > 0

    // A Box without an agent invites to recruit one: its pill opens the New agent dialog on the ideas
    // that fit it. Never before hydration, when every Box looks empty, nor during the Foreman's tunnel,
    // which places the Box then the agent, nor when the toolbar's New agent button is itself closed.
    const agentIdeas = useAgentIdeas()
    const industry = useOnboardingIndustry()
    const tSuggestions = useTranslations('agentSuggestions')
    const invitesAgents = hydrated && !!workspace && createCoworkers && !needsMachineReason && !guidedByForeman && !startingFirstAgent && !placement && !placingAgentId && mode !== 'space'
    const boxInvites = useMemo(() => {
        const invites = new Map<string, Pick<Container, 'cta' | 'ctaExamples'>>()
        if (!invitesAgents) return invites
        const agentNames = agents.map(a => a.name)
        for (const space of realSpaces) {
            if (agents.some(a => a.spaceId === space.id)) continue
            invites.set(space.id, {
                cta: boxCtaLabel(space.name, t),
                ctaExamples: boxCtaExamples({ boxName: space.name, industry, ideas: agentIdeas, agentNames }, suggestion => localizeSuggestion(suggestion, tSuggestions)),
            })
        }
        return invites
    }, [invitesAgents, agents, realSpaces, agentIdeas, industry, t, tSuggestions])

    // Boxes 1 to 9 of the keyboard, numbered on the board in reading order.
    const shortcutBoxes = useMemo(() => (showPlaceholder ? [] : orderBoxesForShortcuts(realSpaces).map(space => ({ id: space.id, name: space.name || tKit('isoGrid.untitledBox') }))), [showPlaceholder, realSpaces, tKit])
    const shortcutNumbers = useMemo(() => new Map(shortcutBoxes.map((box, index) => [box.id, index + 1])), [shortcutBoxes])

    const boardContainers = useMemo<Container[]>(
        () =>
            showPlaceholder
                ? emptyOnboardingBoard
                    ? []
                    : [
                          startingFirstAgent
                              ? { ...PLACEHOLDER_CONTAINER, variant: 'loading' as const, placeholderLabel: parkedTitle ? t('settingUpTemplate', { title: parkedTitle }) : t('settingUpCoworker') }
                              : placing
                                ? { ...PLACEHOLDER_CONTAINER, variant: 'default' as const, placeholderLabel: undefined, readOnly: memberWithoutBox }
                                : parkedTitle
                                  ? { ...PLACEHOLDER_CONTAINER, placeholderLabel: t('installTemplate', { title: parkedTitle }) }
                                  : !createCoworkers
                                    ? { ...PLACEHOLDER_CONTAINER, variant: 'default' as const, placeholderLabel: undefined, readOnly: true }
                                    : memberWithoutBox
                                      ? { ...MEMBER_PLACEHOLDER_CONTAINER, placeholderLabel: t('createBox') }
                                      : { ...PLACEHOLDER_CONTAINER, placeholderLabel: t('recruitFirst') },
                      ]
                : realSpaces.map(space => {
                      const invite = boxInvites.get(space.id)
                      const container = containerFromSpace(space, tKit)
                      const number = shortcutNumbers.get(space.id)
                      const numbered = number ? { ...container, label: t('numberedBox', { number, name: container.label ?? '' }) } : container
                      return boxContainerFor(invite ? { ...numbered, ...invite } : numbered, manageableSpaceIds.has(space.id), tErrors('boxManagerOnly'))
                  }),
        [showPlaceholder, emptyOnboardingBoard, startingFirstAgent, placing, parkedTitle, memberWithoutBox, createCoworkers, realSpaces, boxInvites, shortcutNumbers, manageableSpaceIds, t, tKit, tErrors]
    )
    const containers = boardContainers

    const openBilling = useBillingStore(s => s.openBilling)
    const router = useRouter()
    const searchParams = useSearchParams()
    const resumePendingStart = useResumePendingStart()

    // Clicking the placeholder starts recruiting the first agent (instead of selecting it). Under `md`
    // the Foreman is a sheet: a tap on the board closes it, except during the tunnel, which the Foreman
    // drives and which must not close under the finger.
    const dismissForemanSheet = useCallback(() => {
        if (!belowMd || guidedByForeman) return
        const foreman = useForemanStore.getState()
        if (foreman.open) foreman.close()
    }, [belowMd, guidedByForeman])
    const unseenGroups = useCountedUnseenGroups()
    // A coworker opened in this browser before comes back on the conversation left on screen, its
    // results still counted on its badge. Only the first time does it open on the newest result:
    // opening it is what marks it read, and the runs of the same scheduled task go with it.
    const handleTileSelect = useCallback(
        (id: string | null) => {
            dismissForemanSheet()
            const latest = id ? unseenGroups.find(group => group.agentId === id) : undefined
            if (!id || !latest || wasOpenedHere(id)) {
                selectAgent(id)
                return
            }
            const board = useBoardStore.getState()
            board.openAgentChat(id)
            board.setPendingOpenSession({ agentId: id, sessionId: latest.latestSessionId, runId: null })
            void useUnseenRunsStore.getState().markSeen(latest.sessionIds)
        },
        [dismissForemanSheet, selectAgent, unseenGroups]
    )

    const handleSelectSpace = useCallback(
        (id: string | null) => {
            dismissForemanSheet()
            if (id === PLACEHOLDER_ID) {
                if (startingFirstAgent) return
                // Parked template (the paywall was closed): resume the chain, otherwise the wizard
                // would overwrite it and the user would get no feedback.
                if (pendingTemplate) {
                    void resumePendingStart()
                    return
                }
                if (memberWithoutBox) {
                    setOwnBoxOpen(true)
                    return
                }
                onRequestRecruitAgent?.()
                return
            }
            selectSpace(id)
            if (id && boxInvites.has(id) && manageableSpaceIds.has(id)) onRequestBoxAgent?.(id)
        },
        [dismissForemanSheet, startingFirstAgent, pendingTemplate, resumePendingStart, memberWithoutBox, onRequestRecruitAgent, selectSpace, boxInvites, manageableSpaceIds, onRequestBoxAgent]
    )

    // The prompt typed in the landing hero composer, `?prompt=<text>`: it becomes the agent's first
    // message. It travels through sign-in and onboarding in `next`, and this effect parks it then
    // replays the draft (resumePendingStart). The name is asked from the server, because an agent named
    // after the first four words of the sentence reads like a bug; the hero composer sends the one it
    // read (`name`) and the apps with it (`apps`), and then nothing is asked again. Guarded so it never
    // overwrites a populated workspace, never runs twice, nor overwrites an already parked draft.
    //
    // When onboarding is not done, the chain does not restart from here: the prompt describes the
    // wanted agent, not yet the team that goes with it. The marker is set, and the Foreman opens the
    // conversation on it (readArrivingIntent → kickoff marker).
    const heroPromptStarted = useRef(false)
    useEffect(() => {
        const prompt = searchParams.get('prompt')?.trim()
        if (!prompt || heroPromptStarted.current || !workspace || !showPlaceholder) return
        if (hasPendingStart(useOnboardingStore.getState())) return
        heroPromptStarted.current = true
        const foremanTakesOver = !workspace.onboarded_at
        void (async () => {
            const name = readHeroAgentName(searchParams) ?? (await nameAgentFromPromptAction(prompt))
            router.replace('/')
            setPendingFirstAgent({ name, serviceSlugs: readHeroAgentApps(searchParams), kickoff: prompt })
            if (foremanTakesOver) {
                markFirstAgentFromPrompt()
                return
            }
            void resumePendingStart()
        })()
    }, [searchParams, workspace, showPlaceholder, router, resumePendingStart, setPendingFirstAgent, markFirstAgentFromPrompt])

    // IsoGrid calls onConfirmPlacement only on a valid drop (inside a space, not occupied). The plan no
    // longer blocks anything here: an agent placed with no free slot is still created, switched off,
    // and board.store reports it.
    const handleConfirmPlacement = useCallback(
        async (pos: Parameters<typeof confirmPlacement>[0]) => {
            // Onboarding: the drop lands on the fictional space (placeholder), no real engine exists
            // yet. The tiles are stacked, then, once the last is placed, the draft is parked (store +
            // localStorage) and the paywall opens ("hop" on release). The real creation (claim space +
            // agents + kickoff) happens on return from payment, via HomeContent → PostPaymentDialog →
            // startPending, which reads what is parked. Nothing is placed yet, so closing the paywall
            // (or reloading) must preserve everything: cleanup happens only after real creation
            // (useStartPendingAgent / useStartPendingTemplate).
            if (placement && showPlaceholder) {
                if (memberWithoutBox) return
                // A copy cannot land here: without a real Box there is no agent to duplicate. The
                // branch exists so the switch stays exhaustive.
                if (placement.source.kind === 'duplicate') {
                    cancelPlacement()
                    return
                }

                const step = pushPlacement(pos, null)
                if (!step?.done) return

                // Coordinates are taken relative to the placeholder's corner: the space the chain will
                // claim does not live at the same columns.
                const offsets = step.positions.map(p => ({ col: p.col - PLACEHOLDER_CONTAINER.col_start, row: p.row - PLACEHOLDER_CONTAINER.row_start }))
                if (placement.source.kind === 'scratch') {
                    const draft = placement.source.draft
                    setPendingFirstAgent({ name: draft.name, description: draft.description, look: draft.look, serviceSlugs: draft.serviceSlugs, kickoff: draft.kickoff, model: draft.model, offset: offsets[0] })
                } else if (placement.source.kind === 'share') {
                    // Nothing to park beyond the token: the sheet reloads by itself on return and goes
                    // through the placement gate again, this time on a real Space.
                    setPendingShareLink(placement.source.token)
                } else {
                    setPendingTemplate({ slug: placement.source.slug, title: placement.source.title, agentCount: placement.labels.length, offsets })
                }
                cancelPlacement()
                // Paying account without a Space (payment done, claim never made): nothing to sell, go
                // straight on to creation.
                if (isSubscriptionEntitled(workspace?.subscription_status)) {
                    void resumePendingStart()
                    return
                }
                if (!isManagedWorkspace(workspace)) openBilling(undefined, 'iso_drop')
                return
            }
            confirmPlacement(pos, viewer)
        },
        [placement, showPlaceholder, memberWithoutBox, workspace, resumePendingStart, openBilling, cancelPlacement, pushPlacement, setPendingFirstAgent, setPendingTemplate, setPendingShareLink, confirmPlacement, viewer]
    )

    // A tap in a Box that is not a target: either the placement is bound to one Box (a template whose
    // first coworker is placed, a coworker created from a Box's menu), or the Box is one the member
    // does not manage.
    const handlePlacementRefused = useCallback(
        (refusal: PlacementRefusal) => {
            if (refusal === 'elsewhere') {
                const boundBox = placement?.spaceId ? realSpaces.find(s => s.id === placement.spaceId) : undefined
                if (boundBox) toast.info(tToasts('placeInBox', { box: boundBox.name || tKit('isoGrid.untitledBox') }), { id: PLACEMENT_REFUSED_TOAST_ID })
                else if (placement?.spaceId) toast.info(tToasts('placeOutsideBox'), { id: PLACEMENT_REFUSED_TOAST_ID })
                else refuseUnmanagedBox()
                return
            }
            toast.info(tToasts(refusal === 'occupied' ? 'placeOnTakenSpot' : 'placeOutsideBox'), { id: PLACEMENT_REFUSED_TOAST_ID })
        },
        [placement, realSpaces, tToasts, tKit]
    )

    const handleTileMove = useCallback((id: string, pos: Parameters<typeof moveAgent>[1], containerId?: string) => moveAgent(id, pos, containerId, viewer), [moveAgent, viewer])
    const handleTileMoveRefused = useCallback((id: string) => {
        if (useBoardStore.getState().agents.some(a => a.id === id)) refuseUnmanagedBox()
    }, [])
    const handleContainerMove = useCallback((id: string, rect: Parameters<typeof moveSpace>[1]) => moveSpace(id, rect, viewer), [moveSpace, viewer])

    // The placement waits on the Box the member is naming: once it exists the ghost has somewhere
    // to land, and the board frames it, the realtime insert not reframing during a placement.
    const [boxNamedFor, setBoxNamedFor] = useState<PlacementQueue | null>(null)
    const needsBoxFirst = hydrated && placementNeedsBoxFirst({ placing: placingFromQueue, role: viewer.role, manageableSpaceCount: manageableSpaceIds.size })
    const boxFirstOpen = needsBoxFirst && boxNamedFor !== placement
    const namedBoxArrived = !!placement && boxNamedFor === placement && manageableSpaceIds.size > 0
    useEffect(() => {
        if (namedBoxArrived) recenterBoard()
    }, [namedBoxArrived, recenterBoard])

    const [claimTarget, setClaimTarget] = useState<ClaimSpaceTarget | null>(null)
    const [contextTarget, setContextTarget] = useState<BoardContextTarget | null>(null)

    // Memoised derived props: without this, every store update (agent status, liveLinks polling…)
    // recreates these arrays/objects and forces IsoGrid to recompute everything even when nothing
    // visible changes.
    //
    // The queue's tiles already placed: the formation builds up before the user's eyes, and IsoGrid
    // counts them as occupied, so the next one cannot land on them. A tile disappears as soon as the
    // real agent occupies its anchor (the realtime insert replaces it).
    const attentionCounts = useMemo(() => attentionCountByAgent(sessions), [sessions])
    const nextRuns = useNextRuns()
    const resultsByAgent = useMemo(() => {
        const byAgent: Record<string, TileResults> = {}
        for (const group of unseenGroups) {
            const results = (byAgent[group.agentId] ??= { count: 0, items: [] })
            results.count += group.count
            results.items.push({ label: group.label, count: group.count, at: group.at })
        }
        return byAgent
    }, [unseenGroups])
    const boardTiles = useMemo(() => {
        const placed = agents.map(a => boxTileFor(tileFromAgent(a, a.id === justPlacedAgentId, attentionCounts[a.id] ?? 0, workspaceAccess, nextRuns[a.id], resultsByAgent[a.id], tKit), manageableSpaceIds.has(a.spaceId)))
        if (!placement) return placed

        const reserved = placement.placed
            .map((position, index) => ({ position, index }))
            .filter(({ position }) => !agents.some(a => a.position.col === position.col && a.position.row === position.row))
            .map(({ position, index }) => ({ id: `__reserved__${index}`, position, span: AGENT_SPAN, style: { ...agentTileStyle('idle', placement.labels[index]), opacity: 0.6 }, selectable: false, draggable: false }))
        return [...placed, ...reserved]
    }, [agents, attentionCounts, justPlacedAgentId, placement, workspaceAccess, nextRuns, resultsByAgent, manageableSpaceIds, tKit])
    const tiles = boardTiles
    const computedLinks = useMemo(() => linksFromSessions(sessions, liveLinks), [sessions, liveLinks])
    const placingTile = useMemo(() => (placement ? { span: AGENT_SPAN, style: agentTileStyle('idle', placementLabel(placement)) } : undefined), [placement])

    const handleResizeCommit = useCallback(
        (id: string) => {
            const space = useBoardStore.getState().spaces.find(s => s.id === id)
            if (space) updateSpace(id, { col_start: space.col_start, col_end: space.col_end, row_start: space.row_start, row_end: space.row_end }, viewer)
        },
        [updateSpace, viewer]
    )
    // Framing remembered per workspace. The `key` on IsoGrid is essential: switching workspace does not
    // unmount the grid (HomeContent only resets/rehydrates the board store), so without a remount
    // workspace B would open on A's camera then overwrite it.
    const cameraScope = workspace ? `board:${workspace.id}` : null
    const initialCamera = useMemo(() => readCamera(cameraScope), [cameraScope])
    const zoomRef = useRef(initialCamera?.zoom ?? 1)
    const handleCameraChange = useCallback(
        (camera: IsoCamera) => {
            zoomRef.current = camera.zoom
            if (cameraScope) writeCamera(cameraScope, camera)
        },
        [cameraScope]
    )
    const { viewRequest, hud } = useBoardShortcuts({
        enabled: hydrated && !dialogCoversBoard && !placing && mode !== 'space' && !emptyOnboardingBoard && !boxFirstOpen,
        boxes: shortcutBoxes,
        zoomRef,
        insetRight: () => agentPanelInset(belowMd),
    })
    // Switching builder → dashboard: the unmount must commit the write still pending.
    useEffect(() => flushCamera, [])

    // Adding a Box from a face of an existing Box. Closed during onboarding (the placeholder is not a
    // real Box) and during an agent placement, when the
    // board is already telling something else.
    const canAddSpace = !!workspace && createCoworkers && !showPlaceholder && !placing
    const handleContainerAdd = useCallback((spaceId: string, side: ContainerSide) => setClaimTarget({ spaceId, side }), [])
    const handleContainerAddPreview = useCallback(
        (spaceId: string, side: ContainerSide) => {
            const source = realSpaces.find(s => s.id === spaceId)
            return source ? freeRectOnSide(source, side, realSpaces) : null
        },
        [realSpaces]
    )
    // Above md the agent panel slides over the right edge of the board instead of pushing it, so a
    // tile centred on the whole canvas would land under it.
    const focusRequest = useMemo<IsoFocusRequest | null>(
        () => (cameraFocus ? { tileId: cameraFocus.agentId, nonce: cameraFocus.nonce, insetRight: belowMd ? 0 : loadSidePanelWidth(window.innerWidth) + SIDE_PANEL_GAP } : null),
        [cameraFocus, belowMd]
    )
    const handleTileContextMenu = useCallback((agentId: string) => setContextTarget({ kind: 'agent', id: agentId }), [])
    const handleContainerContextMenu = useCallback((spaceId: string) => setContextTarget({ kind: 'space', id: spaceId }), [])

    return (
        <>
            <BoardContextMenu target={contextTarget} onTargetClear={() => setContextTarget(null)} onNewCoworker={spaceId => onRequestBoxAgent?.(spaceId)}>
                <IsoGrid
                    key={cameraScope ?? 'anonymous'}
                    tiles={tiles}
                    containers={containers}
                    liveLinks={computedLinks}
                    mode={mode === 'space' ? 'draw' : 'select'}
                    selectedTileId={selectedAgentId}
                    selectedContainerId={selectedSpaceId}
                    paused={dialogCoversBoard || !windowFocused}
                    closesEyesAtRest
                    placingTileId={placingAgentId}
                    placing={placingFromQueue}
                    placingTile={placingTile}
                    placementContainerId={placement?.spaceId ?? (showPlaceholder ? PLACEHOLDER_ID : null)}
                    clampPlacementToContainer={showPlaceholder}
                    canDraw={!!workspace && createCoworkers}
                    drawColor={SPACE_COLOR}
                    showViewControls
                    viewControlsPlacement="top-right"
                    viewControlsClassName={guidedByForeman ? 'max-md:hidden' : undefined}
                    initialCamera={initialCamera}
                    // A member may reach only Boxes far from the centre of the board: their first view
                    // frames what they can see rather than the middle of the workspace.
                    fitToContent={viewer.role === 'member'}
                    recenterSignal={recenterSignal}
                    focusRequest={focusRequest}
                    viewRequest={viewRequest}
                    onCameraChange={handleCameraChange}
                    onTileSelect={handleTileSelect}
                    onContainerSelect={handleSelectSpace}
                    onConfirmPlacement={handleConfirmPlacement}
                    onPlacementRefused={handlePlacementRefused}
                    onTileMove={handleTileMove}
                    onTileMoveRefused={handleTileMoveRefused}
                    onResizeContainerLocal={_localUpdateSpace}
                    onResizeContainerCommit={handleResizeCommit}
                    onResizingContainerChange={_setResizingSpaceId}
                    onContainerMove={showPlaceholder ? undefined : handleContainerMove}
                    onContainerAdd={canAddSpace ? handleContainerAdd : undefined}
                    containerAddPreview={canAddSpace ? handleContainerAddPreview : undefined}
                    containerAddLabel={t('addBoxOnSide')}
                    onTileContextMenu={handleTileContextMenu}
                    onContainerContextMenu={showPlaceholder ? undefined : handleContainerContextMenu}
                    onPointerWorldMove={onPointerWorldMove}
                    worldOverlay={zoom => <CursorOverlay cursors={cursors} zoom={zoom} />}
                />
            </BoardContextMenu>

            <BoardKeyHud hud={hud} />

            <AnimatePresence>
                {showDiscoveries && discoveriesDomain && (
                    <motion.div key="discoveries" className="pointer-events-none absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.4 }}>
                        <BoardDiscoveries state={discoveries} domain={discoveriesDomain} compact={belowMd} />
                    </motion.div>
                )}
            </AnimatePresence>

            <ClaimSpaceDialog target={claimTarget} onClose={() => setClaimTarget(null)} />
            <ClaimSpaceDialog
                target={null}
                open={boxFirstOpen || ownBoxOpen}
                intro={boxFirstOpen ? BOX_FIRST_INTRO : undefined}
                onCreated={() => {
                    setOwnBoxOpen(false)
                    if (boxFirstOpen) setBoxNamedFor(placement)
                }}
                onClose={() => {
                    setOwnBoxOpen(false)
                    if (boxFirstOpen) cancelPlacement()
                }}
            />
        </>
    )
}
