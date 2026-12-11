import type { MachineHealthView } from '@rerun/contracts'
import { act, renderHook } from '@testing-library/react-native'

import { AWAY_REFRESH_MS, reportMachineHealth, useMachineBack, useMachineReadEvery, useMachineTransition } from './machine-transition'

jest.mock('@/auth/AuthProvider', () => ({ useAuth: () => ({ me: { workspace: { id: 7 } }, session: null }) }))
jest.mock('@/api/machine', () => ({ fetchMachineHealth: jest.fn() }))

const backup = { kind: 'backup' as const, minutesLeft: 3, progress: 0.4 }
const restarting = { kind: 'restarting' as const, minutesLeft: null, progress: null }
const saturated = { kind: 'saturated' as const, diskLevel: null, diskUsedGib: null, diskGib: null, memoryLimitGb: null }

// The next read of a screen's poll, never in the same moment as the one before.
async function read(view: MachineHealthView, workspaceId = 7) {
    await act(async () => {
        jest.advanceTimersByTime(AWAY_REFRESH_MS)
        reportMachineHealth(workspaceId, view)
    })
}

describe('the machine of the workspace on the phone', () => {
    beforeEach(async () => {
        jest.useFakeTimers()
        await read({ alert: null, transition: null }, 99)
    })

    afterEach(() => jest.useRealTimers())

    it('shows a backup at once, then says the machine is back for a moment', async () => {
        const { result } = await renderHook(() => ({ transition: useMachineTransition(), back: useMachineBack() }))
        await read({ alert: null, transition: backup })
        expect(result.current).toEqual({ transition: backup, back: false })
        await read({ alert: null, transition: null })
        expect(result.current).toEqual({ transition: null, back: true })
        await act(async () => jest.advanceTimersByTime(5_000))
        expect(result.current.back).toBe(false)
    })

    it('waits for a second silent read before it says the machine is restarting, and reads faster meanwhile', async () => {
        const { result } = await renderHook(() => ({ transition: useMachineTransition(), every: useMachineReadEvery(60_000) }))
        await read({ alert: null, transition: null })
        expect(result.current.every).toBe(60_000)
        await read({ alert: null, transition: restarting })
        expect(result.current).toEqual({ transition: null, every: AWAY_REFRESH_MS })
        await read({ alert: null, transition: restarting })
        expect(result.current.transition).toEqual(restarting)
    })

    it('counts two screens reading the same moment as one read', async () => {
        const { result } = await renderHook(() => useMachineTransition())
        await read({ alert: null, transition: restarting })
        await act(async () => reportMachineHealth(7, { alert: null, transition: restarting }))
        expect(result.current).toBeNull()
    })

    it('does not say a machine that turned saturated is back', async () => {
        const { result } = await renderHook(() => useMachineBack())
        await read({ alert: null, transition: backup })
        await read({ alert: saturated, transition: null })
        expect(result.current).toBe(false)
    })

    it('reads nothing away from a hub that predates the transition', async () => {
        const { result } = await renderHook(() => useMachineTransition())
        await read({ alert: null })
        expect(result.current).toBeNull()
    })
})
