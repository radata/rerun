// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const CURRENT = 3
const OTHER = 9

const mocks = vi.hoisted(() => ({ switchAction: vi.fn(), enter: vi.fn(), begin: vi.fn(), abort: vi.fn() }))

vi.mock('@/app/api/_actions/workspace.actions', () => ({ switchWorkspaceAction: mocks.switchAction }))
vi.mock('@/lib/workspace/workspace-switch', () => ({ enterActiveWorkspace: mocks.enter, beginWorkspaceSwitch: mocks.begin, abortWorkspaceSwitch: mocks.abort }))
vi.mock('@/supabase/session/SessionProvider', () => ({
    useSession: () => ({ workspace: { id: CURRENT }, workspaces: [{ id: CURRENT, name: 'Current' }, { id: OTHER, name: 'Other' }], session: null }),
}))
vi.mock('@/hooks/useErrorText', () => ({ useErrorText: () => () => 'refused' }))
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@rerun/ui/chrome', () => ({ WorkspaceLogoImage: () => null }))
vi.mock('@/components/ui/dropdown-menu', () => ({
    DropdownMenuLabel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    DropdownMenuItem: ({ children, onSelect }: { children: ReactNode; onSelect: () => void }) => (
        <button type="button" onClick={onSelect}>
            {children}
        </button>
    ),
}))

const { WorkspaceSwitchItems } = await import('./WorkspaceSwitchItems')

let container: HTMLDivElement
let root: Root

beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    for (const mock of Object.values(mocks)) mock.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => root.render(<WorkspaceSwitchItems />))
})

afterEach(() => {
    act(() => root.unmount())
    container.remove()
})

async function pick(name: string) {
    const item = [...container.querySelectorAll('button')].find(button => button.textContent === name)
    await act(async () => item?.click())
}

describe('switching workspace from the pill', () => {
    // On an organization's address, `/` alone sends its team to the console: the switch names where it goes.
    it('opens the workspace picked, by name', async () => {
        mocks.switchAction.mockResolvedValue({ ok: true })
        await pick('Other')
        expect(mocks.switchAction).toHaveBeenCalledWith(OTHER)
        expect(mocks.enter).toHaveBeenCalledExactlyOnceWith(OTHER)
    })

    it('stays where it is when the switch is refused', async () => {
        mocks.switchAction.mockResolvedValue({ ok: false, code: 'notMember' })
        await pick('Other')
        expect(mocks.enter).not.toHaveBeenCalled()
        expect(mocks.abort).toHaveBeenCalledOnce()
    })
})
