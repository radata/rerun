// The pure half of `pnpm hygiene:diff`: reads a unified diff and what knip, jscpd and ESLint printed, and keeps
// only what the change itself brought in. The debt already on the base branch is `pnpm audit:weekly`'s job.
import path from 'node:path'
import { fileUsedByCloud, nameUsedByCloud } from '../audit-weekly/report.mjs'

const SMALL_CHANGE_LINES = 150
const DETAIL_LIMIT = 40
const SOURCE_FILE = /\.(tsx?|mts|cts|mjs|cjs|jsx?)$/
// A test, or a file only tests read: the harness beside them, a fixtures folder, apps/ui/test.
const TEST_FILE = /\.(test|harness)\.[cm]?[jt]sx?$|(^|\/)__fixtures__\/|^apps\/ui\/test\//
// Files a person does not write: they say nothing about the size of a change.
const GENERATED = [
    /(^|\/)pnpm-lock\.yaml$/,
    /(^|\/)database\.types\.ts$/,
    /^packages\/i18n\/messages\//,
    /^apps\/mobile\/locales\//,
    /^apps\/mobile\/api-contract\//,
    /(^|\/)__snapshots__\//,
    /\.generated\./,
]
// Names every file of a kind declares on purpose: a homonym elsewhere is a convention, not a copy.
const CONVENTIONAL_NAMES = new Set([
    'Props', 'State', 'Options', 'Params', 'Result', 'default', 'metadata', 'generateMetadata', 'generateStaticParams',
    'dynamic', 'runtime', 'revalidate', 'maxDuration', 'config', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
    'Page', 'Layout', 'Loading', 'styles', 'schema', 'meta', 'handler', 'route', 'loader', 'action',
])
const MAX_LINES_RULES = new Set(['max-lines', 'file-size/max-lines'])
const EXPORTED_DECLARATION = /^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/
const MOBILE_APP = 'apps/mobile/'
// The workspace packages the mobile app depends on: anything else (apps/ui, packages/ui, cloud/) it cannot import.
const MOBILE_READABLE = /^packages\/(contracts|db|i18n|analytics)\//
const IMPORT_SPECIFIER = /^\s*(?:import|export)\b.*\bfrom\s+['"]([^'"]+)['"]/
const SOURCE_EXTENSION = /\.(d\.ts|tsx?|mts|cts|mjs|cjs|jsx?)$/

export const isSourceFile = file => SOURCE_FILE.test(file)
const isTestFile = file => TEST_FILE.test(file)
const isGenerated = file => GENERATED.some(pattern => pattern.test(file))

const emptyChange = () => ({ deleted: false, added: [], addedLines: [], removedLines: [] })

// `git diff --unified=0` of the working tree against the base: per file, the ranges of the lines the change
// wrote (new numbering) and the text of what it removed. `prefix` places a nested repository (`cloud/`).
export function parseUnifiedDiff(text, prefix = '') {
    const changes = new Map()
    let current = null
    let nextLine = 0
    for (const line of text.split('\n')) {
        if (line.startsWith('diff --git ')) {
            current = null
            continue
        }
        if (line.startsWith('--- ')) {
            const oldPath = line.slice(4)
            current = { oldPath: oldPath === '/dev/null' ? null : oldPath.replace(/^a\//, '') }
            continue
        }
        if (line.startsWith('+++ ') && current && !current.file) {
            const newPath = line.slice(4)
            const deleted = newPath === '/dev/null'
            const file = prefix + (deleted ? current.oldPath : newPath.replace(/^b\//, ''))
            const change = changes.get(file) ?? emptyChange()
            change.deleted = deleted
            changes.set(file, change)
            current.file = file
            continue
        }
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
        if (hunk && current?.file) {
            nextLine = Number(hunk[1])
            const count = hunk[2] === undefined ? 1 : Number(hunk[2])
            if (count > 0) changes.get(current.file).added.push([nextLine, nextLine + count - 1])
            continue
        }
        if (!current?.file) continue
        const change = changes.get(current.file)
        if (line.startsWith('+')) change.addedLines.push({ line: nextLine++, text: line.slice(1) })
        else if (line.startsWith('-')) change.removedLines.push(line.slice(1))
    }
    return changes
}

// A file git does not track yet: the whole of it is the change.
export function untrackedChange(content) {
    const lines = content.split('\n')
    if (lines.at(-1) === '') lines.pop()
    return {
        deleted: false,
        added: lines.length ? [[1, lines.length]] : [],
        addedLines: lines.map((text, index) => ({ line: index + 1, text })),
        removedLines: [],
    }
}

export function changedLineCount(changes) {
    let total = 0
    for (const [file, change] of changes) {
        if (!isGenerated(file)) total += change.addedLines.length + change.removedLines.length
    }
    return total
}

const overlaps = (ranges, start, end) => ranges.some(([from, to]) => from <= end && start <= to)
const onAddedLine = (change, line) => Boolean(change) && overlaps(change.added, line, line)

const IDENTIFIER = /[A-Za-z_$][\w$]{3,}/g

// Names the change stopped mentioning, with the lines that named them: an export that just lost its last
// reader shows up here.
function removedMentions(changes) {
    const mentions = new Map()
    for (const [file, change] of changes) {
        for (const text of change.removedLines) {
            for (const [name] of text.matchAll(IDENTIFIER)) {
                if (!mentions.has(name)) mentions.set(name, [])
                mentions.get(name).push({ file, text })
            }
        }
    }
    return mentions
}

const withoutExtension = file => file.replace(SOURCE_EXTENSION, '').replace(/\/index$/, '')

function importsModule(fromFile, specifier, moduleFile) {
    const target = withoutExtension(moduleFile)
    if (specifier.startsWith('.')) return withoutExtension(path.posix.join(path.posix.dirname(fromFile), specifier)) === target
    const workspacePackage = /^@rerun\/([^/]+)/.exec(specifier)?.[1]
    if (workspacePackage) return moduleFile.startsWith(`packages/${workspacePackage}/`)
    const app = /^apps\/[^/]+/.exec(fromFile)?.[0]
    if (!specifier.startsWith('@/') || !app) return false
    const aliasRoot = app === 'apps/mobile' ? `${app}/src` : app
    return withoutExtension(`${aliasRoot}/${specifier.slice(2)}`) === target
}

// An import line names an export only when it imports the export's own module: the `SESSION_ARCHIVED` of
// `@rerun/contracts` says nothing about its homonym in the engine.
function namesExportOf(mention, moduleFile) {
    const specifier = IMPORT_SPECIFIER.exec(mention.text)?.[1]
    return !specifier || importsModule(mention.file, specifier, moduleFile)
}

// The exports the change writes outside tests: candidates for "does this already exist?". A file-private
// name is left to jscpd, which reports it when its body is a copy.
export function declaredNames(changes) {
    const byName = new Map()
    for (const [file, change] of changes) {
        if (change.deleted || !isSourceFile(file) || isTestFile(file)) continue
        for (const { text } of change.addedLines) {
            const name = EXPORTED_DECLARATION.exec(text)?.[1]
            if (!name || name.length < 4 || CONVENTIONAL_NAMES.has(name)) continue
            const entry = byName.get(name) ?? { files: new Set() }
            entry.files.add(file)
            byName.set(name, entry)
        }
    }
    return byName
}

// The `git grep -E` line of an exported (or ambient) declaration of `name`, at the start of a statement: the
// `type X` of an `import { type X }`, of an `export { type X } from` or of a file-private type only names it.
export function definitionPattern(name) {
    const keywords = '(export[[:space:]]+(default[[:space:]]+)?(declare[[:space:]]+)?|declare[[:space:]]+)(async[[:space:]]+)?(function\\*?|const|let|class|type|interface|enum)'
    return `^[[:space:]]*${keywords}[[:space:]]+${name.replace(/\$/g, '\\$')}([^A-Za-z0-9_$]|$)`
}

const isMobile = file => file.startsWith(MOBILE_APP)
const mobileCannotRead = file => !isMobile(file) && !MOBILE_READABLE.test(file)
// `apps/mobile` cannot import the web app nor `@rerun/ui`: a homonym on the other side is a twin on purpose.
const isMobileTwin = (file, other) => (isMobile(file) && mobileCannotRead(other)) || (isMobile(other) && mobileCannotRead(file))

// `definitions`: name -> every file that exports the name, the change's own included.
export function homonymFindings(declared, definitions) {
    const findings = []
    for (const [name, { files }] of declared) {
        const elsewhere = [...(definitions.get(name) ?? [])].filter(
            file => !files.has(file) && !isTestFile(file) && ![...files].some(own => isMobileTwin(own, file)),
        )
        if (!elsewhere.length) continue
        findings.push(`\`${name}\` (${[...files].join(', ')}) is also declared in ${elsewhere.slice(0, 5).join(', ')}${elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : ''}`)
    }
    return findings.sort()
}

export function sizeFindings(changes, linesOf, maxLines) {
    const findings = []
    for (const [file, change] of changes) {
        if (change.deleted || !isSourceFile(file) || isGenerated(file)) continue
        const { before, now } = linesOf(file)
        if (now <= maxLines || now <= before) continue
        findings.push(
            before > maxLines
                ? `${file}: ${before} → ${now} lines, it was already over ${maxLines}: move the part the change touches out instead of adding to it`
                : `${file}: ${before} → ${now} lines, the change takes it over ${maxLines}`,
        )
    }
    return findings.sort()
}

const relativeTo = (root, file) => (root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file)

export function cloneFindings(jscpdJson, changes, root) {
    const findings = []
    for (const clone of jscpdJson.duplicates ?? []) {
        const sides = [clone.firstFile, clone.secondFile].map(side => ({ ...side, file: relativeTo(root, side.name) }))
        const written = sides.map(side => Boolean(changes.get(side.file)) && overlaps(changes.get(side.file).added, side.start, side.end))
        if (!written.some(Boolean)) continue
        const where = sides.map(side => `${side.file}:${side.start}-${side.end}`).join(' and ')
        findings.push(written.every(Boolean) ? `${clone.lines} lines written twice by the change: ${where}` : `${clone.lines} lines copied from code that already exists: ${where}`)
    }
    return findings.sort()
}

export function deadCodeFindings(knipJson, changes, cloudUsage) {
    const gone = removedMentions(changes)
    const findings = []
    for (const row of knipJson.issues ?? []) {
        const change = changes.get(row.file)
        if (row.files?.length && change && !fileUsedByCloud(cloudUsage, row.file)) findings.push(`${row.file}: the change writes a file nothing imports`)
        for (const issue of [...(row.exports ?? []), ...(row.types ?? [])]) {
            if (nameUsedByCloud(cloudUsage, issue.name)) continue
            if (onAddedLine(change, issue.line)) findings.push(`${row.file}:${issue.line}: \`${issue.name}\` is a new export nothing imports`)
            else if (gone.get(issue.name)?.some(mention => namesExportOf(mention, row.file))) findings.push(`${row.file}:${issue.line}: \`${issue.name}\` is unused, and the change removed a line that named it`)
        }
    }
    return findings.sort()
}

// `results` are ESLint's, linted with the frozen lists lifted (RERUN_LINT_UNFREEZE=1), so a frozen file that
// no longer breaks its rule shows up, and so does a new break written inside a frozen file.
export function lintFindings(results, changes, frozen, root) {
    const findings = []
    const firedRules = new Map()
    for (const result of results) {
        const file = relativeTo(root, result.filePath)
        const change = changes.get(file)
        for (const message of result.messages ?? []) {
            if (!message.ruleId) {
                findings.push(`${file}:${message.line ?? ''}: ${message.message}`)
                continue
            }
            if (!firedRules.has(file)) firedRules.set(file, new Set())
            firedRules.get(file).add(message.ruleId)
            if (MAX_LINES_RULES.has(message.ruleId) || !onAddedLine(change, message.line)) continue
            findings.push(`${file}:${message.line}: ${message.ruleId}: ${message.message}`)
        }
    }
    const linted = new Set(results.map(result => relativeTo(root, result.filePath)))
    for (const [rule, files] of Object.entries(frozen)) {
        for (const file of files) {
            if (linted.has(file) && !firedRules.get(file)?.has(rule)) findings.push(`${file} no longer breaks \`${rule}\`: take it out of FROZEN in scripts/lint/repo-rules.mjs`)
        }
    }
    return findings.sort()
}

function list(items) {
    if (!items.length) return ['Nothing found.']
    const shown = items.slice(0, DETAIL_LIMIT).map(item => `- ${item}`)
    return items.length > DETAIL_LIMIT ? [...shown, `- … and ${items.length - DETAIL_LIMIT} more`] : shown
}

export function renderHygieneReport({ base, changedLines, files, sections }) {
    const found = sections.reduce((total, section) => total + (section.findings?.length ?? 0), 0)
    const failed = sections.filter(section => section.error)
    const small = changedLines < SMALL_CHANGE_LINES && found === 0 && failed.length === 0
    return [
        '# Hygiene of the change',
        '',
        `Against \`${base}\`: ${files} files, ${changedLines} lines written or removed (generated files left out).`,
        '',
        small
            ? `Verdict: small and clean (under ${SMALL_CHANGE_LINES} lines, nothing found), nothing to tidy.`
            : `Verdict: ${found} findings${failed.length ? `, ${failed.length} checks failed` : ''}. Go through them with the \`tidy-diff\` skill.`,
        ...sections.flatMap(section => ['', `## ${section.title}`, '', ...(section.error ? [`Failed: ${section.error}`] : list(section.findings))]),
        '',
    ].join('\n')
}
