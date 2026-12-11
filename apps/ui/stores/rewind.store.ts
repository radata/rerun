import { hubPath, mobileApi, rewindViewSchema, type RewindView, type RewindYear } from '@rerun/contracts'
import { create } from 'zustand'

import { rewindYearOpen } from '@/lib/rewind/period'

const seenKey = (year: number, workspaceId: number) => `rerun_rewind_${year}_seen:${workspaceId}`
const cornerKey = (year: number, workspaceId: number) => `rerun_rewind_${year}_corner:${workspaceId}`

// Read through the route rather than a server action: the machine may take a while to add up its year,
// and a server action would hold every other action of the tab behind it.
async function readRewind(): Promise<RewindView | null> {
    try {
        const res = await fetch(hubPath(mobileApi.getRewind, {}))
        if (!res.ok) return null
        const view = rewindViewSchema.safeParse(await res.json())
        return view.success ? view.data : null
    } catch {
        return null
    }
}

function stored(key: string): boolean {
    try {
        return localStorage.getItem(key) === '1'
    } catch {
        return false
    }
}

function store(key: string) {
    try {
        localStorage.setItem(key, '1')
    } catch {}
}

type RewindState = {
    workspaceId: number | null
    year: RewindYear | null
    // The address of its public page, once a member shared it.
    shareUrl: string | null
    open: boolean
    // The corner card waits until the story is watched or the card is closed.
    cornerShown: boolean
    load: (workspaceId: number) => Promise<RewindYear | null>
    // True once the story opened on its own for this workspace and year.
    alreadySeen: () => boolean
    openRewind: () => void
    close: () => void
    dismissCorner: () => void
    setShareUrl: (shareUrl: string | null) => void
}

export const useRewindStore = create<RewindState>((set, get) => ({
    workspaceId: null,
    year: null,
    shareUrl: null,
    open: false,
    cornerShown: false,
    load: async workspaceId => {
        if (get().workspaceId === workspaceId) return get().year
        set({ workspaceId, year: null, shareUrl: null, open: false, cornerShown: false })
        if (rewindYearOpen() === null) return null
        const view = await readRewind()
        if (get().workspaceId !== workspaceId || !view?.year) return null
        set({ year: view.year, shareUrl: view.shareUrl, cornerShown: !stored(cornerKey(view.year.year, workspaceId)) })
        return view.year
    },
    alreadySeen: () => {
        const { year, workspaceId } = get()
        return !year || workspaceId === null || stored(seenKey(year.year, workspaceId))
    },
    openRewind: () => {
        const { year, workspaceId } = get()
        if (!year || workspaceId === null) return
        store(seenKey(year.year, workspaceId))
        store(cornerKey(year.year, workspaceId))
        set({ open: true, cornerShown: false })
    },
    close: () => set({ open: false }),
    dismissCorner: () => {
        const { year, workspaceId } = get()
        if (year && workspaceId !== null) store(cornerKey(year.year, workspaceId))
        set({ cornerShown: false })
    },
    setShareUrl: shareUrl => set({ shareUrl }),
}))
