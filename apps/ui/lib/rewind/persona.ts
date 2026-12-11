import { NIGHT_HOURS, type RewindPersona } from '@rerun/contracts'

// The service categories whose calls make a team of prospectors: a CRM, emails and campaigns.
const LEAD_CATEGORIES = new Set(['crm', 'marketing'])
const NIGHT_SHARE = 0.35
const DELEGATED_SHARE = 0.15
const CONDUCTOR_MIN_COWORKERS = 3
const LEAD_SHARE = 0.4

export type PersonaFacts = {
    hourly: number[]
    runs: number
    coworkers: number
    delegatedRuns: number
    apps: { calls: number; category: string | null }[]
}

// What kind of team the workspace was this year, read from its numbers in a fixed order: the hours
// it kept first, then how its coworkers worked together, then what they worked on.
export function rewindPersona(facts: PersonaFacts): RewindPersona {
    const night = NIGHT_HOURS.reduce((sum, hour) => sum + (facts.hourly[hour] ?? 0), 0)
    if (facts.runs > 0 && night / facts.runs >= NIGHT_SHARE) return 'night-shift'
    if (facts.coworkers >= CONDUCTOR_MIN_COWORKERS && facts.runs > 0 && facts.delegatedRuns / facts.runs >= DELEGATED_SHARE) return 'conductor'
    const calls = facts.apps.reduce((sum, app) => sum + app.calls, 0)
    const leadCalls = facts.apps.reduce((sum, app) => sum + (app.category && LEAD_CATEGORIES.has(app.category) ? app.calls : 0), 0)
    if (calls > 0 && leadCalls / calls >= LEAD_SHARE) return 'lead-machine'
    return 'researcher'
}
