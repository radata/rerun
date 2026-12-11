import { defineConfig, globalIgnores } from 'eslint/config'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

import { repoRuleConfigs } from './scripts/lint/repo-rules.mjs'

// The first wave of typescript-eslint on code that was never linted: reported, counted per rule by
// `pnpm audit:weekly`, and moved to `error` one rule at a time once its count reaches 0.
const asWarning = setting => {
    if (Array.isArray(setting)) return [asWarning(setting[0]), ...setting.slice(1)]
    return setting === 'error' || setting === 2 ? 'warn' : setting
}
const asWarnings = configs =>
    configs.map(config => ({
        ...config,
        rules: Object.fromEntries(Object.entries(config.rules ?? {}).map(([rule, setting]) => [rule, asWarning(setting)])),
    }))

export default defineConfig([
    // apps/ui lints itself with Next's config (apps/ui/eslint.config.mjs), apps/mobile with `expo lint`.
    globalIgnores([
        'apps/ui/**',
        'apps/mobile/**',
        'apps/docs/**',
        'cloud/**',
        'scripts/**',
        'supabase/**',
        '.context/**',
        '.claude/**',
        '.codex/**',
        '.conductor/**',
        '**/dist/**',
        '**/out/**',
        '**/build/**',
        '**/release/**',
        '**/coverage/**',
        '**/.react-email/**',
        'apps/engine/data/**',
        '**/database.types.ts',
    ]),
    ...asWarnings(tseslint.configs.recommended),
    {
        files: ['packages/ui/**/*.{ts,tsx}', 'packages/emails/**/*.tsx', 'apps/desktop-app/**/*.tsx'],
        plugins: { 'react-hooks': reactHooks },
        rules: {
            'react-hooks/rules-of-hooks': 'warn',
            'react-hooks/exhaustive-deps': 'warn',
        },
    },
    ...repoRuleConfigs('.'),
])
