// The rules of CLAUDE.md that a linter can hold, shared by the root `eslint.config.mjs` (the engine, the
// packages, the desktop app) and `apps/ui/eslint.config.mjs`. Each rule is a ratchet: the files that broke it
// when it came in sit in FROZEN and are left alone, every other file is refused.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { builtinRules } from 'eslint/use-at-your-own-risk'

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url))

// Past this, a file warns in apps/ui and `pnpm hygiene:diff` refuses to let a change grow it, in any app.
export const MAX_LINES_WARN = 600

const TEST_FILES = ['**/*.test.{ts,tsx,mts,mjs}']
// Only extensions both configs already lint: a bare `**` would make ESLint try every other file of the folder.
const SOURCE_FILES = '**/*.{js,mjs,cjs,ts,tsx,mts}'

// The files that broke each rule on 07/12/2026, found by parsing the tree. Frozen: a list can only shrink.
// A file leaves its list once it is fixed, and no file is ever added. `RERUN_LINT_UNFREEZE=1 pnpm exec eslint .`
// (and the same in apps/ui) reports these files too, to find the entries that no longer fire.
export const FROZEN = {
    'rerun/no-floating-catch': [
        'apps/desktop-app/src/main/remote-computer/screen/controller.ts',
        'apps/desktop-app/src/main/remote-computer/screen/index.ts',
        'apps/engine/src/desktop/session.ts',
        'apps/engine/src/lib/abort.ts',
        'apps/engine/src/remote/screen-sessions.ts',
        'apps/engine/src/runtime/run-stream-merge.ts',
        'apps/engine/src/schedules/script-run.ts',
        'apps/engine/src/tools/builtin/remote.ts',
        'apps/engine/src/tools/mcp-relay.ts',
        'apps/engine/src/tools/mcp.ts',
        'apps/ui/app/api/chat/foreman/engine/route.ts',
        'apps/ui/app/api/chat/route.ts',
        'apps/ui/cloud-oss/tasks.ts',
        'apps/ui/components/agent/sheet/CoworkerNotificationBell.tsx',
        'apps/ui/components/brand/WorkspaceBrandProvider.tsx',
        'apps/ui/components/chat/ChatComposer.tsx',
        'apps/ui/components/chat/QuestionForm.tsx',
        'apps/ui/components/chat/feature-request/FeatureRequestReceipt.tsx',
        'apps/ui/components/desktop-shell/coworker-dock/useDockChat.ts',
        'apps/ui/components/desktop/DesktopViewer.tsx',
        'apps/ui/components/layout/WorkspacePausedBanner.tsx',
        'apps/ui/components/pwa/RegisterSW.tsx',
        'apps/ui/components/workspace/WorkspaceFeaturesProvider.tsx',
        'apps/ui/ee/components/templates/SaveAsTemplate.tsx',
        'apps/ui/ee/lib/billing/plan-payment.ts',
        'apps/ui/hooks/useAgentThreads.ts',
        'apps/ui/hooks/useBrainProposalCount.ts',
        'apps/ui/hooks/useGettingStarted.ts',
        'apps/ui/hooks/useMessageFeedback.ts',
        'apps/ui/hooks/usePresenceHeartbeat.ts',
        'apps/ui/hooks/useSkillProposals.ts',
        'apps/ui/hooks/useTabSignals.ts',
        'apps/ui/hooks/useVisibleInterval.ts',
        'apps/ui/hooks/useVoiceRecorder.ts',
        'apps/ui/lib/foreman/member-turn.ts',
        'apps/ui/lib/notifications/browser.ts',
        'apps/ui/lib/use-copy.ts',
        'apps/ui/stores/brain.store.ts',
        'apps/ui/stores/changelog.store.ts',
        'packages/ui/src/experts/HoloExpertCard.tsx',
        'packages/ui/src/primitives/live-waveform.tsx',
    ],
    'rerun/no-raw-supabase-read': [
        'apps/ui/scripts/verify-templates.mts',
    ],
    'rerun/no-cross-app-import': [
        'apps/desktop-app/e2e/chat-stream.mjs',
    ],
    'rerun/no-cloud-import': [],
    'rerun/no-next-in-kit': [],
    'rerun/no-lucide-import': [],
}

// Where a rule does not apply, for good: the self-hosted icon sets are what `@/lib/icons` serves.
const EXEMPT = {
    'rerun/no-lucide-import': ['apps/ui/cloud-oss/icons.ts', 'apps/ui/cloud-oss/sticker-icons.ts', 'apps/ui/cloud-oss/ui-icons.ts'],
}

const LINTED_DIRS = ['apps/engine', 'apps/desktop-app', 'apps/ui', 'packages']

const toPosix = file => file.split(path.sep).join('/')
const appOf = file => /^apps\/([^/]+)(\/|$)/.exec(file)?.[1]

function importTargetRule(message, refuses) {
    return {
        meta: { type: 'problem', schema: [], messages: { refused: message } },
        create(context) {
            const importer = toPosix(path.relative(REPO_ROOT, context.filename))
            const check = (node, source) => {
                if (typeof source !== 'string' || !source.startsWith('.')) return
                const target = toPosix(path.relative(REPO_ROOT, path.resolve(path.dirname(context.filename), source)))
                if (refuses(importer, target)) context.report({ node, messageId: 'refused' })
            }
            const checkSource = node => check(node, node.source?.value)
            return {
                ImportDeclaration: checkSource,
                ExportNamedDeclaration: checkSource,
                ExportAllDeclaration: checkSource,
                ImportExpression: checkSource,
                'CallExpression[callee.type="Identifier"][callee.name="require"]': node => check(node, node.arguments[0]?.value),
            }
        },
    }
}

const restrictedSyntax = builtinRules.get('no-restricted-syntax')
const restrictedImports = builtinRules.get('no-restricted-imports')

const rerunPlugin = {
    meta: { name: 'rerun' },
    rules: {
        'no-floating-catch': restrictedSyntax,
        'no-raw-supabase-read': restrictedSyntax,
        'no-next-in-kit': restrictedImports,
        'no-lucide-import': restrictedImports,
        'no-cross-app-import': importTargetRule(
            "An app never imports another app's source: move what both need to a package (@rerun/contracts, @rerun/ui…).",
            (importer, target) => Boolean(appOf(target)) && appOf(target) !== appOf(importer),
        ),
        'no-cloud-import': importTargetRule(
            'Public code never imports the private cloud/ folder: reach it through @rerun/cloud/<domain>, with its twin in apps/ui/cloud-oss/.',
            (_importer, target) => /^cloud(\/|$)/.test(target),
        ),
    },
}

const FLOATING_CATCH_MESSAGE =
    "A promise left to run with its failure swallowed: use bestEffort(work, label) from @rerun/contracts, which reports the failure, or await it and handle the error."
const SWALLOWING_HANDLERS = [
    '[arguments.0.body.type="BlockStatement"][arguments.0.body.body.length=0]',
    '[arguments.0.body.type="Identifier"][arguments.0.body.name="undefined"]',
    '[arguments.0.body.type="Literal"][arguments.0.body.raw="null"]',
]
const STATEMENT_POSITIONS = ['ExpressionStatement', 'UnaryExpression[operator="void"]']
const floatingCatchSelectors = STATEMENT_POSITIONS.flatMap(position =>
    [`${position} >`, `${position} > ChainExpression >`].flatMap(parent =>
        SWALLOWING_HANDLERS.map(handler => `${parent} CallExpression[callee.property.name="catch"][arguments.0.type="ArrowFunctionExpression"]${handler}`),
    ),
)

const RULES = {
    'rerun/no-floating-catch': {
        dirs: LINTED_DIRS,
        options: floatingCatchSelectors.map(selector => ({ selector, message: FLOATING_CATCH_MESSAGE })),
    },
    'rerun/no-raw-supabase-read': {
        dirs: ['apps/ui', 'packages'],
        options: [
            {
                selector: 'CallExpression[callee.property.name="select"][callee.object.type="CallExpression"][callee.object.callee.property.name="from"]',
                message: 'A Supabase read goes through the typed helpers (selectSingle, selectMaybeSingle, selectMany, selectAll, selectCount…), never a raw .from().select(). Writes stay raw, with their payload type.',
            },
        ],
    },
    'rerun/no-cross-app-import': { dirs: LINTED_DIRS, options: [], tests: true },
    'rerun/no-cloud-import': { dirs: LINTED_DIRS, options: [], tests: true },
    'rerun/no-next-in-kit': {
        dirs: ['packages/ui'],
        tests: true,
        options: [
            {
                paths: [
                    { name: 'next', message: '@rerun/ui runs in every app, the desktop one included: it never imports Next.' },
                    { name: 'next-intl', message: '@rerun/ui never imports next-intl: its text goes through useKitTranslations.' },
                ],
                patterns: [{ group: ['next/*', 'next-intl/*'], message: '@rerun/ui runs in every app, the desktop one included: it never imports Next nor next-intl.' }],
            },
        ],
    },
    'rerun/no-lucide-import': {
        dirs: ['apps/ui'],
        tests: true,
        options: [
            {
                paths: [{ name: 'lucide-react', message: "Icons come from '@/lib/icons', never from lucide-react directly." }],
                patterns: [{ group: ['lucide-react/*'], message: "Icons come from '@/lib/icons', never from lucide-react directly." }],
            },
        ],
    },
}

// A route path is a glob to ESLint: `[id]` would match the letter i or d, `(ee)` could start an extglob.
const exactPath = file => file.replace(/[[\](){}*?!+@]/g, '\\$&')

// `base` is the folder of the calling eslint.config, relative to the repository: its globs are relative to it.
function globsUnder(base, dirs) {
    if (base === '.') return dirs.map(dir => `${dir}/${SOURCE_FILES}`)
    return dirs.flatMap(dir => {
        if (dir === base || base.startsWith(`${dir}/`)) return [SOURCE_FILES]
        if (dir.startsWith(`${base}/`)) return [`${dir.slice(base.length + 1)}/${SOURCE_FILES}`]
        return []
    })
}

function filesUnder(base, files) {
    const inBase = base === '.' ? files : files.filter(file => file.startsWith(`${base}/`)).map(file => file.slice(base.length + 1))
    return inBase.map(exactPath)
}

export function repoRuleConfigs(base = '.') {
    const unfrozen = process.env.RERUN_LINT_UNFREEZE === '1'
    return Object.entries(RULES).flatMap(([rule, { dirs, options, tests }]) => {
        const files = globsUnder(base, dirs)
        if (files.length === 0) return []
        const frozen = unfrozen ? [] : FROZEN[rule]
        return [
            {
                name: rule,
                files,
                ignores: [...(tests ? [] : TEST_FILES), ...filesUnder(base, [...frozen, ...(EXEMPT[rule] ?? [])])],
                plugins: { rerun: rerunPlugin },
                rules: { [rule]: ['error', ...options] },
            },
        ]
    })
}
