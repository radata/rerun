import { Database } from './database.types'
import { SupabaseClient } from '@supabase/supabase-js'

// A view reads like a table.
type Relations = Database['public']['Tables'] & Database['public']['Views']
export type TableName = keyof Relations
export type TableRow<T extends TableName> = Relations[T]['Row']

// supabase-js types `from` with one overload for tables and one for views, which a name that may be
// either cannot pick. The helpers type their own results, so the query is built on the table one.
function from(supabase: SupabaseClient<Database>, table: TableName) {
    return supabase.from(table as keyof Database['public']['Tables'])
}

// A bare null is not a valid filter: PostgREST needs `is.null`, so use `{ isNull: true }`.
export type FilterValue<T> =
    | T
    | T[]
    | { in: T[] }
    // NOT IN, which like SQL leaves out the rows where the column is null. Empty: no filter.
    | { notIn: T[] }
    | { eq: T }
    | { neq: T }
    | { gt: T }
    | { gte: T }
    | { lt: T }
    | { lte: T }
    | { like: string }
    | { ilike: string }
    | { notNull: true }
    | { isNull: true }
    // A jsonb (or array) column holding at least this value: PostgREST `cs`. supabase-js writes an
    // array as a Postgres array (`{a,b}`), so a jsonb array is passed as its JSON string.
    | { contains: NonNullable<T> }

// Columns listed inside `or` are combined with OR (the rest of the filters stay ANDed), e.g.
// `{ enabled: true, or: { name: { ilike }, slug: { ilike } } }` → enabled AND (name OR slug).
export type OrFilters<T extends TableName> = {
    [K in keyof TableRow<T>]?: FilterValue<TableRow<T>[K]>
}

export type Filters<T extends TableName> = {
    [K in keyof TableRow<T>]?: FilterValue<TableRow<T>[K]>
} & {
    or?: OrFilters<T>
}

export type JoinConfig<TJ extends TableName, Cols extends readonly (keyof TableRow<TJ>)[]> = {
    table: TJ
    foreignKey: string
    columns: Cols
}

export type WithJoins<T extends TableName, J extends Record<string, JoinConfig<any, any>> = Record<string, never>> = Pick<TableRow<T>, keyof TableRow<T>> & {
    [K in keyof J]: J[K] extends JoinConfig<infer TJ, infer Cols> ? Pick<TableRow<TJ>, Cols[number]> : never
}

type OrderColumn<T extends TableName> = { column: keyof TableRow<T>; ascending?: boolean }

// One column, or several applied in turn: `[{ column: 'category' }, { column: 'name' }]`.
type OrderBy<T extends TableName> = OrderColumn<T> | readonly OrderColumn<T>[]

const orderColumnsOf = <T extends TableName>(orderBy: OrderBy<T> | undefined): readonly OrderColumn<T>[] => (orderBy === undefined ? [] : Array.isArray(orderBy) ? orderBy : [orderBy as OrderColumn<T>])

type TableWithoutId = { [T in TableName]: 'id' extends keyof TableRow<T> ? never : T }[TableName]

// The primary key of every relation without an `id` column, which a page is ordered by. The map is
// typed from the Database type, so a new table without an `id` fails the typecheck until it is listed.
const PRIMARY_KEYS: { [T in TableWithoutId]: readonly (keyof TableRow<T> & string)[] } = {
    app_build_days: ['day', 'platform', 'build', 'user_id'],
    app_connection_agents: ['agent_id', 'connection_id'],
    app_usage_counters: ['scope', 'action', 'period'],
    app_webhook_events: ['event_id'],
    blocked_email_domains: ['domain'],
    creator_accounts: ['user_id'],
    desktop_auth_codes: ['code_hash'],
    email_sign_up_limits: ['scope'],
    engine_box_metrics: ['host_id', 'box_name', 'sampled_at'],
    engine_host_metrics: ['host_id', 'sampled_at'],
    expert_email_opt_outs: ['email'],
    notification_incidents: ['user_id', 'source_key'],
    oauth_pending_grants: ['jti'],
    open_chat_states: ['user_id', 'agent_id'],
    open_chats: ['user_id', 'session_id'],
    organization_members: ['organization_id', 'user_id'],
    phone_sign_in_send_limits: ['scope'],
    phone_sign_in_sends: ['phone'],
    published_gate_attempts: ['scope'],
    referral_codes: ['code'],
    service_alternatives: ['service_slug', 'alternative_slug'],
    services: ['slug'],
    session_participants: ['session_id', 'user_id'],
    session_reads: ['session_id', 'user_id'],
    sign_in_codes: ['email'],
    space_members: ['space_id', 'user_id'],
    user_phones: ['user_id'],
    user_presence: ['user_id'],
    web_search_cache: ['query_key'],
    workspace_apps: ['workspace_id', 'app_slug'],
    workspace_getting_started: ['workspace_id', 'item'],
    workspace_members: ['user_id', 'workspace_id'],
    workspace_onboarding: ['workspace_id'],
}

function uniqueKeyOf(table: TableName): readonly string[] {
    return (PRIMARY_KEYS as Partial<Record<TableName, readonly string[]>>)[table] ?? ['id']
}

function applyOrder<T extends TableName>(query: any, orderBy: OrderBy<T> | undefined) {
    for (const { column, ascending } of orderColumnsOf(orderBy)) query = query.order(column as string, { ascending: ascending ?? true })
    return query
}

// Without a total order Postgres may return the rows of two pages in a different order, so a page
// read by offset repeats rows of another and skips some, without any error: the caller's order is
// always followed by the unique key of the table.
function applyPageOrder<T extends TableName>(query: any, table: T, orderBy: OrderBy<T> | undefined) {
    query = applyOrder(query, orderBy)
    const ordered = new Set(orderColumnsOf(orderBy).map(({ column }) => column as string))
    for (const column of uniqueKeyOf(table)) {
        if (!ordered.has(column)) query = query.order(column, { ascending: true })
    }
    return query
}

function applyRange(query: any, limit: number | undefined, offset: number | undefined) {
    if (offset !== undefined) return query.range(offset, offset + (limit || 50) - 1)
    return limit ? query.limit(limit) : query
}

function joinSelection(selection: readonly PropertyKey[], joins: Record<string, JoinConfig<any, any>>): string {
    const joined = Object.entries(joins).map(([alias, config]) => `${alias}:${config.foreignKey}(${config.columns.join(',')})`)
    return [...selection, ...joined].join(',')
}

// Wrap a value for a PostgREST filter string, quoting when it holds characters that would
// otherwise break the `or=(...)` grammar (comma, parentheses, dot, quotes, whitespace).
function quoteOrValue(v: unknown): string {
    const s = String(v)
    if (!/[,.()"\s]/.test(s)) return s
    return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// Turn one column filter into a PostgREST condition string for use inside `.or(...)`.
function orCondition(column: string, value: unknown): string {
    if (Array.isArray(value)) return `${column}.in.(${value.map(quoteOrValue).join(',')})`
    if (value !== null && typeof value === 'object') {
        if ('in' in value) return `${column}.in.(${(value.in as unknown[]).map(quoteOrValue).join(',')})`
        if ('notIn' in value) return `${column}.not.in.(${(value.notIn as unknown[]).map(quoteOrValue).join(',')})`
        if ('eq' in value) return `${column}.eq.${quoteOrValue(value.eq)}`
        if ('neq' in value) return `${column}.neq.${quoteOrValue(value.neq)}`
        if ('gt' in value) return `${column}.gt.${quoteOrValue(value.gt)}`
        if ('gte' in value) return `${column}.gte.${quoteOrValue(value.gte)}`
        if ('lt' in value) return `${column}.lt.${quoteOrValue(value.lt)}`
        if ('lte' in value) return `${column}.lte.${quoteOrValue(value.lte)}`
        if ('like' in value) return `${column}.like.${quoteOrValue(value.like)}`
        if ('ilike' in value) return `${column}.ilike.${quoteOrValue(value.ilike)}`
        if ('notNull' in value) return `${column}.not.is.null`
        if ('isNull' in value) return `${column}.is.null`
        if ('contains' in value) return `${column}.cs.${quoteOrValue(JSON.stringify(value.contains))}`
    }
    return `${column}.eq.${quoteOrValue(value)}`
}

function applyFilters<T extends TableName>(query: any, filters: Filters<T>) {
    for (const [key, value] of Object.entries(filters)) {
        if (value === undefined) continue

        if (key === 'or' && value !== null && typeof value === 'object' && !Array.isArray(value)) {
            const conditions = Object.entries(value as Record<string, unknown>)
                .filter(([, v]) => v !== undefined)
                .map(([col, v]) => orCondition(col, v))
            if (conditions.length > 0) query = query.or(conditions.join(','))
            continue
        }

        if (Array.isArray(value)) {
            // Support direct array as IN clause
            query = query.in(key, value)
        } else if (typeof value === 'object' && value !== null) {
            // Support object-based filters. The range bounds are applied independently, so
            // `{ gte, lte }` keeps both ends instead of silently dropping the second one.
            if ('gt' in value) query = query.gt(key, value.gt)
            if ('gte' in value) query = query.gte(key, value.gte)
            if ('lt' in value) query = query.lt(key, value.lt)
            if ('lte' in value) query = query.lte(key, value.lte)

            if ('in' in value) {
                query = query.in(key, value.in)
            } else if ('notIn' in value) {
                const excluded = value.notIn as unknown[]
                if (excluded.length > 0) query = query.not(key, 'in', `(${excluded.map(quoteOrValue).join(',')})`)
            } else if ('eq' in value) {
                query = query.eq(key, value.eq)
            } else if ('neq' in value) {
                query = query.neq(key, value.neq)
            } else if ('like' in value) {
                query = query.like(key, value.like)
            } else if ('ilike' in value) {
                query = query.ilike(key, value.ilike)
            } else if ('notNull' in value) {
                query = query.not(key, 'is', null)
            } else if ('isNull' in value) {
                query = query.is(key, null)
            } else if ('contains' in value) {
                query = query.contains(key, value.contains)
            }
        } else {
            // Simple equality
            query = query.eq(key, value)
        }
    }
    return query
}

export async function selectSingle<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[]>(supabase: SupabaseClient<Database>, table: T, selection: S, filters: Filters<T>, orderBy?: OrderBy<T>) {
    let query = from(supabase, table).select(selection.join(','))
    query = applyOrder(applyFilters(query, filters), orderBy)
    const { data, error } = await query.single()
    return { data: data as Pick<TableRow<T>, S[number]> | null, error }
}

export async function selectMaybeSingle<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[]>(supabase: SupabaseClient<Database>, table: T, selection: S, filters: Filters<T>, orderBy?: OrderBy<T>) {
    let query = from(supabase, table).select(selection.join(','))
    query = applyOrder(applyFilters(query, filters), orderBy)
    const { data, error } = await query.maybeSingle()
    return { data: data as Pick<TableRow<T>, S[number]> | null, error }
}

export async function selectMany<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[]>(supabase: SupabaseClient<Database>, table: T, selection: S, filters: Filters<T>, orderBy?: OrderBy<T>, limit?: number, offset?: number) {
    let query = from(supabase, table).select(selection.join(','))
    query = applyFilters(query, filters)
    query = offset === undefined ? applyOrder(query, orderBy) : applyPageOrder(query, table, orderBy)
    query = applyRange(query, limit, offset)
    const { data, error } = await query
    return { data: data as Pick<TableRow<T>, S[number]>[] | null, error }
}

export async function selectAll<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[]>(supabase: SupabaseClient<Database>, table: T, selection: S, filters: Filters<T>, orderBy?: OrderBy<T>) {
    const allData: Pick<TableRow<T>, S[number]>[] = []
    let offset = 0
    const limit = 1000

    while (true) {
        const { data, error } = await selectMany(supabase, table, selection, filters, orderBy, limit, offset)

        if (error) return { data: null, error }
        if (!data || data.length === 0) break

        allData.push(...data)
        if (data.length < limit) break

        offset += limit
    }

    return { data: allData, error: null }
}

// Every id of an `in` filter goes in the URL of its request: hundreds of them are more than a gateway
// lets through in one.
export const IDS_PER_REQUEST = 100

export const inBatches = <T>(items: T[], size: number = IDS_PER_REQUEST): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size))

// `*` by default: a head count selects nothing, and a table without an `id` column (workspace_members,
// services, ...) answers an error on `id` that every caller would read as a count of zero.
export async function selectCount<T extends TableName>(supabase: SupabaseClient<Database>, table: T, filters: Filters<T>, column: string = '*') {
    let query = from(supabase, table).select(column, { count: 'exact', head: true })
    query = applyFilters(query, filters)

    const { error, count } = await query
    return { data: count as number | null, error }
}

export async function selectMaybeSingleWithJoins<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[], J extends Record<string, JoinConfig<any, any>>>(supabase: SupabaseClient<Database>, table: T, selection: S, joins: J, filters: Filters<T>, orderBy?: OrderBy<T>) {
    let query = from(supabase, table).select(joinSelection(selection, joins))
    query = applyOrder(applyFilters(query, filters), orderBy)
    const { data, error } = await query.maybeSingle()
    return { data: data as (Pick<TableRow<T>, S[number]> & WithJoins<T, J>) | null, error }
}

export async function selectManyWithJoins<T extends TableName, K extends keyof TableRow<T>, S extends readonly K[], J extends Record<string, JoinConfig<any, any>>>(supabase: SupabaseClient<Database>, table: T, selection: S, joins: J, filters: Filters<T>, orderBy?: OrderBy<T>, limit?: number, offset?: number) {
    let query = from(supabase, table).select(joinSelection(selection, joins))
    query = applyFilters(query, filters)
    query = offset === undefined ? applyOrder(query, orderBy) : applyPageOrder(query, table, orderBy)
    query = applyRange(query, limit, offset)
    const { data, error } = await query
    return { data: data as (Pick<TableRow<T>, S[number]> & WithJoins<T, J>)[] | null, error }
}
