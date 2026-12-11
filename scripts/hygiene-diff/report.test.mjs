import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
    changedLineCount,
    cloneFindings,
    deadCodeFindings,
    declaredNames,
    definitionPattern,
    homonymFindings,
    lintFindings,
    parseUnifiedDiff,
    renderHygieneReport,
    sizeFindings,
    untrackedChange,
} from './report.mjs'

const DIFF = `diff --git a/apps/ui/lib/a.ts b/apps/ui/lib/a.ts
index 1111111..2222222 100644
--- a/apps/ui/lib/a.ts
+++ b/apps/ui/lib/a.ts
@@ -3,0 +4,2 @@ export const x = 1
+export function sleepFor(ms: number) {
+    return new Promise(resolve => setTimeout(resolve, ms))
@@ -10 +11,0 @@ function stays() {
-import { formatOldThing } from './old'
diff --git a/apps/ui/lib/gone.ts b/apps/ui/lib/gone.ts
deleted file mode 100644
index 3333333..0000000
--- a/apps/ui/lib/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const goneValue = 1
-export const otherGone = 2
`

describe('parseUnifiedDiff', () => {
    const changes = parseUnifiedDiff(DIFF)

    it('keeps the ranges and the text the change wrote, in the new numbering', () => {
        const change = changes.get('apps/ui/lib/a.ts')
        expect(change.added).toEqual([[4, 5]])
        expect(change.addedLines.map(entry => entry.line)).toEqual([4, 5])
        expect(change.removedLines).toEqual(["import { formatOldThing } from './old'"])
    })

    it('marks a deleted file and keeps what it removed', () => {
        const change = changes.get('apps/ui/lib/gone.ts')
        expect(change.deleted).toBe(true)
        expect(change.removedLines).toHaveLength(2)
    })

    it('places the files of a nested repository under its folder', () => {
        expect([...parseUnifiedDiff(DIFF, 'cloud/').keys()]).toEqual(['cloud/apps/ui/lib/a.ts', 'cloud/apps/ui/lib/gone.ts'])
    })
})

describe('changedLineCount', () => {
    it('counts what a person wrote, and leaves the generated files out', () => {
        const changes = parseUnifiedDiff(DIFF)
        changes.set('pnpm-lock.yaml', untrackedChange('a\nb\nc\n'))
        changes.set('packages/i18n/messages/fr.json', untrackedChange('{}\n'))
        expect(changedLineCount(changes)).toBe(5)
    })
})

describe('untrackedChange', () => {
    it('takes the whole file as written by the change', () => {
        expect(untrackedChange('one\ntwo\n')).toMatchObject({ added: [[1, 2]], addedLines: [{ line: 1, text: 'one' }, { line: 2, text: 'two' }] })
        expect(untrackedChange('').added).toEqual([])
    })
})

describe('declaredNames and homonymFindings', () => {
    const changes = new Map([
        ['apps/ui/lib/a.ts', untrackedChange('export function sleepFor() {}\nfunction list() {}\nconst toSlug = (text) => text\nconst changes = new Map()\n    function nested() {}\nexport type Props = {}\n')],
        ['apps/ui/lib/a.test.ts', untrackedChange('export function testOnly() {}\n')],
        ['apps/ui/lib/a.harness.ts', untrackedChange('export function harnessOnly() {}\n')],
        ['apps/engine/src/tools/__fixtures__/wire.ts', untrackedChange('export function fixtureOnly() {}\n')],
        ['apps/ui/test/agent-access-db.ts', untrackedChange('export function testSupportOnly() {}\n')],
    ])

    it('keeps the exports, not the file-private names, the values, the nested code, the tests and what only tests read, or the conventions', () => {
        expect([...declaredNames(changes).keys()]).toEqual(['sleepFor'])
    })

    it('reports an export declared elsewhere, and leaves a file-private homonym to jscpd', () => {
        const twoPrivateFooters = new Map([
            ['apps/ui/components/a/Dialog.tsx', untrackedChange('function Footer() {}\n')],
            ['apps/ui/components/b/Dialog.tsx', untrackedChange('function Footer() {}\n')],
        ])
        expect(homonymFindings(declaredNames(twoPrivateFooters), new Map())).toEqual([])
        const definitions = new Map([['sleepFor', new Set(['apps/ui/lib/a.ts', 'packages/contracts/src/time.ts', 'apps/ui/lib/time.test.ts'])]])
        expect(homonymFindings(declaredNames(changes), definitions)).toEqual(['`sleepFor` (apps/ui/lib/a.ts) is also declared in packages/contracts/src/time.ts'])
    })

    it('leaves out the web and mobile twins, not a copy of what the mobile app can import', () => {
        const mobile = new Map([['apps/mobile/src/components/AgentBuddy.tsx', untrackedChange('export function AgentBuddy() {}\nexport function planTone() {}\n')]])
        const definitions = new Map([
            ['AgentBuddy', new Set(['apps/mobile/src/components/AgentBuddy.tsx', 'apps/ui/components/agent/AgentBuddy.tsx', 'packages/ui/src/AgentBuddy.tsx'])],
            ['planTone', new Set(['apps/mobile/src/components/AgentBuddy.tsx', 'packages/contracts/src/connection.ts'])],
        ])
        expect(homonymFindings(declaredNames(mobile), definitions)).toEqual([
            '`planTone` (apps/mobile/src/components/AgentBuddy.tsx) is also declared in packages/contracts/src/connection.ts',
        ])
    })
})

describe('definitionPattern', () => {
    const FILES = {
        'imports.ts': "import { Other, type GlassStatusSize } from 'y'\n",
        'reexports.ts': "export type { GlassStatusSize } from 'y'\n",
        'inline-reexport.ts': "export { placeIt, type GlassStatusSize } from './slice'\n",
        'multiline-reexport.ts': "export {\n    placeIt,\n    type GlassStatusSize,\n} from './slice'\n",
        'alias.ts': 'export type GlassStatusSize = number\n',
        'local.ts': '    type GlassStatusSize = number\n',
        'default.ts': 'export default function GlassStatusSize() {}\n',
        'declared.ts': 'declare const GlassStatusSize: number\n',
        'longer.ts': 'export type GlassStatusSizes = number\n',
    }

    it('finds the exported and ambient declarations of a name, never an import, a re-export or a file-private one', () => {
        const repo = mkdtempSync(path.join(tmpdir(), 'definition-pattern-'))
        try {
            for (const [file, content] of Object.entries(FILES)) writeFileSync(path.join(repo, file), content)
            execFileSync('git', ['init', '-q'], { cwd: repo })
            execFileSync('git', ['add', '.'], { cwd: repo })
            const found = execFileSync('git', ['grep', '-l', '-E', definitionPattern('GlassStatusSize'), '--', '*.ts'], { cwd: repo, encoding: 'utf8' })
            expect(found.split('\n').filter(Boolean).sort()).toEqual(['alias.ts', 'declared.ts', 'default.ts'])
        } finally {
            rmSync(repo, { recursive: true, force: true })
        }
    })

    it('leaves an import and a re-export out of what the change declares', () => {
        const onlyNamed = declaredNames(new Map([['apps/ui/lib/b.ts', untrackedChange(FILES['imports.ts'] + FILES['reexports.ts'])]]))
        expect([...onlyNamed.keys()]).toEqual([])
        const declared = declaredNames(new Map([['apps/ui/lib/b.ts', untrackedChange(FILES['alias.ts'])]]))
        expect([...declared.keys()]).toEqual(['GlassStatusSize'])
    })
})

describe('sizeFindings', () => {
    const changes = new Map(['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.md'].map(file => [file, untrackedChange('x\n')]))
    const lines = { 'a.ts': [500, 640], 'b.ts': [700, 720], 'c.ts': [700, 650], 'd.ts': [100, 200], 'e.md': [0, 900] }

    it('reports a file the change takes over the limit, or grows while already over it', () => {
        const findings = sizeFindings(changes, file => ({ before: lines[file][0], now: lines[file][1] }), 600)
        expect(findings).toEqual([
            'a.ts: 500 → 640 lines, the change takes it over 600',
            'b.ts: 700 → 720 lines, it was already over 600: move the part the change touches out instead of adding to it',
        ])
    })
})

describe('cloneFindings', () => {
    const root = '/repo'
    const side = (name, start, end) => ({ name: `${root}/${name}`, start, end })
    const changes = new Map([['apps/ui/new.ts', { deleted: false, added: [[10, 40]], addedLines: [], removedLines: [] }], ['apps/ui/twin.ts', untrackedChange('a\n'.repeat(50))]])

    it('keeps the clones the change wrote, and says whether it copied existing code', () => {
        const report = {
            duplicates: [
                { lines: 25, firstFile: side('apps/ui/new.ts', 12, 36), secondFile: side('apps/engine/old.ts', 1, 25) },
                { lines: 30, firstFile: side('apps/ui/new.ts', 10, 39), secondFile: side('apps/ui/twin.ts', 5, 34) },
                { lines: 22, firstFile: side('apps/ui/new.ts', 60, 81), secondFile: side('apps/engine/old.ts', 1, 22) },
                { lines: 40, firstFile: side('apps/a.ts', 1, 40), secondFile: side('apps/b.ts', 1, 40) },
            ],
        }
        expect(cloneFindings(report, changes, root)).toEqual([
            '25 lines copied from code that already exists: apps/ui/new.ts:12-36 and apps/engine/old.ts:1-25',
            '30 lines written twice by the change: apps/ui/new.ts:10-39 and apps/ui/twin.ts:5-34',
        ])
    })
})

describe('deadCodeFindings', () => {
    const changes = parseUnifiedDiff(DIFF)
    changes.set('apps/ui/lib/new-file.ts', untrackedChange('export const a = 1\n'))
    const knip = {
        issues: [
            { file: 'apps/ui/lib/new-file.ts', files: [{ name: 'apps/ui/lib/new-file.ts' }], exports: [], types: [] },
            { file: 'apps/ui/lib/a.ts', files: [], exports: [{ name: 'sleepFor', line: 4 }, { name: 'oldExport', line: 1 }], types: [] },
            { file: 'apps/ui/lib/old.ts', files: [], exports: [{ name: 'formatOldThing', line: 7 }, { name: 'untouched', line: 9 }], types: [] },
            { file: 'apps/ui/lib/cloud-reads.ts', files: [], exports: [], types: [{ name: 'sleepForCloud', line: 2 }] },
            { file: 'apps/ui/lib/stale.ts', files: [{ name: 'apps/ui/lib/stale.ts' }], exports: [], types: [] },
        ],
    }

    it('reports what the change wrote without a reader, and what lost a reader to it, never the older debt', () => {
        expect(deadCodeFindings(knip, changes, null)).toEqual([
            'apps/ui/lib/a.ts:4: `sleepFor` is a new export nothing imports',
            'apps/ui/lib/new-file.ts: the change writes a file nothing imports',
            'apps/ui/lib/old.ts:7: `formatOldThing` is unused, and the change removed a line that named it',
        ])
    })

    it('ties a removed import line only to an export of the module it imports', () => {
        const engine = parseUnifiedDiff(`diff --git a/apps/engine/src/http/routes/chat.ts b/apps/engine/src/http/routes/chat.ts
--- a/apps/engine/src/http/routes/chat.ts
+++ b/apps/engine/src/http/routes/chat.ts
@@ -1 +1 @@
-import { chatRequestSchema, SESSION_ARCHIVED } from '@rerun/contracts'
+import { chatRequestSchema } from '@rerun/contracts'
-import { isArchived, SESSION_OPEN } from '../../db/repos/sessions.js'
+import { isArchived } from '../../db/repos/sessions.js'
`)
        const unused = {
            issues: [
                { file: 'apps/engine/src/db/repos/sessions.ts', files: [], exports: [{ name: 'SESSION_ARCHIVED', line: 51 }, { name: 'SESSION_OPEN', line: 52 }], types: [] },
                { file: 'packages/contracts/src/session.ts', files: [], exports: [{ name: 'SESSION_ARCHIVED', line: 3 }], types: [] },
            ],
        }
        expect(deadCodeFindings(unused, engine, null)).toEqual([
            'apps/engine/src/db/repos/sessions.ts:52: `SESSION_OPEN` is unused, and the change removed a line that named it',
            'packages/contracts/src/session.ts:3: `SESSION_ARCHIVED` is unused, and the change removed a line that named it',
        ])
    })

    it('leaves out what Rerun Cloud reads', () => {
        const cloudUsage = { identifiers: new Set(['sleepFor', 'formatOldThing']), appPaths: new Set(['lib/new-file']) }
        expect(deadCodeFindings(knip, changes, cloudUsage)).toEqual([])
    })
})

describe('lintFindings', () => {
    const root = '/repo'
    const changes = new Map([
        ['apps/ui/lib/a.ts', { deleted: false, added: [[4, 5]], addedLines: [], removedLines: [] }],
        ['apps/ui/lib/frozen-fixed.ts', { deleted: false, added: [[1, 1]], addedLines: [], removedLines: [] }],
        ['apps/ui/lib/frozen-still.ts', { deleted: false, added: [[30, 30]], addedLines: [], removedLines: [] }],
    ])
    const results = [
        {
            filePath: `${root}/apps/ui/lib/a.ts`,
            messages: [
                { ruleId: 'rerun/no-floating-catch', line: 4, message: 'swallowed' },
                { ruleId: 'react-hooks/exhaustive-deps', line: 90, message: 'older warning' },
                { ruleId: 'max-lines', line: 601, message: 'too long' },
                { ruleId: null, line: 2, message: 'Parsing error' },
            ],
        },
        { filePath: `${root}/apps/ui/lib/frozen-fixed.ts`, messages: [] },
        { filePath: `${root}/apps/ui/lib/frozen-still.ts`, messages: [{ ruleId: 'rerun/no-floating-catch', line: 30, message: 'swallowed' }] },
    ]
    const frozen = { 'rerun/no-floating-catch': ['apps/ui/lib/frozen-fixed.ts', 'apps/ui/lib/frozen-still.ts', 'apps/ui/lib/not-linted.ts'] }

    it('reports the breaks on written lines, parse errors, and the frozen entries the change fixed', () => {
        expect(lintFindings(results, changes, frozen, root)).toEqual([
            'apps/ui/lib/a.ts:2: Parsing error',
            'apps/ui/lib/a.ts:4: rerun/no-floating-catch: swallowed',
            'apps/ui/lib/frozen-fixed.ts no longer breaks `rerun/no-floating-catch`: take it out of FROZEN in scripts/lint/repo-rules.mjs',
            'apps/ui/lib/frozen-still.ts:30: rerun/no-floating-catch: swallowed',
        ])
    })
})

describe('renderHygieneReport', () => {
    it('calls a small change with nothing found clean', () => {
        const report = renderHygieneReport({ base: 'origin/dev', changedLines: 40, files: 2, sections: [{ title: 'Copies', findings: [] }] })
        expect(report).toContain('Verdict: small and clean')
        expect(report).toContain('## Copies\n\nNothing found.')
    })

    it('counts the findings and the failed checks of a larger change', () => {
        const report = renderHygieneReport({
            base: 'origin/dev',
            changedLines: 400,
            files: 9,
            sections: [{ title: 'Copies', findings: ['one', 'two'] }, { title: 'Code left without a reader', error: 'knip crashed' }],
        })
        expect(report).toContain('Verdict: 2 findings, 1 checks failed.')
        expect(report).toContain('Failed: knip crashed')
    })

    it('does not call a small change clean when a check failed', () => {
        const report = renderHygieneReport({ base: 'origin/dev', changedLines: 10, files: 1, sections: [{ title: 'Copies', error: 'boom' }] })
        expect(report).not.toContain('small and clean')
    })
})
