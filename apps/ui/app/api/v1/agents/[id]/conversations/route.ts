import { listAgentConversations } from '@/app/api/_services/conversation.service'
import { apiRoute } from '@/app/api/v1/_lib/api-route'
import { historyCursorSchema } from '@/lib/chat/history-filter'
import { conversationListLimitOf, mobileApi } from '@rerun/contracts'

export const dynamic = 'force-dynamic'

export const GET = apiRoute(mobileApi.listAgentConversations, { auth: 'member' }, async ({ params, ctx, query }) => listAgentConversations(ctx, params.id, { before: historyCursorSchema.parse(query.before), limit: conversationListLimitOf(query.limit), with: query.with || undefined }))
