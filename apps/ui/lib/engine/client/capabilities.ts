import {
    commonReasoningEffort,
    ENGINE_CAPABILITY_AGENT_BACKUPS,
    ENGINE_CAPABILITY_AUTOMATION_EFFORT,
    ENGINE_CAPABILITY_BRAIN_SEARCH,
    ENGINE_CAPABILITY_BROWSER_ALLOWED_SITES,
    ENGINE_CAPABILITY_BROWSER_FRESH_SESSION,
    ENGINE_CAPABILITY_BROWSER_KEEP_CONSENT_BANNERS,
    ENGINE_CAPABILITY_READ_ONLY,
    ENGINE_CAPABILITY_COWORKER_INTRO,
    ENGINE_CAPABILITY_BRAIN_SKILL_AUDIENCE,
    ENGINE_CAPABILITY_CUSTOM,
    ENGINE_CAPABILITY_CUSTOM_HEADERS,
    ENGINE_CAPABILITY_OPENAI_BASE_URL,
    ENGINE_CAPABILITY_DEEP_EFFORT,
    ENGINE_CAPABILITY_DESKTOP,
    ENGINE_CAPABILITY_FILES_STREAM,
    ENGINE_CAPABILITY_FILES_ZIP,
    ENGINE_CAPABILITY_FOREMAN_AGENT,
    ENGINE_CAPABILITY_FOREMAN_CHECKINS,
    ENGINE_CAPABILITY_FOREMAN_COWORKER,
    ENGINE_CAPABILITY_FOREMAN_FILES,
    ENGINE_CAPABILITY_FOREMAN_VAULT,
    ENGINE_CAPABILITY_GROK,
    ENGINE_CAPABILITY_MCP_FILE_SECRETS,
    ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS,
    ENGINE_CAPABILITY_MEMORY_UPDATE,
    ENGINE_CAPABILITY_MESSAGE_EDIT,
    ENGINE_CAPABILITY_MESSAGE_PAGE,
    ENGINE_CAPABILITY_OPENCODE,
    ENGINE_CAPABILITY_REMOTE_COMPUTERS,
    ENGINE_CAPABILITY_SCHEDULE_RENAME,
    ENGINE_CAPABILITY_SCHEDULE_WEEKS,
    ENGINE_CAPABILITY_SCRIPT_ROUTINES,
    ENGINE_CAPABILITY_SERVICE_TARGET,
    ENGINE_CAPABILITY_SESSION_ARCHIVE,
    ENGINE_CAPABILITY_SIDE_QUESTION,
    ENGINE_CAPABILITY_VAULT,
    ENGINE_CAPABILITY_VAULT_INSTANCE,
    ENGINE_CAPABILITY_VAULT_RENAME,
    type ReasoningEffort,
} from '@rerun/contracts'

import type { EngineConnection } from '../types'
import { getEngineHealth } from './health'

// Boxes self-update on their own schedule, so an engine that predates a route is a normal state, not
// an error. Cached per Box: a folder upload would otherwise probe once per file.
const CAPABILITIES_TTL_MS = 5 * 60 * 1000
const capabilityCache = new Map<string, { caps: Set<string>; at: number }>()

async function engineCapabilities(conn: EngineConnection): Promise<Set<string>> {
    const cached = capabilityCache.get(conn.baseUrl)
    if (cached && Date.now() - cached.at < CAPABILITIES_TTL_MS) return cached.caps

    // A box that did not answer (restarting, unreachable) says nothing about what it can do: kept
    // for five minutes, that silence would hide its Vault and send writes back to each coworker.
    const health = await getEngineHealth(conn).catch(() => null)
    const caps = new Set(health?.capabilities ?? [])
    if (health) capabilityCache.set(conn.baseUrl, { caps, at: Date.now() })
    return caps
}

async function engineSupports(conn: EngineConnection, capability: string): Promise<boolean> {
    return (await engineCapabilities(conn)).has(capability)
}

export function forgetEngineCapabilities(conn: EngineConnection): void {
    capabilityCache.delete(conn.baseUrl)
}

// Each check the hub runs on a box, by the capability its /health lists.
const CAPABILITY_CHECKS = {
    supportsStreamedUploads: ENGINE_CAPABILITY_FILES_STREAM,
    supportsFolderZip: ENGINE_CAPABILITY_FILES_ZIP,
    supportsMessageEdit: ENGINE_CAPABILITY_MESSAGE_EDIT,
    supportsMessagePaging: ENGINE_CAPABILITY_MESSAGE_PAGE,
    supportsSessionArchive: ENGINE_CAPABILITY_SESSION_ARCHIVE,
    supportsSideQuestion: ENGINE_CAPABILITY_SIDE_QUESTION,
    supportsForemanFiles: ENGINE_CAPABILITY_FOREMAN_FILES,
    // The box's foreman keeps memories, skills, routines and connectors of its own, and serves them.
    supportsForemanCoworker: ENGINE_CAPABILITY_FOREMAN_COWORKER,
    supportsForemanAgent: ENGINE_CAPABILITY_FOREMAN_AGENT,
    supportsDesktop: ENGINE_CAPABILITY_DESKTOP,
    supportsOpencode: ENGINE_CAPABILITY_OPENCODE,
    supportsGrok: ENGINE_CAPABILITY_GROK,
    supportsCustomProvider: ENGINE_CAPABILITY_CUSTOM,
    supportsCustomHeaders: ENGINE_CAPABILITY_CUSTOM_HEADERS,
    supportsOpenaiBaseUrl: ENGINE_CAPABILITY_OPENAI_BASE_URL,
    supportsScheduleRename: ENGINE_CAPABILITY_SCHEDULE_RENAME,
    supportsMemoryUpdate: ENGINE_CAPABILITY_MEMORY_UPDATE,
    supportsMemberInstructions: ENGINE_CAPABILITY_MEMBER_INSTRUCTIONS,
    supportsBrainSearch: ENGINE_CAPABILITY_BRAIN_SEARCH,
    supportsBrainSkillAudience: ENGINE_CAPABILITY_BRAIN_SKILL_AUDIENCE,
    supportsScriptRoutines: ENGINE_CAPABILITY_SCRIPT_ROUTINES,
    supportsScheduleWeeks: ENGINE_CAPABILITY_SCHEDULE_WEEKS,
    supportsAutomationEffort: ENGINE_CAPABILITY_AUTOMATION_EFFORT,
    // The box writes a `${file:VAR}` of an MCP server to a file and hands the server its path.
    supportsMcpFileSecrets: ENGINE_CAPABILITY_MCP_FILE_SECRETS,
    // The box keeps the workspace's Vault. Without it, every connector stays in its coworker's folder.
    supportsVault: ENGINE_CAPABILITY_VAULT,
    // A Vault item keeps the name a person gave it apart from the label its sign-ins write.
    supportsVaultRename: ENGINE_CAPABILITY_VAULT_RENAME,
    // An account added before its app took several accounts can move to an instance of its own.
    supportsVaultInstance: ENGINE_CAPABILITY_VAULT_INSTANCE,
    // The Chief of Staff manages the Vault, and its brief may carry more than 64 tools.
    supportsForemanVault: ENGINE_CAPABILITY_FOREMAN_VAULT,
    // The Chief of Staff's suggest_service keeps the coworker its card connects the apps to.
    supportsServiceTarget: ENGINE_CAPABILITY_SERVICE_TARGET,
    // The Chief of Staff wakes on its own, and its settings and log answer under /checkins.
    supportsForemanCheckins: ENGINE_CAPABILITY_FOREMAN_CHECKINS,
    supportsRemoteComputers: ENGINE_CAPABILITY_REMOTE_COMPUTERS,
    // The coworker's browser holds to `browserAllowedSites`: an older box drops the list without a word.
    supportsBrowserAllowedSites: ENGINE_CAPABILITY_BROWSER_ALLOWED_SITES,
    // The coworker's browser may leave cookie banners alone: an older box drops the setting without a word.
    supportsBrowserKeepConsentBanners: ENGINE_CAPABILITY_BROWSER_KEEP_CONSENT_BANNERS,
    // The coworker's browser may open each visit without cookies: an older box drops the setting without a word.
    supportsBrowserFreshSession: ENGINE_CAPABILITY_BROWSER_FRESH_SESSION,
    // The coworker keeps a backup chain of its own: an older box drops it from the PATCH without a word.
    supportsAgentBackups: ENGINE_CAPABILITY_AGENT_BACKUPS,
    // A read-only coworker only reads on a box that lists this: an older one keeps every tool.
    supportsReadOnly: ENGINE_CAPABILITY_READ_ONLY,
    supportsCoworkerIntro: ENGINE_CAPABILITY_COWORKER_INTRO,
} as const

type CapabilityCheck = (conn: EngineConnection) => Promise<boolean>

function capabilityChecks<T extends Record<string, string>>(table: T): { [K in keyof T]: CapabilityCheck } {
    return Object.fromEntries(Object.entries(table).map(([name, capability]): [string, CapabilityCheck] => [name, conn => engineSupports(conn, capability)])) as { [K in keyof T]: CapabilityCheck }
}

export const {
    supportsStreamedUploads,
    supportsFolderZip,
    supportsMessageEdit,
    supportsMessagePaging,
    supportsSessionArchive,
    supportsSideQuestion,
    supportsForemanFiles,
    supportsForemanCoworker,
    supportsForemanAgent,
    supportsDesktop,
    supportsOpencode,
    supportsGrok,
    supportsCustomProvider,
    supportsCustomHeaders,
    supportsOpenaiBaseUrl,
    supportsScheduleRename,
    supportsMemoryUpdate,
    supportsMemberInstructions,
    supportsBrainSearch,
    supportsBrainSkillAudience,
    supportsScriptRoutines,
    supportsScheduleWeeks,
    supportsAutomationEffort,
    supportsMcpFileSecrets,
    supportsVault,
    supportsVaultRename,
    supportsVaultInstance,
    supportsForemanVault,
    supportsServiceTarget,
    supportsForemanCheckins,
    supportsRemoteComputers,
    supportsBrowserAllowedSites,
    supportsBrowserKeepConsentBanners,
    supportsBrowserFreshSession,
    supportsAgentBackups,
    supportsReadOnly,
    supportsCoworkerIntro,
} = capabilityChecks(CAPABILITY_CHECKS)

// A box older than ENGINE_CAPABILITY_DEEP_EFFORT refuses an effort past `high`, in an agent's config as
// on a chat turn: it gets `high`. Only a deep level costs the look at the box's capabilities.
export async function withEffortForEngine<T extends { effort?: ReasoningEffort | null }>(conn: EngineConnection, body: T): Promise<T> {
    const { effort } = body
    if (!effort || commonReasoningEffort(effort) === effort) return body
    return (await engineSupports(conn, ENGINE_CAPABILITY_DEEP_EFFORT)) ? body : { ...body, effort: commonReasoningEffort(effort) }
}
