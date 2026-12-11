// Wall clocks in a time zone without a date library. Everything goes through Intl, which maps an
// absolute instant to exactly one wall clock through the tz database: no offset arithmetic of ours
// can drift across a DST transition, and half-hour zones (Asia/Kolkata) work for free.

export type LocalParts = {
    year: number
    month: number
    day: number
    hour: number
    minute: number
    weekday: number
}

const MINUTE_MS = 60_000

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
    let formatter = formatters.get(timeZone)
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', {
            timeZone,
            // hourCycle rather than hour12: false, which renders midnight as "24" on some engines.
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        })
        formatters.set(timeZone, formatter)
    }
    return formatter
}

// An IANA time zone the runtime knows, as Intl reads it: a fiche keeps one only if it resolves.
export function isValidTimeZone(timeZone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone })
        return true
    } catch {
        return false
    }
}

export function getLocalParts(date: Date, timeZone: string): LocalParts {
    const parts = formatterFor(timeZone).formatToParts(date)
    const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(part => part.type === type)?.value)
    const year = value('year')
    const month = value('month')
    const day = value('day')
    // Re-projecting the wall-clock date as UTC gives the local weekday without ever parsing a
    // locale-dependent weekday string.
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
    return { year, month, day, hour: value('hour'), minute: value('minute'), weekday }
}

function offsetMsAt(date: Date, timeZone: string): number {
    const parts = getLocalParts(date, timeZone)
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(date.getTime() / MINUTE_MS) * MINUTE_MS
}

/**
 * Earliest instant whose wall clock in `timeZone` is at or after the given local time. The offset
 * is a fixpoint (an offset depends on the instant, which depends on the offset), and a spring
 * forward can make the requested wall time not exist at all, which the final correction absorbs.
 */
export function zonedWallTimeToInstant(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
    const target = Date.UTC(year, month - 1, day, hour, minute)
    let guess = new Date(target - offsetMsAt(new Date(target), timeZone))
    guess = new Date(target - offsetMsAt(guess, timeZone))

    const back = getLocalParts(guess, timeZone)
    const backMs = Date.UTC(back.year, back.month - 1, back.day, back.hour, back.minute)
    return backMs < target ? new Date(guess.getTime() + (target - backMs)) : guess
}
