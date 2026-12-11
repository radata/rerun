import { act, renderHook, waitFor } from '@testing-library/react-native'

import { useAudioFilePlayback } from './useAudioFilePlayback'

const FILE_URL = 'https://hub.test/api/files/raw?agentId=agent-1&path=out%2Fintro.mp3'

const mockPlayer = { play: jest.fn(), pause: jest.fn(), seekTo: jest.fn(async () => {}), replace: jest.fn() }
const mockSources: unknown[] = []
let mockCaller: { accessToken: string; workspaceId: number } | null = null
let mockStatus = { playing: false, currentTime: 0, duration: 30, isLoaded: true, didJustFinish: false }

jest.mock('expo-audio', () => ({
    setAudioModeAsync: jest.fn(async () => {}),
    useAudioPlayer: (source: unknown) => {
        mockSources.push(source)
        return mockPlayer
    },
    useAudioPlayerStatus: () => mockStatus,
}))
jest.mock('./CardParts', () => ({ useCaller: () => mockCaller }))
jest.mock('@/api/files', () => ({ fileHeadersFor: (caller: { accessToken: string }) => ({ Authorization: `Bearer ${caller.accessToken}` }) }))

beforeEach(() => {
    jest.clearAllMocks()
    mockSources.length = 0
    mockCaller = { accessToken: 'token-1', workspaceId: 1 }
    mockStatus = { playing: false, currentTime: 0, duration: 30, isLoaded: true, didJustFinish: false }
})

describe("an audio file's player", () => {
    it('keeps the same player when the token is refreshed', async () => {
        const { rerender } = await renderHook(() => useAudioFilePlayback(FILE_URL))
        mockCaller = { accessToken: 'token-2', workspaceId: 1 }
        await rerender({})
        expect(new Set(mockSources.map(source => JSON.stringify(source)))).toEqual(new Set([JSON.stringify({ uri: FILE_URL, headers: { Authorization: 'Bearer token-1' } })]))
        expect(mockPlayer.replace).not.toHaveBeenCalled()
    })

    it('plays on with the fresh token from where it was paused', async () => {
        const { result, rerender } = await renderHook(() => useAudioFilePlayback(FILE_URL))
        mockCaller = { accessToken: 'token-2', workspaceId: 1 }
        mockStatus = { ...mockStatus, currentTime: 12 }
        await rerender({})
        await act(async () => result.current.toggle())
        await waitFor(() => expect(mockPlayer.play).toHaveBeenCalledTimes(1))
        expect(mockPlayer.replace).toHaveBeenCalledWith({ uri: FILE_URL, headers: { Authorization: 'Bearer token-2' } })
        expect(mockPlayer.seekTo).toHaveBeenCalledWith(12)

        await act(async () => result.current.toggle())
        await waitFor(() => expect(mockPlayer.play).toHaveBeenCalledTimes(2))
        expect(mockPlayer.replace).toHaveBeenCalledTimes(1)
    })

    it('waits for the person to be signed in before it loads anything', async () => {
        mockCaller = null
        const { rerender } = await renderHook(() => useAudioFilePlayback(FILE_URL))
        expect(mockSources.at(-1)).toBeNull()
        mockCaller = { accessToken: 'token-1', workspaceId: 1 }
        await rerender({})
        expect(mockSources.at(-1)).toEqual({ uri: FILE_URL, headers: { Authorization: 'Bearer token-1' } })
    })
})
