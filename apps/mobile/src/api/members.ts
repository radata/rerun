import { mobileApi, type MemberProfile } from '@rerun/contracts'

import { hub, type Caller } from '@/api/client'

export async function fetchMemberProfiles(caller: Caller): Promise<MemberProfile[]> {
    return hub(mobileApi.listMembers, caller)
}
