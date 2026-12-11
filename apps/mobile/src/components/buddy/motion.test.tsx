import { render } from '@testing-library/react-native'
import { View } from 'react-native'
import * as Reanimated from 'react-native-reanimated'

import { BuddyClock, useBlinkScale, useStretch, useSweep } from './motion'

// The frame callback as Reanimated hands it out: running at first when started automatically, then
// whatever its last `setActive` said.
function watchFrameCallback() {
    let autostart: boolean | undefined
    const frameCallback = { callbackId: 1, isActive: false, setActive: jest.fn() }
    jest.spyOn(Reanimated, 'useFrameCallback').mockImplementation((_callback, start) => {
        autostart = start ?? true
        return frameCallback
    })
    return { running: () => (frameCallback.setActive.mock.lastCall?.[0] as boolean | undefined) ?? autostart }
}

function Blinking() {
    useBlinkScale(0)
    return <View />
}

function Still() {
    useBlinkScale(null)
    useStretch(null)
    useSweep(false)
    return <View />
}

describe('BuddyClock', () => {
    afterEach(() => jest.restoreAllMocks())

    it('stands still while nothing on screen reads it (RER-982)', async () => {
        const clock = watchFrameCallback()
        await render(
            <BuddyClock>
                <View />
            </BuddyClock>
        )
        expect(clock.running()).toBe(false)
    })

    it('runs while a face blinks, and stops once the last one is gone', async () => {
        const clock = watchFrameCallback()
        const view = await render(
            <BuddyClock>
                <Blinking />
                <Blinking />
            </BuddyClock>
        )
        expect(clock.running()).toBe(true)

        await view.rerender(
            <BuddyClock>
                <Blinking />
            </BuddyClock>
        )
        expect(clock.running()).toBe(true)

        await view.rerender(
            <BuddyClock>
                <View />
            </BuddyClock>
        )
        expect(clock.running()).toBe(false)
    })

    it('is never started by a face held open, a buddy standing still or one at rest from work', async () => {
        const clock = watchFrameCallback()
        await render(
            <BuddyClock>
                <Still />
            </BuddyClock>
        )
        expect(clock.running()).toBe(false)
    })

    it('stands still under a covered Home even while its buddies blink, and runs again once it is back', async () => {
        // A frozen screen keeps its readers signed up: only `resting` tells the clock nobody sees them.
        jest.spyOn(Reanimated, 'useAnimatedReaction').mockImplementation((prepare, react) => react(prepare(), null))
        const clock = watchFrameCallback()
        const covered = { value: true } as Reanimated.SharedValue<boolean>
        const view = await render(
            <BuddyClock resting={covered}>
                <Blinking />
                <Blinking />
            </BuddyClock>
        )
        expect(clock.running()).toBe(false)

        covered.value = false
        await view.rerender(
            <BuddyClock resting={covered}>
                <Blinking />
                <Blinking />
            </BuddyClock>
        )
        expect(clock.running()).toBe(true)
    })

    it('stays still when the phone asks for less motion', async () => {
        jest.spyOn(Reanimated, 'useReducedMotion').mockReturnValue(true)
        const clock = watchFrameCallback()
        await render(
            <BuddyClock>
                <Blinking />
            </BuddyClock>
        )
        expect(clock.running()).toBe(false)
    })
})
