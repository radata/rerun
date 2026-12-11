import { requireWorkspaceContext } from '@/app/api/_auth/ownership'
import { tailTurnsOf } from '@/lib/chat/transcript-page'
import { readForemanPage, readForemanTail } from '@/lib/foreman/conversation'
import { chiefOfStaffRefusal, workspaceHasChiefOfStaff } from '@/lib/foreman/availability.server'

export const dynamic = 'force-dynamic'

// A stretch of one of the caller's conversations with the Chief of Staff, for the web column that holds
// only its last turns: `before=<message id>` the turns before the first message it holds, `from=<message
// id>` (possibly empty) what follows its last message of the user once a run moved it, with `from`
// empty its last `turns` turns.
export async function GET(req: Request): Promise<Response> {
    let ctx: Awaited<ReturnType<typeof requireWorkspaceContext>>
    try {
        ctx = await requireWorkspaceContext()
    } catch {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (ctx.authUser.is_anonymous) return Response.json({ error: 'Unauthorized' }, { status: 401 })
    if (!(await workspaceHasChiefOfStaff(ctx.workspace.id))) return chiefOfStaffRefusal()

    const params = new URL(req.url).searchParams
    const sessionId = params.get('sessionId')
    const before = params.get('before')
    const from = params.get('from')
    if (!sessionId || (before === null && from === null)) return Response.json({ error: 'sessionId and before or from are required' }, { status: 400 })
    try {
        if (from !== null) return Response.json(await readForemanTail(ctx, sessionId, from || null, tailTurnsOf(params)))
        const page = await readForemanPage(ctx, sessionId, before!)
        if (!page) return Response.json({ error: 'Message not found' }, { status: 404 })
        return Response.json(page)
    } catch (err) {
        // A failed read must not look like an empty conversation: the column keeps what it shows.
        console.error('[foreman] failed to read a page of the conversation:', err)
        return Response.json({ error: 'Unavailable' }, { status: 503 })
    }
}
