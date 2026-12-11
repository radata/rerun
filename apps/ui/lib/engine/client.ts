// The hub's client of a workspace's engine, one file per domain under ./client. Callers import from
// here. This module is bundled for the browser too: nothing under ./client may import a server-only
// module, not even dynamically.

export { EngineRequestError, EngineUnreachableError, EngineUploadError, engineErrorBody, engineRefusal } from './client/errors'
export { request } from './client/http'

export {
    forgetEngineCapabilities,
    supportsAutomationEffort,
    supportsBrainSearch,
    supportsBrainSkillAudience,
    supportsBrowserAllowedSites,
    supportsBrowserFreshSession,
    supportsBrowserKeepConsentBanners,
    supportsAgentBackups,
    supportsReadOnly,
    supportsCoworkerIntro,
    supportsCustomHeaders,
    supportsCustomProvider,
    supportsDesktop,
    supportsFolderZip,
    supportsForemanAgent,
    supportsForemanCheckins,
    supportsForemanCoworker,
    supportsForemanFiles,
    supportsForemanVault,
    supportsGrok,
    supportsMcpFileSecrets,
    supportsMemberInstructions,
    supportsMemoryUpdate,
    supportsMessageEdit,
    supportsMessagePaging,
    supportsOpencode,
    supportsOpenaiBaseUrl,
    supportsRemoteComputers,
    supportsScheduleRename,
    supportsScheduleWeeks,
    supportsScriptRoutines,
    supportsServiceTarget,
    supportsSessionArchive,
    supportsSideQuestion,
    supportsStreamedUploads,
    supportsVault,
    supportsVaultInstance,
    supportsVaultRename,
} from './client/capabilities'

export { getEngineDoctor, getEngineHealth, getMachineResources, requestEngineUpdate } from './client/health'
export type { EngineUpdateArtifact } from './client/health'

export { createConnection, deleteConnection, getConnectionUsage, listConnections, patchConnection, probeCustomEndpoint, setBoxBackups, setBoxDefault, updateConnectionKeys } from './client/connections'

export {
    activateAgentAutomations,
    createAgent,
    deleteAgent,
    deleteMcpToken,
    duplicateAgent,
    fetchAgentArchive,
    getAgent,
    getAgentKeys,
    getMcpServerStatuses,
    importAgentArchive,
    listAgentTools,
    patchAgent,
    patchMcpServers,
    planAgentArchive,
    putMcpToken,
    updateAgentKeys,
} from './client/agents'
export type { McpTokenBundle } from './client/agents'

export {
    agentDataBase,
    createRowFile,
    deleteDbTableRows,
    deleteRowFile,
    deleteTableView,
    dropDbTable,
    executeDb,
    exportDbTable,
    insertDbTableRow,
    listDbTables,
    listRowFiles,
    listTableViews,
    purgeDbTable,
    queryDb,
    readDbTableGroups,
    readDbTableRows,
    readTableSources,
    saveTableView,
    setTableViewWidth,
    SPACE_DATA_BASE,
    updateDbTableRow,
    updateRowFile,
} from './client/db'
export type { ExportDbTableParams, ReadDbTableGroupsParams, ReadDbTableRowsParams } from './client/db'

export { agentFilesBase, deleteFile, fetchEngineBytes, fetchFolderZip, fetchRawFile, listFiles, makeDir, moveFile, readFileText, searchWorkspace, SHARED_FILES_BASE, uploadFile, uploadFileStream, writeFileText } from './client/files'
export type { StreamUploadInput } from './client/files'

export { askSideQuestion, chat, deleteSession, deleteSessionMessage, getSession, getSessionMessagePage, getSessionMessages, listSessions, reconnectRun, setSessionArchived } from './client/sessions'
export type { SideQuestionResult } from './client/sessions'

export { clearMemories, createMemory, deleteMemory, listMemories, recallMemories, updateMemory } from './client/memories'

export { getForemanCheckins, readMemberInstructions, runForemanCheckin, saveMemberInstructions } from './client/foreman'

export { finishTakeover, openDesktopApp, startDesktop, startTakeover } from './client/desktop'

export { createSkill, decideSkillProposal, deleteSkill, fetchSkillArchive, getSkill, importSkill, listSkillProposals, listSkills, listSkillSummaries, skillFilesBase, updateSkill } from './client/skills'
export type { ImportSkillOptions } from './client/skills'

export { createSchedule, deleteSchedule, getSchedule, listSchedules, runScheduleNow, updateSchedule } from './client/schedules'
export type { ScheduleCreateParams, ScheduleUpdateParams } from './client/schedules'

export { createTrigger, deleteTrigger, fireTrigger, getTrigger, listTriggers, rotateTriggerToken, runHeldMessage, updateTrigger } from './client/triggers'
export type { TriggerCreateParams, TriggerFireOutcome, TriggerFirePayload, TriggerUpdateParams } from './client/triggers'

export { cancelRun, cancelSubRun, getAgentStats, getAgentUsage, getRun, getRunSteps, getRunTools, listAuditEvents, listRuns, listUsageRuns, readEngineRewind, recordAuditEvent } from './client/runs'
export type { RunFilter } from './client/runs'

export {
    confirmBrainSections,
    countBrainProposals,
    createBrainSkill,
    decideBrainProposal,
    deleteBrainPage,
    deleteBrainSkill,
    listBrainFileMeta,
    listBrainPages,
    listBrainProposals,
    listBrainSkills,
    readBrainPage,
    readBrainRevision,
    readBrainSkill,
    revertBrainPage,
    searchBrain,
    seedBrain,
    setBrainAgentBoxes,
    setBrainFileMeta,
    setBrainPageMeta,
    setBrainSkillAudience,
    shareSkillToBrain,
    updateBrainSkill,
    writeBrainPage,
} from './client/brain'
export type { BrainPageDetail } from './client/brain'
