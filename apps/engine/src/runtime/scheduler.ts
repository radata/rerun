import { bestEffort, FOREMAN_AGENT_ID } from '@rerun/contracts'
import { automationModel } from '../agents/availability.js'
import { listAgentIdsOnDisk } from '../agents/loader.js'
import { getAgent } from '../agents/registry.js'
import { boxBrand } from '../brand/brand.js'
import { deleteFiredOneOff, listSchedules, markFired, type Schedule } from '../schedules/loader.js'
import { buildScheduledRunMessage } from '../schedules/message.js'
import { fireScript } from '../schedules/script-run.js'
import { SCRIPT_RUN_SESSION_ID } from '../db/repos/runs.js'
import { isDue } from '../schedules/cron.js'
import { sweepMemoriesIfDue } from '../memory/maintenance.js'
import { maintainBrainIfDue } from '../brain/maintenance.js'
import { sweepCodexHomesIfDue } from '../connections/codex-sweep.js'
import { offersComputer } from '../tools/builtin/computer.js'
import { startHeadlessRun } from './headless-run.js'
import { resumeDueRuns } from './limit-resume.js'
import { sendNotification } from './notify.js'
import { openAutomationSession, refuseLatchedAutomation } from './automation-start.js'
import { agentHasLiveRun } from './run-control.js'
import { nowIso } from '../lib/ids.js'
import { PROMISE_DAILY_CAP, checkinInFlight, promisesInLastDay, refuseLatchedCheckin, startCheckin } from '../checkins/run.js'
import { announcePendingCheckins } from '../checkins/settle.js'
import { runPulseIfDue } from '../checkins/pulse.js'
import { agentDisabled, checkinBusy, coworkerBusy, HttpError, promiseCapReached } from '../lib/errors.js'
import { logger } from '../lib/logger.js'

const TICK_MS = 30_000

const inFlight = new Map<string, { runId: string; sessionId: string }>()

export async function fireSchedule(agentId: string, schedule: Schedule, opts?: { markFired?: boolean; manual?: boolean }): Promise<{ runId: string; sessionId: string }> {
    const key = `${agentId}/${schedule.slug}`
    const existing = inFlight.get(key)
    if (existing) return existing

    const agent = await getAgent(agentId)
    if (!agent.config.enabled) throw agentDisabled()
    if (agent.config.kind === 'foreman' && schedule.checkIn) return firePromise(schedule, opts)
    // A script runs no model and drives no screen: no budget, subscription or busy coworker holds it.
    if (schedule.kind === 'script') {
        const { runId, settled } = await fireScript(agent, schedule, opts)
        const started = { runId, sessionId: SCRIPT_RUN_SESSION_ID }
        inFlight.set(key, started)
        void settled.finally(() => inFlight.delete(key))
        return started
    }
    // A coworker has one screen, taken by the first of its runs to act on it, which may come well
    // after that run started. A schedule firing beside a live run (a chat, a call from another
    // coworker) would race it for the screen, so it stays due and fires on the tick after that run.
    if (!opts?.manual && agentHasLiveRun(agentId) && offersComputer(agent.config)) throw coworkerBusy()
    // Resolved before markFired so a budget or subscription skip leaves the schedule due: it resumes
    // on the first tick after the latch clears, with no session, no run and no notification meanwhile.
    const override = await automationModel(agent, schedule, 'schedule')
    if (!opts?.manual) await refuseLatchedAutomation(override, agent.config.backups)
    // Stamped before the launch, not after: a schedule whose run preparation keeps throwing would
    // otherwise stay due forever and re-fire on every 30s tick. The trade-off is at-most-once — a
    // crash mid-run costs that occurrence instead of replaying work that may already be done.
    const stamped = opts?.markFired !== false
    const firedAt = nowIso()
    if (stamped) await markFired(agentId, schedule.slug, firedAt)
    const session = await openAutomationSession(agentId, 'schedule', schedule.slug, { message: `Scheduled run: ${schedule.name}`, title: schedule.name })
    const { runId, settled } = await startHeadlessRun(agent, session.id, buildScheduledRunMessage(schedule), override, { source: 'schedule', slug: schedule.slug, name: schedule.name })

    const started = { runId, sessionId: session.id }
    inFlight.set(key, started)
    logger.info({ agent: agentId, schedule: schedule.slug, runId, session: session.id }, 'scheduled run fired')

    // `settled` always resolves; `result.finishReason` does not when a provider stream hangs, and
    // an entry left in `inFlight` freezes this schedule for the lifetime of the process.
    // A one-off that did its job leaves the list. One that failed, was cancelled or stopped on a
    // question stays, switched off, so its outcome is still there to read and run again.
    void settled
        .then(async outcome => {
            if (outcome.kind === 'error') logger.error({ agent: agentId, schedule: schedule.slug, err: outcome.error }, 'scheduled run failed')
            if (outcome.kind !== 'done' || outcome.awaitingHuman || !stamped || !schedule.runAt) return
            try {
                if (await deleteFiredOneOff(agentId, schedule, firedAt)) logger.info({ agent: agentId, schedule: schedule.slug }, 'one-off schedule deleted after its run')
            } catch (err) {
                logger.warn({ agent: agentId, schedule: schedule.slug, err }, 'one-off schedule delete failed')
            }
        })
        .finally(() => inFlight.delete(key))

    return started
}

// A routine the Chief of Staff set itself to come back to something: a check-in. A recurring one
// is under a daily cap, and a capped or switched-off occurrence is spent, so it does not fire on
// every tick. One set for a given time is what the person was told to expect: it is never capped,
// a recurring promise every few minutes would otherwise take the day's check-ins from it (RER-814).
// One that only has to wait stays due: for the check-in already running, which would answer in its
// place without ever reading what was promised, or for the credit or the subscription to come back.
async function firePromise(schedule: Schedule, opts?: { markFired?: boolean; manual?: boolean }): Promise<{ runId: string; sessionId: string }> {
    if (checkinInFlight()) throw checkinBusy()
    const capped = !opts?.manual && !schedule.runAt && (await promisesInLastDay()) >= PROMISE_DAILY_CAP
    if (!opts?.manual && !capped) await refuseLatchedCheckin(schedule)
    if (opts?.markFired !== false) await markFired(FOREMAN_AGENT_ID, schedule.slug, nowIso())
    if (capped) throw promiseCapReached()
    return startCheckin('promise', schedule, { manual: opts?.manual })
}

const SKIP_REASONS: Record<string, string> = {
    promise_cap: 'promises of the Chief of Staff capped for the day',
    checkins_disabled: 'check-ins of the Chief of Staff switched off',
    budget_latched: 'rerun budget latched',
    coworker_busy: 'another run of the coworker is live',
    checkin_busy: 'the Chief of Staff is already checking in',
    subscription_limited: 'subscription limit latched',
}

// A due schedule that cannot start on credit or on the subscription stays due and is tried again at
// every tick: the hub hears of it once per occurrence, the occurrence being what it was due after.
const SKIPS_TOLD = new Set(['budget_latched', 'subscription_limited'])
const toldSkips = new Map<string, string>()

function tellSkip(agentId: string, schedule: Schedule, code: string): void {
    if (!SKIPS_TOLD.has(code)) return
    const occurrence = schedule.runAt ?? schedule.lastRunAt ?? schedule.createdAt ?? ''
    const key = `${agentId}:${schedule.slug}`
    if (toldSkips.get(key) === occurrence) return
    toldSkips.set(key, occurrence)
    bestEffort(sendNotification({ event: 'agent.schedule.skipped', kind: 'info', agentId, message: code, title: schedule.name, source: 'schedule', metadata: { scheduleSlug: schedule.slug, reason: code, occurrence } }), 'schedule skip notification failed', { agent: agentId, schedule: schedule.slug })
}

async function fire(agentId: string, schedule: Schedule): Promise<void> {
    try {
        await fireSchedule(agentId, schedule)
    } catch (err) {
        const code = err instanceof HttpError ? err.code : undefined
        const skipReason = code ? SKIP_REASONS[code] : undefined
        if (code && skipReason) {
            logger.debug({ agent: agentId, schedule: schedule.slug }, `scheduled run skipped: ${skipReason}`)
            tellSkip(agentId, schedule, code)
            return
        }
        logger.error({ agent: agentId, schedule: schedule.slug, err }, 'scheduled run failed')
    }
}

async function tick(): Promise<void> {
    const now = new Date()
    let agentIds: string[]
    try {
        agentIds = await listAgentIdsOnDisk()
    } catch (err) {
        logger.error({ err }, 'scheduler tick failed to list agents')
        return
    }
    void announcePendingCheckins().catch(err => logger.warn({ err }, 'check-in announcements failed'))
    void runPulseIfDue(now)
    void sweepMemoriesIfDue(agentIds)
    void maintainBrainIfDue()
    void sweepCodexHomesIfDue()
    for (const agentId of agentIds) {
        // A switched-off agent normally has its schedules paused too, so this only catches the
        // case where the host could not reach the box at the time. Skipping here rather than
        // letting fireSchedule throw keeps the tick from logging an error every 30 seconds.
        const agent = await getAgent(agentId).catch(() => null)
        if (!agent?.config.enabled) continue
        // An organization's machine has no Chief of Staff: what it scheduled before stays asleep.
        if (agent.config.kind === 'foreman' && boxBrand().whiteLabel) continue
        void resumeDueRuns(agentId, startHeadlessRun, now).catch(err => logger.warn({ agent: agentId, err }, 'reading the paused runs failed'))

        let schedules: Schedule[]
        try {
            schedules = await listSchedules(agentId)
        } catch (err) {
            logger.error({ agent: agentId, err }, 'scheduler failed to load schedules')
            continue
        }
        // One coworker's schedules fire one after the other: the busy check in `fireSchedule` only
        // sees a run once `startHeadlessRun` has registered it, so two due together would both pass
        // it and race for the screen. Coworkers still fire beside each other.
        void (async () => {
            for (const schedule of schedules) {
                if (isDue(schedule, now)) await fire(agentId, schedule)
            }
        })()
    }
}

export function startScheduler(): () => void {
    void tick()
    const timer = setInterval(() => void tick(), TICK_MS)
    return () => clearInterval(timer)
}
