// @vitest-environment happy-dom
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The Skills screen stays open beside the chat: a run that deletes or writes skills shows on it
// without opening it again (RER-986).

type Listing = { slug: string; name: string; description: string; body: string; files: string[]; fromConnector: boolean }

const engine = vi.hoisted(() => ({
    listings: [] as (() => Promise<Listing[] | null>)[],
}))
const editor = vi.hoisted(() => ({ onDone: null as (() => void) | null }))
const skillOf = (slug: string): Listing => ({ slug, name: slug, description: '', body: '', files: [], fromConnector: slug === 'github-usage' })
const answer = (slugs: string[]) => () => Promise.resolve(slugs.map(skillOf))

const openBrainSkill = vi.hoisted(() => () => {})
const translate = vi.hoisted(() => (key: string, values?: Record<string, unknown>) => (key === 'count' ? `${values?.count} skills` : key))
const errorText = vi.hoisted(() => () => 'error')

vi.mock('@/app/api/_actions/agent.actions', () => ({
    listSkillsAction: vi.fn(() => (engine.listings.length > 1 ? engine.listings.shift()! : engine.listings[0])()),
    listSkillSummariesAction: vi.fn(async () => null),
    importSkillAction: vi.fn(),
}))
vi.mock('@/app/api/_actions/brain.actions', () => ({
    listBrainSkillsAction: vi.fn(async () => ({ skills: [], boxes: [], coworkers: [], available: false, audienceAvailable: false })),
    setCoworkerUsesBrainSkillAction: vi.fn(),
}))
vi.mock('next-intl', () => ({ useTranslations: () => translate }))
vi.mock('@/hooks/useErrorText', () => ({ useErrorText: () => errorText }))
vi.mock('@/hooks/useBoxAccess', () => ({ useCanManageAgent: () => true }))
vi.mock('@/hooks/useBoxManageReason', () => ({ useBoxManageReason: () => undefined }))
vi.mock('@/stores/workspace-settings.store', () => ({ useWorkspaceSettingsStore: () => openBrainSkill }))
vi.mock('@/components/agent/skills/SkillEditor', () => ({
    SkillEditor: ({ onDone }: { onDone: () => void }) => {
        editor.onDone = onDone
        return null
    },
}))
vi.mock('@/components/agent/skills/AgentBrainSkills', () => ({ AddFromBrain: () => null, BrainSkillOrigin: () => null, RemoveFromBrainSkill: () => null }))
vi.mock('@/components/brain/ShareSkillToBrainDialog', () => ({ ShareSkillToBrainDialog: () => null }))
vi.mock('@/components/ui/panel-steps', () => ({ PanelSteps: ({ children }: { children: ReactNode }) => h('div', null, children) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { AgentPanelSkills } = await import('./AgentPanelSkills')
const { invalidateAgentSkillSummaries } = await import('@/hooks/useAgentSkillSummaries')

const SEVENTEEN = ['github-usage', ...Array.from({ length: 16 }, (_, i) => `saas-${i}`)]
const flush = () => act(async () => await new Promise(resolve => setTimeout(resolve, 0)))

let root: Root | null = null
let container: HTMLDivElement

async function mount(agentId: string, focusSlug: string | null = null) {
    container = document.createElement('div')
    root = createRoot(container)
    await act(async () => root!.render(h(AgentPanelSkills, { agentId, agentName: 'BruteOS', focusSlug })))
    await flush()
}

afterEach(() => {
    act(() => root?.unmount())
    root = null
    editor.onDone = null
})

describe('AgentPanelSkills', () => {
    it('drops the skills a run deleted while it stays open', async () => {
        engine.listings = [answer(SEVENTEEN), answer(['github-usage'])]
        await mount('cos')
        expect(container.textContent).toContain('17 skills')

        act(() => invalidateAgentSkillSummaries('cos'))
        await flush()

        expect(container.textContent).toContain('1 skills')
        expect(container.textContent).not.toContain('saas-0')
    })

    it('keeps the list on screen while it reads it again', async () => {
        let release: (skills: Listing[]) => void = () => {}
        engine.listings = [answer(['github-usage', 'saas-0']), () => new Promise(resolve => (release = resolve)), answer(['github-usage'])]
        await mount('cos-pending')

        act(() => invalidateAgentSkillSummaries('cos-pending'))
        await flush()
        expect(container.textContent).toContain('saas-0')

        await act(async () => release([skillOf('github-usage')]))
        await flush()
        expect(container.textContent).not.toContain('saas-0')
    })

    it('keeps the last reading when an older one answers after it', async () => {
        let releaseOlder: (skills: Listing[]) => void = () => {}
        engine.listings = [answer(SEVENTEEN), () => new Promise(resolve => (releaseOlder = resolve)), answer(['github-usage'])]
        await mount('cos-crossing')

        act(() => invalidateAgentSkillSummaries('cos-crossing'))
        await flush()
        act(() => invalidateAgentSkillSummaries('cos-crossing'))
        await flush()
        expect(container.textContent).toContain('1 skills')
        await act(async () => releaseOlder(SEVENTEEN.map(skillOf)))
        await flush()

        expect(container.textContent).toContain('1 skills')
    })

    it('keeps the list on screen when a reading fails', async () => {
        engine.listings = [answer(SEVENTEEN), () => Promise.resolve(null)]
        await mount('cos-down')

        act(() => invalidateAgentSkillSummaries('cos-down'))
        await flush()

        expect(container.textContent).toContain('17 skills')
        expect(container.textContent).toContain('saas-0')
    })

    it('shows the skeleton while it reads again after the editor, never the list from before', async () => {
        let release: (skills: Listing[]) => void = () => {}
        engine.listings = [answer(SEVENTEEN), () => new Promise(resolve => (release = resolve)), answer(['github-usage'])]
        await mount('cos-editor', 'saas-0')
        expect(editor.onDone).not.toBeNull()

        act(() => editor.onDone!())
        await flush()
        expect(container.textContent).not.toContain('saas-0')

        await act(async () => release([skillOf('github-usage')]))
        await flush()
        expect(container.textContent).toContain('1 skills')
    })

    it('reads nothing again for another coworker', async () => {
        engine.listings = [answer(SEVENTEEN), answer(['github-usage'])]
        await mount('odin')

        act(() => invalidateAgentSkillSummaries('someone-else'))
        await flush()

        expect(container.textContent).toContain('17 skills')
    })
})
