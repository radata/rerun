import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'

import type { useScreenInThread } from './screen/useScreenInThread'
import type { useReadAbove } from './useReadAbove'
import type { useThreadScroll } from './useThreadScroll'

type TranscriptScrollParts = {
    thread: ReturnType<typeof useThreadScroll>
    above: ReturnType<typeof useReadAbove>
    liveScreen: ReturnType<typeof useScreenInThread>
    // The turns above are measured only once the transcript is drawn and no older page is on its way.
    readsAbove: boolean
    onContentSize: () => void
}

// The handlers of the transcript's ScrollView: each event goes to the position of the thread, to the
// reading of the turns above it and to the coworker's live screen.
export function transcriptScrollProps({ thread, above, liveScreen, readsAbove, onContentSize }: TranscriptScrollParts) {
    return {
        onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
            thread.onScroll(nativeEvent)
            const { contentOffset, layoutMeasurement } = nativeEvent
            // A screen from the top of what is drawn, the stretch before it comes in above.
            // Past what the phone holds, the turns before it are read from the hub, then drawn the same way.
            above.onScroll(contentOffset.y, nativeEvent.contentSize.height, layoutMeasurement.height)
            liveScreen.onScroll(contentOffset.y, layoutMeasurement.height)
        },
        onScrollBeginDrag: () => {
            above.onDragStart()
            thread.onDragStart()
        },
        onScrollEndDrag: ({ nativeEvent: { velocity } }: NativeSyntheticEvent<NativeScrollEvent>) => thread.onDragEnd(velocity?.y),
        onMomentumScrollEnd: thread.onMomentumEnd,
        onLayout: (event: LayoutChangeEvent) => {
            above.onViewport(event.nativeEvent.layout.height)
            thread.onViewport(event.nativeEvent.layout.height)
            liveScreen.onViewport(event.nativeEvent.layout.height)
        },
        onContentSizeChange: (_width: number, height: number) => {
            onContentSize()
            thread.onContentHeight(height)
            if (readsAbove) above.onContentHeight(height)
        },
    }
}
