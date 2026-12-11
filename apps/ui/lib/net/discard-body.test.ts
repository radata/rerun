import { setBestEffortReporter } from '@rerun/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { discardBody } from './discard-body'

function responseWithCancel(cancel: () => Promise<void>): Response {
    return { body: { cancel } } as unknown as Response
}

afterEach(() => setBestEffortReporter(null))

describe('discardBody', () => {
    it('starts the cancel without waiting for it to settle', () => {
        const cancel = vi.fn(() => new Promise<void>(() => {}))

        expect(discardBody(responseWithCancel(cancel))).toBeUndefined()
        expect(cancel).toHaveBeenCalledOnce()
    })

    it('reports a cancel that fails instead of losing it', async () => {
        const reporter = vi.fn()
        setBestEffortReporter(reporter)
        const failure = new Error('stream already errored')

        discardBody(responseWithCancel(() => Promise.reject(failure)))
        await vi.waitFor(() => expect(reporter).toHaveBeenCalledWith(failure, 'discard a response body', undefined))
    })

    it('cancels a stream handed on its own', async () => {
        let cancelled = false
        const stream = new ReadableStream({ cancel: () => void (cancelled = true) })

        discardBody(stream)
        await vi.waitFor(() => expect(cancelled).toBe(true))
    })

    it('leaves alone a stream a reader already holds, without reporting anything', async () => {
        const reporter = vi.fn()
        setBestEffortReporter(reporter)
        const stream = new ReadableStream()
        stream.getReader()

        expect(() => discardBody(stream)).not.toThrow()
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(reporter).not.toHaveBeenCalled()
    })

    it('does nothing for a response without a body', () => {
        expect(() => discardBody(new Response(null, { status: 204 }))).not.toThrow()
    })
})
