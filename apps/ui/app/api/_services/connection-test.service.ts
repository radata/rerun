import { AppError } from '@/lib/i18n/action-error'
import type { EngineMcpServerStatus } from '@/lib/engine/types'
import { judgeConnection, looksMasked, PROBLEM_ERROR_CODE, type ConnectionTest } from '@/lib/services/connection-test'

// A masked key is refused before anything is stored or dialed.
export function refuseMaskedKey(name: string, secrets: Array<string | undefined>): void {
    if (secrets.some(value => value && looksMasked(value))) throw new AppError('serviceKeyMasked', { name })
}

type ConnectionUnderTest = {
    name: string
    // The person typed the server's address: nobody answering there is theirs to fix.
    custom: boolean
    servers: Array<{ name: string; url?: string }>
    probe: () => Promise<EngineMcpServerStatus[] | null>
    // Takes back what the install just stored, so nothing refused is left looking connected.
    undo: () => Promise<void>
    // Set when nothing carried a key and a browser sign-in is on offer: a server that turns the call
    // away asks for that sign-in, it refused no key.
    waitForSignIn?: () => Promise<void>
}

// Dials what was just connected. A refusal undoes it and throws the reason for the form to show; an
// outage keeps it, the key may well be right, and so does a sign-in the server asks for. Null when nothing could be dialed (an engine that
// predates the probe, a box that does not answer): the install stands, as it did before the test.
export async function testConnection({ name, custom, servers, probe, undo, waitForSignIn }: ConnectionUnderTest): Promise<ConnectionTest | null> {
    if (servers.length === 0) return null
    const probed = await probe().catch(() => null)
    if (!probed || probed.length === 0) return null
    const verdict = judgeConnection(
        probed,
        Object.fromEntries(servers.map(server => [server.name, server.url])),
        custom,
    )
    if (verdict.outcome !== 'refused') return verdict
    if (verdict.problem === 'rejected' && waitForSignIn) {
        await waitForSignIn()
        return null
    }
    await undo()
    const reason = verdict.error ? verdict.error.slice(0, 200) : ''
    throw new AppError(PROBLEM_ERROR_CODE[verdict.problem], { name, host: verdict.host ?? '', reason })
}
