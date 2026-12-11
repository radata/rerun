import { defineConfig, globalIgnores } from "eslint/config";
import { builtinRules } from "eslint/use-at-your-own-risk";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

import { MAX_LINES_WARN, repoRuleConfigs } from "../../scripts/lint/repo-rules.mjs";

const MAX_LINES_ERROR = 1000;
// The files already over MAX_LINES_ERROR, each held at its size of 07/12/2026: it may only shrink. Lower the
// number when a split makes it shorter, and drop the entry once the file is under MAX_LINES_ERROR.
const FROZEN_LONG_FILES = {
  "lib/apps/linkedin/tools.ts": 1296,
  "app/api/_actions/agent.actions.ts": 1047,
};
const TEST_FILES = ["**/*.test.{ts,tsx,mts,mjs}"];

// The public files that imported ee/ when the rule below came in. Frozen: this list can only shrink.
// A file leaves it once it reaches ee/ through @rerun/cloud/<domain>, and no file is ever added.
const EE_IMPORTERS = [
  'app/(authflow)/(onboarding)/auth/page.tsx',
  'app/(dashboard)/layout.tsx',
  'app/api/_actions/agent.actions.ts',
  'app/api/_actions/machine.actions.ts',
  'app/api/_actions/services.actions.ts',
  'app/api/_actions/workspace-features.actions.ts',
  'app/api/_services/agent-model.service.ts',
  'app/api/_services/ai-connection.service.ts',
  'app/api/_services/ai-status-hub.service.test.ts',
  'app/api/_services/ai-status-hub.service.ts',
  'app/api/_services/apps-reconnect.test.ts',
  'app/api/_services/apps.service.test.ts',
  'app/api/_services/apps.service.ts',
  'app/api/_services/machine-disk-alert.service.ts',
  'app/api/_services/mcp-account.service.ts',
  'app/api/_services/members.service.audit.test.ts',
  'app/api/_services/notification.service.routine-push.test.ts',
  'app/api/_services/run-alert.service.test.ts',
  'app/api/_services/services.service.ts',
  'app/api/_services/slack-apps.service.ts',
  'app/api/_services/user-provisioning.service.ts',
  'app/api/_services/workspace-deletion.service.test.ts',
  'app/api/_services/workspace-deletion.service.ts',
  'app/api/_services/workspace-engine.service.ts',
  'app/api/brand/theme/route.ts',
  'app/api/paid-data/estimate/route.test.ts',
  'app/api/paid-data/estimate/route.ts',
  'app/api/paid-data/route.test.ts',
  'app/api/paid-data/route.ts',
  'app/api/paid-data/task/route.test.ts',
  'app/api/paid-data/task/route.ts',
  'app/api/v1/boxes/[id]/connections/route.ts',
  'app/api/v1/onboarding/_lib/start-trial.ts',
  'components/brand/ThemeSheet.tsx',
  'components/layout/HomeContent.tsx',
  'components/layout/MachineHealthBanner.tsx',
  'lib/apps/notify.ts',
  'lib/apps/stripe-slots.ts',
  'lib/apps/trials.ts',
  'lib/brand/host-paths.ts',
  'lib/whatsapp/access-ending.ts',
  'lib/whatsapp/trial-sequence.ts',
  'supabase/middleware.ts',
  'trigger/paid-apps.ts',
  'trigger/settle-paid-generations.test.ts',
  'trigger/settle-paid-generations.ts',
];

const EE_IMPORT_MESSAGE =
  "ee/ is compiled into every build and switched on at run time by @rerun/cloud/billing, never by an import. Reach it through @rerun/cloud/<domain> and its cloud-oss twin, or move this file into ee/.";

// A route path is a glob to ESLint: `[id]` would match the letter i or d, `(ee)` could start an extglob.
const exactPath = (path) => path.replace(/[[\](){}*?!+@]/g, '\\$&');

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      'no-restricted-properties': [
        'error',
        {
          property: 'randomUUID',
          message: "crypto.randomUUID is undefined outside a secure context (a self-host opened over plain HTTP on a LAN IP). Use randomUuid() from '@/lib/random-uuid'.",
        },
      ],
    },
  },
  {
    ignores: ['ee/**', 'app/\\(ee\\)/**', ...EE_IMPORTERS.map(exactPath)],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^(@/|(\\.{1,2}/)+)(ee|\\(ee\\)|app/\\(ee\\))(/|$)', caseSensitive: true, message: EE_IMPORT_MESSAGE }] }],
    },
  },
  // `no-restricted-imports` reads declarations only, so `await import('@/ee/…')` gets its own copy of
  // `no-restricted-syntax`: one rule holds one set of options, and `*actions.ts` already has another.
  // Tests are left out: they load the module under test after their mocks, with a dynamic import.
  {
    ignores: ['ee/**', 'app/\\(ee\\)/**', ...EE_IMPORTERS.map(exactPath), ...TEST_FILES],
    plugins: { 'ee-boundary': { rules: { 'no-dynamic-import': builtinRules.get('no-restricted-syntax') } } },
    rules: {
      'ee-boundary/no-dynamic-import': ['error', { selector: 'ImportExpression[source.value=/^(@\\/|(\\.{1,2}\\/)+)(ee|\\(ee\\)|app\\/\\(ee\\))(\\/|$)/]', message: EE_IMPORT_MESSAGE }],
    },
  },
  // The app's images are user files and proxied bytes, data URLs, logos from any origin and Satori renders:
  // next/image has no remotePatterns for them and Satori cannot draw it, so a plain <img> is the rule here.
  {
    rules: { '@next/next/no-img-element': 'off' },
  },
  {
    files: ['lib/random-uuid.ts', 'lib/random-uuid.test.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
  {
    files: ['**/*actions.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportNamedDeclaration[exportKind="type"][declaration=null]',
          message: "Next's 'use server' transform registers `export type { X }` as a runtime server action, which throws ReferenceError on every request to the route. Import the type from its source module at the consumer instead.",
        },
        {
          selector: 'ExportNamedDeclaration > ExportSpecifier[exportKind="type"]',
          message: "Next's 'use server' transform may register `export { type X }` as a runtime server action. Import the type from its source module at the consumer instead.",
        },
      ],
    },
  },
  // The React Compiler rules of eslint-plugin-react-hooks 6 flag patterns the app relies on without the
  // compiler, and the vendored hairline kernel is checked by its own upstream. Reported, not blocking.
  {
    rules: {
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/use-memo': 'warn',
      'react/no-unescaped-entities': 'warn',
    },
  },
  // One rule holds one severity, so the error threshold runs as a second copy of `max-lines`.
  {
    ignores: TEST_FILES,
    plugins: { "file-size": { rules: { "max-lines": builtinRules.get("max-lines") } } },
    rules: {
      "max-lines": ["warn", { max: MAX_LINES_WARN }],
      "file-size/max-lines": ["error", { max: MAX_LINES_ERROR }],
    },
  },
  ...Object.entries(FROZEN_LONG_FILES).map(([file, max]) => ({
    files: [file],
    rules: { "file-size/max-lines": ["error", { max }] },
  })),
  // The rules of CLAUDE.md shared with the root config, each with its frozen list (scripts/lint/repo-rules.mjs).
  ...repoRuleConfigs("apps/ui"),
  globalIgnores(['lib/hairline/*.js']),
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
