'use client'

import type { ChatStatus } from 'ai'
import { useTranslations } from 'next-intl'

import { PromptInputButton, PromptInputSubmit } from '@/components/ai-elements/prompt-input'
import { TooltipDisabledReason } from '@/components/ui/tooltip'
import { SquareIcon } from '@/lib/icons'

type ComposerSendProps = {
    status: ChatStatus
    busy: boolean
    uploading: boolean
    hasContent: boolean
    sideMode: boolean
    submitVisible: boolean
    onStop?: () => void
    disabledReason?: string
}

// The send button of the composer, and the Stop beside it when the send button cannot take that shape.
export function ComposerSend({ status, busy, uploading, hasContent, sideMode, submitVisible, onStop, disabledReason }: ComposerSendProps) {
    const t = useTranslations('chat.composer')
    // The submit button reads the conversation, not this tab's stream. After a reload `status` is
    // `ready` while the conversation is still busy, and the composer used to offer Send (or the
    // microphone) with no way to stop the run holding it. With something to send it goes back to
    // being a submit button, which is also what lets Enter queue the message; the Stop it displaced
    // reappears next to it rather than leaving the run unstoppable.
    const canQueue = busy && (hasContent || sideMode) && !uploading
    const submitStatus: ChatStatus = uploading ? 'submitted' : canQueue ? 'ready' : busy && status === 'ready' ? 'streaming' : status
    // A Stop of its own only when the send button cannot take that shape, which is when there is
    // something to send over the run in flight.
    const showStop = Boolean(onStop) && busy && !uploading && canQueue

    return (
        <>
            {showStop && (
                <PromptInputButton tooltip={t('stop')} aria-label={t('stop')} onClick={onStop}>
                    <SquareIcon className="size-4" />
                </PromptInputButton>
            )}
            {submitVisible &&
                (disabledReason && !busy ? (
                    <TooltipDisabledReason reason={disabledReason}>
                        <PromptInputSubmit status={submitStatus} disabled />
                    </TooltipDisabledReason>
                ) : (
                    <PromptInputSubmit status={submitStatus} onStop={busy && !uploading ? onStop : undefined} />
                ))}
        </>
    )
}
