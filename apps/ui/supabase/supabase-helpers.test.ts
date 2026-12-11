import { describe, expect, it } from 'vitest'

import { fakeSupabase, tableResolver, type SupabaseCall } from '@/test/supabase-fake'

import { selectAll, selectCount, selectMany, selectManyWithJoins, selectMaybeSingle, selectMaybeSingleWithJoins, selectSingle } from './supabase-helpers'

const ordersOf = (calls: readonly SupabaseCall[]) => calls.filter(call => call.method === 'order').map(call => call.args)

const filtersOf = (calls: readonly SupabaseCall[]) => calls.filter(call => !['from', 'select', 'single', 'maybeSingle'].includes(call.method)).map(call => [call.method, ...call.args])

describe('filters', () => {
    it('turns a plain value into eq, an array into in, and skips undefined', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { workspace_id: 3, id: ['a', 'b'], name: undefined })

        expect(filtersOf(db.chains[0])).toEqual([
            ['eq', 'workspace_id', 3],
            ['in', 'id', ['a', 'b']],
        ])
    })

    it('maps each operator object onto its PostgREST method', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, {
            id: { neq: 'x' },
            name: { ilike: '%bot%' },
            engine_agent_id: { notNull: true },
            disabled_at: { isNull: true },
            space_id: { in: ['s'] },
        })

        expect(filtersOf(db.chains[0])).toEqual([
            ['neq', 'id', 'x'],
            ['ilike', 'name', '%bot%'],
            ['not', 'engine_agent_id', 'is', null],
            ['is', 'disabled_at', null],
            ['in', 'space_id', ['s']],
        ])
    })

    it('leaves out a list of values with notIn, quoting the ones that would break the list', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { name: { notIn: ['Daily digest', 'a,b', 'plain'] }, or: { handle: { notIn: ['x'] } } })

        expect(filtersOf(db.chains[0])).toEqual([
            ['not', 'name', 'in', '("Daily digest","a,b",plain)'],
            ['or', 'handle.not.in.(x)'],
        ])
    })

    it('keeps the rows outside a notIn list, and never a null one', async () => {
        const db = fakeSupabase(tableResolver({ agents: [{ id: '1', name: 'Daily digest' }, { id: '2', name: 'a,b' }, { id: '3', name: 'Weekly' }, { id: '4', name: null }] }))
        const { data } = await selectMany(db.client, 'agents', ['id'] as const, { name: { notIn: ['Daily digest', 'a,b'] } })

        expect(data).toEqual([{ id: '3', name: 'Weekly' }])
    })

    it('quotes a dotted value in notIn, and filters nothing for an empty list', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { id: { notIn: ['a', 'b.c'] } })
        await selectMany(db.client, 'agents', ['id'] as const, { id: { notIn: [] } })

        expect(filtersOf(db.chains[0])).toEqual([['not', 'id', 'in', '(a,"b.c")']])
        expect(filtersOf(db.chains[1])).toEqual([])
    })

    it('reads a jsonb column holding a value with contains', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'notifications', ['id'] as const, { recipients: { contains: { 'user-1': 'mentioned' } } })

        expect(filtersOf(db.chains[0])).toEqual([['contains', 'recipients', { 'user-1': 'mentioned' }]])
    })

    it('keeps both ends of a range', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { created_at: { gte: '2026-01-01', lte: '2026-02-01' } })

        expect(filtersOf(db.chains[0])).toEqual([
            ['gte', 'created_at', '2026-01-01'],
            ['lte', 'created_at', '2026-02-01'],
        ])
    })

    it('ORs the columns listed under `or` and quotes the values that would break the grammar', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { workspace_id: 1, or: { name: { ilike: '%a,b%' }, handle: { eq: 'plain' }, id: ['x.y', 'z'] } })

        expect(filtersOf(db.chains[0])).toEqual([
            ['eq', 'workspace_id', 1],
            ['or', 'name.ilike."%a,b%",handle.eq.plain,id.in.("x.y",z)'],
        ])
    })

    it('leaves out an `or` whose columns are all undefined', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, { or: { name: undefined } })

        expect(filtersOf(db.chains[0])).toEqual([])
    })
})

describe('selectSingle and selectMaybeSingle', () => {
    it('select the listed columns, order when asked, and end on the matching terminator', async () => {
        const db = fakeSupabase(() => ({ data: { id: 'a' } }))

        await expect(selectSingle(db.client, 'agents', ['id', 'name'] as const, { id: 'a' }, { column: 'created_at' })).resolves.toEqual({ data: { id: 'a' }, error: null })
        await selectMaybeSingle(db.client, 'agents', ['id'] as const, { id: 'a' }, { column: 'created_at', ascending: false })

        expect(db.chains[0].map(call => call.method)).toEqual(['from', 'select', 'eq', 'order', 'single'])
        expect(db.chains[0][1].args).toEqual(['id,name'])
        expect(db.chains[0][3].args).toEqual(['created_at', { ascending: true }])
        expect(db.chains[1].map(call => call.method)).toEqual(['from', 'select', 'eq', 'order', 'maybeSingle'])
        expect(db.chains[1][3].args).toEqual(['created_at', { ascending: false }])
    })
})

describe('selectMany', () => {
    it('pages with range from an offset, 50 rows when no limit is given', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, {}, undefined, undefined, 100)

        expect(db.chains[0].find(call => call.method === 'range')?.args).toEqual([100, 149])
    })

    it('uses limit alone when there is no offset', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, {}, undefined, 5)

        expect(db.chains[0].map(call => call.method)).toEqual(['from', 'select', 'limit'])
    })
})

describe('selectAll', () => {
    const rows = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ id: String(from + index) }))

    it('walks the pages of 1000 until a short one', async () => {
        const pages = [rows(1000), rows(1000, 1000), rows(3, 2000)]
        const db = fakeSupabase(() => ({ data: pages.shift() }))

        const { data, error } = await selectAll(db.client, 'agents', ['id'] as const, {})

        expect(error).toBeNull()
        expect(data).toHaveLength(2003)
        expect(db.chains.map(chain => chain.find(call => call.method === 'range')?.args)).toEqual([
            [0, 999],
            [1000, 1999],
            [2000, 2999],
        ])
    })

    it('stops on an empty page without a trailing read', async () => {
        const pages = [rows(1000), []]
        const db = fakeSupabase(() => ({ data: pages.shift() }))

        await expect(selectAll(db.client, 'agents', ['id'] as const, {})).resolves.toMatchObject({ data: { length: 1000 } })
        expect(db.chains).toHaveLength(2)
    })

    it('answers the error of any page rather than the rows gathered so far', async () => {
        const failure = { message: 'boom' }
        const pages: { data?: unknown; error?: unknown }[] = [{ data: rows(1000) }, { error: failure }]
        const db = fakeSupabase(() => pages.shift())

        await expect(selectAll(db.client, 'agents', ['id'] as const, {})).resolves.toEqual({ data: null, error: failure })
    })
})

describe('the order of a page', () => {
    const rows = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ({ id: String(from + index) }))

    it('follows the order of the caller with the id on every page of selectAll', async () => {
        const pages = [rows(1000), rows(2, 1000)]
        const db = fakeSupabase(() => ({ data: pages.shift() }))

        await selectAll(db.client, 'agents', ['id'] as const, {}, { column: 'created_at', ascending: false })

        expect(db.chains.map(ordersOf)).toEqual([
            [
                ['created_at', { ascending: false }],
                ['id', { ascending: true }],
            ],
            [
                ['created_at', { ascending: false }],
                ['id', { ascending: true }],
            ],
        ])
        expect(db.chains.map(chain => chain.findIndex(call => call.method === 'order') < chain.findIndex(call => call.method === 'range'))).toEqual([true, true])
    })

    it('orders by the id alone when the caller gives no order, and never twice by the same column', async () => {
        const db = fakeSupabase()
        await selectAll(db.client, 'agents', ['id'] as const, {})
        await selectAll(db.client, 'agents', ['id'] as const, {}, { column: 'id', ascending: false })

        expect(ordersOf(db.chains[0])).toEqual([['id', { ascending: true }]])
        expect(ordersOf(db.chains[1])).toEqual([['id', { ascending: false }]])
    })

    it('orders a table without an id column by its primary key', async () => {
        const db = fakeSupabase()
        await selectAll(db.client, 'workspace_members', ['user_id'] as const, { workspace_id: 7 }, { column: 'created_at' })
        await selectAll(db.client, 'services', ['slug'] as const, {})

        expect(ordersOf(db.chains[0])).toEqual([
            ['created_at', { ascending: true }],
            ['user_id', { ascending: true }],
            ['workspace_id', { ascending: true }],
        ])
        expect(ordersOf(db.chains[1])).toEqual([['slug', { ascending: true }]])
    })

    it('adds the unique key to a page of selectMany read by offset, not to a plain limit', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'agents', ['id'] as const, {}, { column: 'name' }, 20, 40)
        await selectMany(db.client, 'agents', ['id'] as const, {}, { column: 'name' }, 20)

        expect(ordersOf(db.chains[0])).toEqual([
            ['name', { ascending: true }],
            ['id', { ascending: true }],
        ])
        expect(db.chains[0].find(call => call.method === 'range')?.args).toEqual([40, 59])
        expect(ordersOf(db.chains[1])).toEqual([['name', { ascending: true }]])
    })

    it('orders by several columns in turn, then by the key columns not already ordered', async () => {
        const db = fakeSupabase()
        await selectMany(db.client, 'services', ['slug'] as const, { enabled: true }, [{ column: 'category' }, { column: 'name', ascending: false }], 30, 60)
        await selectMany(db.client, 'services', ['slug'] as const, {}, [{ column: 'name' }, { column: 'slug', ascending: false }], 30, 0)
        await selectMaybeSingle(db.client, 'services', ['slug'] as const, {}, [{ column: 'category' }, { column: 'name' }])

        expect(ordersOf(db.chains[0])).toEqual([
            ['category', { ascending: true }],
            ['name', { ascending: false }],
            ['slug', { ascending: true }],
        ])
        expect(db.chains[0].find(call => call.method === 'range')?.args).toEqual([60, 89])
        expect(ordersOf(db.chains[1])).toEqual([
            ['name', { ascending: true }],
            ['slug', { ascending: false }],
        ])
        expect(ordersOf(db.chains[2])).toEqual([
            ['category', { ascending: true }],
            ['name', { ascending: true }],
        ])
    })

    it('breaks the ties of the order of the caller with the key', async () => {
        const members = [
            { user_id: 'u2', workspace_id: 1, created_at: '2026-01-01' },
            { user_id: 'u3', workspace_id: 1, created_at: '2025-01-01' },
            { user_id: 'u1', workspace_id: 1, created_at: '2026-01-01' },
        ]
        const db = fakeSupabase(tableResolver({ workspace_members: members }))

        const { data } = await selectAll(db.client, 'workspace_members', ['user_id'] as const, {}, { column: 'created_at' })

        expect(data?.map(row => row.user_id)).toEqual(['u3', 'u1', 'u2'])
    })
})

describe('the helpers with joins', () => {
    const joins = { agent: { table: 'agents', foreignKey: 'agents!sessions_agent_id_fkey', columns: ['workspace_id', 'kind'] } } as const

    it('select the columns of the table, then each join under its alias', async () => {
        const db = fakeSupabase()
        await selectMaybeSingleWithJoins(db.client, 'sessions', ['id', 'owner_user_id'] as const, joins, { id: 's1' })
        await selectManyWithJoins(db.client, 'sessions', ['id'] as const, joins, { id: ['s1', 's2'] })

        expect(db.chains[0].map(call => call.method)).toEqual(['from', 'select', 'eq', 'maybeSingle'])
        expect(db.chains[0][1].args).toEqual(['id,owner_user_id,agent:agents!sessions_agent_id_fkey(workspace_id,kind)'])
        expect(db.chains[1].map(call => call.method)).toEqual(['from', 'select', 'in'])
        expect(db.chains[1][1].args).toEqual(['id,agent:agents!sessions_agent_id_fkey(workspace_id,kind)'])
    })

    it('order a page of selectManyWithJoins read by offset totally', async () => {
        const db = fakeSupabase()
        await selectManyWithJoins(db.client, 'sessions', ['id'] as const, joins, {}, { column: 'updated_at', ascending: false }, 10, 0)

        expect(ordersOf(db.chains[0])).toEqual([
            ['updated_at', { ascending: false }],
            ['id', { ascending: true }],
        ])
        expect(db.chains[0].find(call => call.method === 'range')?.args).toEqual([0, 9])
    })
})

describe('selectCount', () => {
    it('counts on * by default, so a table without an id column is counted rather than read as zero', async () => {
        const db = fakeSupabase(() => ({ count: 4 }))

        await expect(selectCount(db.client, 'workspace_members', { workspace_id: 7 })).resolves.toEqual({ data: 4, error: null })
        expect(db.chains[0][1].args).toEqual(['*', { count: 'exact', head: true }])
    })

    it('counts on the column it is given', async () => {
        const db = fakeSupabase(() => ({ count: 2 }))
        await selectCount(db.client, 'services', {}, 'slug')

        expect(db.chains[0][1].args).toEqual(['slug', { count: 'exact', head: true }])
    })
})
