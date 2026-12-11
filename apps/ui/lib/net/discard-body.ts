import { bestEffort } from '@rerun/contracts'

// Lets go of the body of a response nobody reads, or of a stream taken from one. Never awaited: Next
// tees the body of a fetch, and cancelling one branch of a tee only settles once the other branch is
// cancelled too, so the await hangs the request until its maxDuration (RER-893). A locked stream already
// has a reader (the fetch of an upload the engine refused): cancelling it could only reject.
export function discardBody(source: Response | ReadableStream): void {
    const body = source instanceof ReadableStream ? source : source.body
    if (body && !body.locked) bestEffort(body.cancel(), 'discard a response body')
}
