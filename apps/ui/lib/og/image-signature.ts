import { createHmac, timingSafeEqual } from 'node:crypto'

// Every capture starts a browser, and a render page draws what its query asks for on our own domain:
// only a query our server signed is honoured.
function getSecret(): string {
    const secret = process.env.BOARD_IMAGE_SECRET
    if (!secret) throw new Error('BOARD_IMAGE_SECRET is not set')
    return secret
}

export function signImageQuery(query: string): string {
    return createHmac('sha256', getSecret()).update(query).digest('base64url')
}

export function imageQuerySigned(query: string, signature: string): boolean {
    const given = Buffer.from(signature)
    const expected = Buffer.from(signImageQuery(query))
    return given.length === expected.length && timingSafeEqual(given, expected)
}
