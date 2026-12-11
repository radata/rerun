import { Hono } from 'hono'
import { engineRewindQuerySchema } from '@rerun/contracts'
import { listAgentIdsOnDisk } from '../../agents/loader.js'
import { readRewind } from '../../rewind/year.js'

export const rewindRoutes = new Hono()

rewindRoutes.get('/', async c => {
    const parsed = engineRewindQuerySchema.safeParse({ from: c.req.query('from'), to: c.req.query('to') })
    if (!parsed.success || parsed.data.from >= parsed.data.to) return c.json({ error: 'invalid rewind window' }, 400)
    return c.json(await readRewind(await listAgentIdsOnDisk(), parsed.data))
})
