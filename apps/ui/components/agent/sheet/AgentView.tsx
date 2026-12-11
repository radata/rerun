'use client'

import { AGENT_TABS, useAgentTabAllowed } from '@/components/agent/agent-tabs'
import { AgentViewBody } from '@/components/agent/sheet/AgentViewBody'
import { SidePanelTabSwitcher } from '@/components/layout/SidePanelTabSwitcher'
import { Button } from '@/components/ui/button'
import { useAgentBuddyMood } from '@/hooks/useAgentBuddyMood'
import { useConnectorServices } from '@/hooks/useConnectorServices'
import { AGENT_SHEET_VIEWS, agentSheetViewOf, type AgentViewTab } from '@/lib/board/agent-sheet-views'
import type { IsoAgent } from '@/lib/board/types'
import { ChevronLeftIcon, XIcon } from '@/lib/icons'
import { AgentBuddy } from '@rerun/ui/iso-grid'
import { useTranslations } from 'next-intl'
import type { ReactNode } from 'react'

const TAB_ICONS = Object.fromEntries(AGENT_TABS.map(tab => [tab.id, tab.icon]))

type AgentViewProps = {
    agent: IsoAgent
    tab: AgentViewTab
    onTabChange: (tab: AgentViewTab) => void
    onBack: () => void
    onClose: () => void
    onOpenSession: (sessionId: string, title: string, runId: string | null) => void
    // Covers the screen's body and leaves its header, whose back button is the way out.
    overlay?: ReactNode
    // Who the breadcrumb shows when it is not a coworker's buddy.
    avatar?: ReactNode
    // Tabs this coworker has no use for, on top of the ones a flag or a role hides.
    withoutTabs?: readonly AgentViewTab[]
}

/** The breadcrumb over a screen of a card, owner / screen: its first step goes back to the card. */
export function AgentViewHeader({ name, avatar, title, onBack, onClose }: { name: string; avatar: ReactNode; title: string; onBack: () => void; onClose: () => void }) {
    const t = useTranslations('agent.agentView')
    return (
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2">
            <Button variant="ghost" size="sm" onClick={onBack} className="min-w-0 shrink ps-1.5">
                <ChevronLeftIcon className="size-4" />
                <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-muted">{avatar}</span>
                <span className="truncate text-muted-foreground">{name}</span>
            </Button>
            <span className="text-muted-foreground/50">/</span>
            <span className="shrink-0 px-1.5 text-sm font-semibold">{title}</span>
            <Button aria-label={t('closePanel')} variant="ghost" size="icon-sm" onClick={onClose} className="ms-auto">
                <XIcon className="size-4" />
            </Button>
        </div>
    )
}

/** A screen of the coworker, in place of the thread. Its header is a breadcrumb, coworker / screen, whose first step goes back to the card. */
export function AgentView({ agent, tab, onTabChange, onBack, onClose, onOpenSession, overlay, avatar, withoutTabs }: AgentViewProps) {
    const t = useTranslations('agent.agentView')
    const mood = useAgentBuddyMood(agent.id)
    const servicesNeedConfig = useConnectorServices(agent.id).needsConfig
    const allowed = useAgentTabAllowed()
    const hidden = (id: AgentViewTab) => !!withoutTabs?.includes(id) || !allowed(id)
    const siblings: readonly AgentViewTab[] = AGENT_SHEET_VIEWS[agentSheetViewOf(tab)]
    const shown: AgentViewTab = hidden(tab) ? (siblings.find(id => !hidden(id)) ?? siblings[0]) : tab
    const view = agentSheetViewOf(shown)
    const switcherTabs = (AGENT_SHEET_VIEWS[view] as readonly AgentViewTab[])
        .filter(id => !hidden(id))
        .map(id => ({ id, icon: TAB_ICONS[id], label: t(`tabs.${id}`), dot: id === 'services' && servicesNeedConfig }))

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <AgentViewHeader name={agent.name} avatar={avatar ?? <AgentBuddy agentId={agent.id} mood={mood} size={16} facing="right" closesEyesAtRest />} title={t(`views.${view}`)} onBack={onBack} onClose={onClose} />
            <SidePanelTabSwitcher tabs={switcherTabs} value={shown} onChange={onTabChange} />
            <div className="relative min-h-0 flex-1 overflow-hidden">
                <div className="absolute inset-0 flex flex-col">
                    {!hidden(shown) && <AgentViewBody agent={agent} tab={shown} onOpenSession={onOpenSession} />}
                </div>
                {overlay && <div className="absolute inset-0 z-10 flex flex-col bg-background">{overlay}</div>}
            </div>
        </div>
    )
}
