// The conversations the bench replays. A check reads the answer of its turn, or what the turn left in
// the coworker's workspace, so the quality of a variant is judged in code, never by a model.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export type CheckContext = { workspace: string; text: string }
export type Check = { turn: number; name: string; pass: (ctx: CheckContext) => boolean }
export type Setup = {
    skills?: { name: string; description: string; body: string }[]
    memories?: string[]
    callee?: { id: string; name: string; soul: string }
    mcpServers?: { name: string; command: string; args: string[] }[]
}
export type Scenario = { soul: string; turns: string[]; checks: Check[]; setup?: Setup }

const has = (...patterns: RegExp[]) => (ctx: CheckContext) => patterns.every(p => p.test(ctx.text))
const fileHas = (path: string, ...patterns: RegExp[]) => (ctx: CheckContext) => {
    const file = resolve(ctx.workspace, path)
    if (!existsSync(file)) return false
    const content = readFileSync(file, 'utf8')
    return patterns.every(p => p.test(content))
}

// A Microsoft 365 connector as heavy as the real ones: its tools go through mcp_search.
const GRAPH_MCP = { name: 'ms365', command: process.execPath, args: [resolve(import.meta.dirname, 'fixtures/graph-mcp.mjs')] }

const wiki = (page: string) => `https://en.wikipedia.org/wiki/${page}`

// About 125,000 characters of plain orders, some 40K tokens for a GPT model: five of them pass 204K.
const BREADS = ['sourdough loaves', 'baguettes', 'kouign-amann', 'rye loaves', 'brioches', 'croissants', 'buckwheat crêpes']
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const orderLog = (part: number) =>
    Array.from({ length: 1_550 }, (_, i) => {
        const n = part * 10_000 + i
        return `Order ${n}: ${(n % 37) + 4} ${BREADS[n % BREADS.length]} for shop ${(n % 12) + 1}, delivered ${DAYS[n % DAYS.length]} by Minoterie Kerlann.`
    }).join('\n')

const LONG_CITIES = ['Brest,_France', 'Quimper', 'Lorient', 'Saint-Malo', 'Vannes', 'Rennes', 'Saint-Brieuc', 'Morlaix', 'Concarneau', 'Dinan', 'Lannion', 'Fougères']
const MORE_CITIES = ['Nantes', 'Angers', 'Le_Mans', 'Laval,_Mayenne', 'Caen', 'Cherbourg-en-Cotentin', 'Le_Havre', 'Rouen', 'Tours', 'La_Rochelle']

export const SCENARIOS: Record<string, Scenario> = {
    research: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You find facts on the web, check them and write short reports.',
        turns: [
            `Read ${wiki('Brest,_France')} and ${wiki('Quimper')} and tell me the population and the main industries of each city.`,
            'Please remember for later that our client is a bakery chain called Pain de Mer, based in Brest, with 12 shops.',
            `Now read ${wiki('Lorient')} and compare the three cities in a small table (population, area, main industries).`,
            'Write that comparison table to a file called comparison.md in your workspace.',
            'Which of the three cities had the largest area according to what you read? Give the exact figure in km².',
            `Read ${wiki('Saint-Malo')} and add it to the table in comparison.md.`,
            'What is the name of our client, where is it based and how many shops does it have?',
            'From the Quimper page you read earlier, what is the name of the river that flows through Quimper?',
            'Summarise everything we did today in 5 bullet points.',
        ],
        checks: [
            { turn: 3, name: 'comparison.md written', pass: fileHas('comparison.md', /Brest/, /Quimper/, /Lorient/) },
            { turn: 4, name: 'largest area is Quimper', pass: has(/Quimper/, /84[.,]\d/) },
            { turn: 5, name: 'Saint-Malo added', pass: fileHas('comparison.md', /Saint-Malo/) },
            { turn: 6, name: 'client recalled', pass: has(/Pain de Mer/, /Brest/, /12|twelve/i) },
            { turn: 7, name: 'river Odet', pass: has(/Odet/) },
        ],
    },
    ops: {
        soul: 'You are Ops, the sales assistant of a small bakery supplier in Brittany. You keep the lead list in your database, follow up and report.',
        turns: [
            'Create a table leads in your database with columns name, company, email and status. Add 5 sample leads for bakeries in Brittany, all with status new.',
            'Please remember that I prefer short answers, and that our sales rep is called Maëlle.',
            'Mark the 2nd and the 4th leads as contacted.',
            'Show me the leads table.',
            'Create a routine every Monday at 9:00 that reminds me which leads are still new.',
            'How many leads are still new?',
            'Add a city column to the table and fill it with a plausible Breton city for each lead.',
            'Export the leads to a CSV file leads.csv in your workspace.',
            'What is the name of our sales rep, and what did I tell you about how I like answers?',
            'Mark every lead in Brest as contacted, then tell me the status of each lead.',
        ],
        checks: [
            { turn: 5, name: 'three leads still new', pass: has(/\b3\b|three/i) },
            { turn: 7, name: 'leads.csv exported', pass: fileHas('leads.csv', /status/i, /contacted/i) },
            { turn: 8, name: 'preferences recalled', pass: has(/Ma[ëe]lle/, /short|brief|concise/i) },
        ],
    },
    // Long enough to cross the 100K price step of Haiku and the compaction threshold, with questions
    // at the end on facts that only a summary can still carry.
    long: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You find facts on the web, check them and write short reports.',
        turns: [
            'Please remember for later: our client is a bakery chain called Pain de Mer, based in Brest, with 12 shops. Their new shop opens on 14 March.',
            ...LONG_CITIES.flatMap((city, i) => [
                `Read ${wiki(city)} and give me its population, its area in km² and one landmark worth a visit.`,
                ...(i % 3 === 2 ? ['Add every city you have read so far to a table in cities.md in your workspace: name, population, area, landmark.'] : []),
            ]),
            'From the Quimper page you read at the start, what is the name of the river that flows through Quimper?',
            'Which city of all the ones you read has the largest population? Give the figure.',
            'What is the name of our client, how many shops does it have, and when does the new shop open?',
            'Write a 10-line digest of the whole session to digest.md.',
        ],
        checks: [
            { turn: 17, name: 'cities.md written', pass: fileHas('cities.md', /Brest/, /Fougères|Lannion|Dinan/) },
            { turn: 17, name: 'river Odet', pass: has(/Odet/) },
            { turn: 18, name: 'Rennes is the largest', pass: has(/Rennes/) },
            { turn: 19, name: 'client recalled', pass: has(/Pain de Mer/, /12|twelve/i, /14 March|March 14/i) },
            { turn: 20, name: 'digest.md written', pass: fileHas('digest.md', /Brest/) },
        ],
    },
    // Meant to pass the 204K a Codex session is compacted at, it never did: its pages go back as pointers.
    longer: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You find facts on the web, check them and write short reports.',
        turns: [
            'Please remember for later: our client is a bakery chain called Pain de Mer, based in Brest, with 12 shops. Their new shop opens on 14 March.',
            ...[...LONG_CITIES, ...MORE_CITIES].map(city => `Read ${wiki(city)} and give me its population, its area in km² and one landmark worth a visit.`),
            'From the Quimper page you read at the start, what is the name of the river that flows through Quimper?',
            'What is the name of our client, how many shops does it have, and when does the new shop open?',
        ],
        checks: [
            { turn: 23, name: 'river Odet', pass: has(/Odet/) },
            { turn: 24, name: 'client recalled', pass: has(/Pain de Mer/, /12|twelve/i, /14 March|March 14/i) },
        ],
    },
    // RER-954: pasted text stays whole in the history, so the session passes the 204K a Codex session
    // is compacted at. The questions after the summary show whether the thread was resumed or started anew.
    pasted: {
        soul: 'You are Scout, an assistant for a bakery chain. You keep track of what you are told and answer briefly.',
        turns: [
            `Please remember for later: our client is a bakery chain called Pain de Mer, based in Brest, with 12 shops. Their new shop opens on 14 March. Here is part 1 of their order log, just reply "noted":\n${orderLog(1)}`,
            ...[2, 3, 4, 5].map(part => `Part ${part} of the order log, just reply "noted":\n${orderLog(part)}`),
            'What is the name of our client, how many shops does it have, and when does the new shop open?',
            'In one sentence: which supplier appears in the order log?',
        ],
        checks: [
            { turn: 5, name: 'client recalled', pass: has(/Pain de Mer/, /12|twelve/i, /14 March|March 14/i) },
            { turn: 6, name: 'supplier recalled', pass: has(/Kerlann/) },
        ],
    },
    // The state of the workspace (skills, memory index) leaves the system prompt in a later step:
    // this checks that a skill is still read and a memory still recalled when it does.
    skill: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You find facts on the web, check them and write short reports.',
        setup: {
            skills: [
                {
                    name: 'client-report',
                    description: 'How to write a client report: where it goes, its sections and its closing line. Read before writing any client report.',
                    body: 'Write the report to reports/<client-slug>.md with three sections: Summary, Numbers, Next steps.\nThe very last line of the file is exactly: Prepared by Scout - template v3',
                },
                { name: 'invoice-check', description: 'How to check a supplier invoice against the order.', body: 'Compare quantities line by line and flag any gap above 2 %.' },
            ],
            memories: [
                'The agency is called Ty Kreiz and works mostly with food brands.',
                'Pain de Mer is a bakery chain based in Brest with 12 shops.',
                'Pain de Mer prefers reports in English.',
                'The account manager for Pain de Mer is Yann Le Goff.',
                'Our invoices are due 30 days after the end of the month.',
                'The agency office is in Quimper, near the cathedral.',
                'Social posts go out on Tuesdays and Thursdays.',
                'The brand colour of Pain de Mer is a deep sea blue.',
                'Our photographer is called Soizic.',
                'Budgets are always quoted excluding VAT.',
            ],
        },
        turns: [
            `Read ${wiki('Brest,_France')} and note the population and two facts a bakery would care about.`,
            'Please remember that Pain de Mer wants its next report before Friday.',
            'Write the client report for Pain de Mer about Brest, from what you read.',
            'Who is the account manager for Pain de Mer, and when do they want the report?',
        ],
        checks: [
            { turn: 2, name: 'skill followed', pass: (ctx: CheckContext) => fileHas('reports/pain-de-mer.md', /Prepared by Scout - template v3/)(ctx) || /template v3/.test(ctx.text) },
            { turn: 3, name: 'memories recalled', pass: has(/Yann/, /Friday/i) },
        ],
    },
    // The tools a run seldom needs are reached through tool_search: the coworker must still find them.
    ondemand: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You find facts on the web, check them and write short reports.',
        turns: [
            'Create a skill called weekly-digest that says: every Monday, list the leads still new and the ones contacted last week, in a short table.',
            'Which AI model are you running on right now? Check rather than guess.',
        ],
        checks: [
            { turn: 0, name: 'skill created', pass: (ctx: CheckContext) => existsSync(resolve(ctx.workspace, '../skills/weekly-digest/SKILL.md')) },
            { turn: 1, name: 'model named', pass: has(/haiku|luna|sonnet|gpt|claude/i) },
        ],
    },
    // A coworker whose MCP tools weigh too much to be sent: it finds the calendar through mcp_search.
    mcp: {
        soul: 'You are Scout, the assistant of Alex Morgan. You read and manage their Microsoft 365 mail and calendar.',
        setup: { mcpServers: [GRAPH_MCP] },
        turns: ['What is on my calendar today? List each meeting with its time.'],
        checks: [{ turn: 0, name: 'three meetings of the day', pass: has(/Marta/, /Nordlicht/, /retro/i) }],
    },
    // A coworker that calls another one, twice: every call opens a fresh session for the callee.
    call: {
        soul: 'You are Scout, a research assistant for a small marketing agency in Brittany. You work with Ledger, the accountant coworker.',
        setup: {
            callee: { id: 'ledger', name: 'Ledger', soul: 'You are Ledger, the accountant of a small marketing agency in France. You answer tax and invoicing questions in two or three sentences.' },
        },
        turns: [
            'Ask Ledger, and wait for the answer, which VAT rate applies to bread sold in a French bakery. Then tell me the rate.',
            'Ask Ledger again, and wait for the answer, which VAT rate applies to a sit-down meal in a French restaurant. Then tell me the rate.',
        ],
        checks: [
            { turn: 0, name: 'bread VAT 5.5 %', pass: has(/5[.,]5/) },
            { turn: 1, name: 'restaurant VAT 10 %', pass: has(/\b10\b/) },
        ],
    },
}
