import { mobileApi, type CoworkerFiles, type CoworkerLook, type InstalledServiceView, type MentionMember, type RoutineKind, type RoutineView, type SkillSummary } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'

export async function renameCoworker(caller: Caller, agentId: string, name: string): Promise<void> {
    await hub(mobileApi.renameAgent, { ...caller, params: { id: agentId }, body: { name } })
}

// The look as it is saved, which the board adapts to older builds: the editor starts from this one.
export async function fetchSavedCoworkerLook(caller: Caller, agentId: string): Promise<CoworkerLook | null> {
    return (await hub(mobileApi.getAgentLook, { ...caller, params: { id: agentId } })).look
}

// Null gives it back the look hashed from its id.
export async function setCoworkerLook(caller: Caller, agentId: string, look: CoworkerLook | null): Promise<void> {
    await hub(mobileApi.renameAgent, { ...caller, params: { id: agentId }, body: { look } })
}

export async function deleteCoworker(caller: Caller, agentId: string): Promise<void> {
    await hub(mobileApi.deleteAgent, { ...caller, params: { id: agentId } })
}

export async function fetchCoworkerFiles(caller: Caller, agentId: string): Promise<CoworkerFiles> {
    return hub(mobileApi.listAgentFiles, { ...caller, params: { id: agentId } })
}

export async function fetchInstalledServices(caller: Caller, agentId: string): Promise<InstalledServiceView[]> {
    return hub(mobileApi.listAgentServices, { ...caller, params: { id: agentId } })
}

export async function fetchRoutines(caller: Caller, agentId: string): Promise<RoutineView[]> {
    return (await hub(mobileApi.listAgentRoutines, { ...caller, params: { id: agentId } })).routines
}

export async function fetchCoworkerSkills(caller: Caller, agentId: string): Promise<SkillSummary[]> {
    return (await hub(mobileApi.listAgentSkills, { ...caller, params: { id: agentId } })).skills
}

export async function fetchMentionMembers(caller: Caller, agentId: string): Promise<MentionMember[]> {
    return hub(mobileApi.listMentionMembers, { ...caller, params: { id: agentId } })
}

export async function setRoutineEnabled(caller: Caller, agentId: string, kind: RoutineKind, slug: string, enabled: boolean): Promise<void> {
    await hub(mobileApi.setAgentRoutineEnabled, { ...caller, params: { id: agentId, kind, slug }, body: { enabled } })
}
