// The Rewind of a year opens on 10 December and stays until the end of January: the story of the
// year, told while it ends and in the first weeks of the next one. A condition of the product, read
// from the date, never a flag.
const OPENS = { month: 11, day: 10 }
const CLOSES_AFTER = { month: 0, day: 31 }

// The year whose Rewind can be watched on this date, null outside the window. Dates are read in
// UTC: a day early or late in a far time zone does not matter for a seven week window.
export function rewindYearOpen(now: Date = new Date()): number | null {
    const year = now.getUTCFullYear()
    const month = now.getUTCMonth()
    const day = now.getUTCDate()
    if (month === OPENS.month && day >= OPENS.day) return year
    if (month === CLOSES_AFTER.month && day <= CLOSES_AFTER.day) return year - 1
    return null
}

// Below this many runs in the year, there is no story to tell.
export const REWIND_MIN_RUNS = 20
