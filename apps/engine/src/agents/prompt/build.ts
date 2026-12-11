import { readPromptContext, type PromptKind, type PromptRun, type PromptSection } from './context.js'
import { joinSections } from './section.js'
import { askingTheUserSection } from './sections/asking-the-user.js'
import { bridgedToolsSection } from './sections/bridged-tools.js'
import { capabilitiesOffSection } from './sections/capabilities-off.js'
import { chatCardsSection } from './sections/chat-cards.js'
import { companyBrainSection } from './sections/company-brain.js'
import { computerSection } from './sections/computer.js'
import { connectedServicesSection } from './sections/connected-services.js'
import { currentTimeSection } from './sections/current-time.js'
import { databaseSection } from './sections/database.js'
import { environmentSection } from './sections/environment.js'
import { identitySection } from './sections/identity.js'
import { keepingTheUserPostedSection } from './sections/keeping-the-user-posted.js'
import { languageSection } from './sections/language.js'
import { linkedComputersSection } from './sections/linked-computers.js'
import { memberInstructionsSection } from './sections/member-instructions.js'
import { memoryIndexSection } from './sections/memory-index.js'
import { operatingNotesSection } from './sections/operating-notes.js'
import { paidDataSection } from './sections/paid-data.js'
import { productSection } from './sections/product.js'
import { quickRepliesSection } from './sections/quick-replies.js'
import { readOnlySection } from './sections/read-only.js'
import { reportingFailuresSection } from './sections/reporting-failures.js'
import { rerunDocsSection } from './sections/rerun-docs.js'
import { scheduledTasksSection } from './sections/scheduled-tasks.js'
import { serviceCatalogSection } from './sections/service-catalog.js'
import { setupSection } from './sections/setup.js'
import { sharedConversationSection } from './sections/shared-conversation.js'
import { sharedDatabaseSection } from './sections/shared-database.js'
import { showingFilesSection } from './sections/showing-files.js'
import { skillsSection } from './sections/skills.js'
import { teamRequestsSection } from './sections/team-requests.js'
import { toolsOnDemandSection } from './sections/tools-on-demand.js'
import { turnOrderSection } from './sections/turn-order.js'
import { unattendedRunSection } from './sections/unattended-run.js'
import { untrustedContentSection } from './sections/untrusted-content.js'
import { variablesSection } from './sections/variables.js'
import { verbositySection } from './sections/verbosity.js'
import { vocabularySection } from './sections/vocabulary.js'
import { webhookTriggersSection } from './sections/webhook-triggers.js'
import { whatTheUserSeesSection } from './sections/what-the-user-sees.js'
import { yourWorkspaceSection } from './sections/your-workspace.js'

/**
 * The system prompt in two blocks: `stable` only changes when the agent's configuration does, and is
 * what the model gets as its instructions. `volatile` holds what moves between two turns (the indexes,
 * the schemas, the day): the run sends it inside the conversation (`workspaceStateUpdate`), so a
 * memory written or a table created never changes the start of the request.
 */
export type SystemPrompt = { stable: string; volatile: string }

export function systemPromptText({ stable, volatile }: SystemPrompt): string {
    return [stable, volatile].filter(Boolean).join('\n\n')
}

type PromptLayout = { stable: PromptSection[]; volatile: PromptSection[] }

// Who it is, where it runs, how it works, how it talks to the user, then this session. A section
// added for the coworker is weighed here for the Chief of Staff and the check-in too. The Chief of
// Staff gets its charter from the hub and the account tools; a check-in only reads and suggests, so
// what it may not do is left out of its prompt as it is out of its tools.
const PROMPT_LAYOUT: Record<PromptKind, PromptLayout> = {
    coworker: {
        stable: [identitySection, vocabularySection, productSection, environmentSection, yourWorkspaceSection, bridgedToolsSection, toolsOnDemandSection, operatingNotesSection, readOnlySection, capabilitiesOffSection, setupSection, serviceCatalogSection, rerunDocsSection, paidDataSection, computerSection, reportingFailuresSection, untrustedContentSection, whatTheUserSeesSection, keepingTheUserPostedSection, chatCardsSection, askingTheUserSection, teamRequestsSection, quickRepliesSection, turnOrderSection, languageSection, verbositySection, sharedConversationSection, unattendedRunSection],
        volatile: [skillsSection, scheduledTasksSection, webhookTriggersSection, companyBrainSection, memoryIndexSection, databaseSection, sharedDatabaseSection, connectedServicesSection, variablesSection, linkedComputersSection, currentTimeSection],
    },
    foreman: {
        stable: [identitySection, vocabularySection, productSection, environmentSection, yourWorkspaceSection, bridgedToolsSection, toolsOnDemandSection, operatingNotesSection, untrustedContentSection, serviceCatalogSection, paidDataSection, computerSection, showingFilesSection, chatCardsSection, askingTheUserSection, quickRepliesSection, teamRequestsSection, turnOrderSection, verbositySection, sharedConversationSection, unattendedRunSection],
        volatile: [skillsSection, scheduledTasksSection, webhookTriggersSection, companyBrainSection, linkedComputersSection, memoryIndexSection, databaseSection, sharedDatabaseSection, connectedServicesSection, variablesSection, currentTimeSection],
    },
    checkin: {
        stable: [identitySection, vocabularySection, productSection, environmentSection, yourWorkspaceSection, bridgedToolsSection, operatingNotesSection, untrustedContentSection, quickRepliesSection, verbositySection, memberInstructionsSection],
        volatile: [skillsSection, scheduledTasksSection, companyBrainSection, memoryIndexSection, sharedDatabaseSection, currentTimeSection],
    },
}

export async function buildPrompt(kind: PromptKind, run: PromptRun): Promise<SystemPrompt> {
    const ctx = await readPromptContext(kind, run)
    const { stable, volatile } = PROMPT_LAYOUT[kind]
    return { stable: joinSections(stable.map(build => build(ctx))), volatile: joinSections(volatile.map(build => build(ctx))) }
}
