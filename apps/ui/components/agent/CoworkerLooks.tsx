'use client'

import { isWhiteLabel, type CoworkerSticker } from '@rerun/contracts'
import { CoworkerPortraitsProvider, type PortraitIdentity } from '@rerun/ui/inbox'
import { BuddyLooksProvider, type BuddyLook } from '@rerun/ui/iso-grid'
import { useTranslations } from 'next-intl'
import { useMemo, type ReactNode } from 'react'

import { useBrand } from '@/components/brand/BrandProvider'
import { useForemanName } from '@/hooks/useForemanName'
import type { IsoAgent } from '@/lib/board/types'
import { useBoardStore } from '@/stores/board.store'

// A picture is up to 24,000 characters: its length and its end tell two apart.
function stickerKey(sticker: CoworkerSticker | undefined) {
    if (!sticker) return ''
    if (sticker.kind === 'image') return `image:${sticker.src.length}:${sticker.src.slice(-32)}`
    return sticker.kind === 'icon' ? `icon:${sticker.icon}` : `emoji:${sticker.emoji}`
}

// The agents array changes with every status; the looks almost never. Selecting this string keeps
// every buddy of the page from drawing again each time a coworker starts or ends a run.
function looksSignature(agents: IsoAgent[]) {
    return agents.flatMap(agent => (agent.look ? [`${agent.id} ${agent.look.eyes} ${agent.look.mouth} ${agent.look.color} ${agent.look.material ?? 'classic'} ${stickerKey(agent.look.sticker)}`] : [])).join('\n')
}

function looksOf(agents: IsoAgent[]) {
    return new Map<string, BuddyLook>(agents.flatMap(agent => (agent.look ? [[agent.id, agent.look] as const] : [])))
}

// The same for the name and the picture each coworker shows in a white label workspace.
function portraitsSignature(agents: IsoAgent[]) {
    return agents.map(agent => `${agent.id}\t${agent.name}\t${agent.look?.image?.url ?? ''}`).join('\n')
}

function portraitsOf(agents: IsoAgent[]) {
    return new Map<string, PortraitIdentity>(agents.map(agent => [agent.id, { name: agent.name, imageUrl: agent.look?.image?.url ?? null }]))
}

// Every buddy under it wears the look its coworker was given. In a white label workspace every
// coworker wears its picture or its initials instead, and what still names a Chief of Staff (a
// message from before it went) its initials rather than Rerun's orb.
export function CoworkerLooks({ children }: { children: ReactNode }) {
    const signature = useBoardStore(s => looksSignature(s.agents))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature is what tells a look changed
    const looks = useMemo(() => looksOf(useBoardStore.getState().agents), [signature])
    const brand = useBrand()
    const looksProvided = <BuddyLooksProvider looks={looks}>{children}</BuddyLooksProvider>
    return isWhiteLabel(brand) ? <WhiteLabelPortraits>{looksProvided}</WhiteLabelPortraits> : looksProvided
}

function WhiteLabelPortraits({ children }: { children: ReactNode }) {
    const t = useTranslations('workspaceView')
    const chiefOfStaffName = t('foreman.name', useForemanName())
    const signature = useBoardStore(s => portraitsSignature(s.agents))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature is what tells a name or a picture changed
    const coworkers = useMemo(() => portraitsOf(useBoardStore.getState().agents), [signature])
    const chiefOfStaff = useMemo(() => ({ name: chiefOfStaffName, imageUrl: null }), [chiefOfStaffName])
    return (
        <CoworkerPortraitsProvider coworkers={coworkers} chiefOfStaff={chiefOfStaff}>
            {children}
        </CoworkerPortraitsProvider>
    )
}
