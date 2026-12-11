import { defineConfig } from 'vitest/config'

export default defineConfig({
    define: { __RERUN_CHANNEL__: '"dev"', __RERUN_DEFAULT_SERVER_URL__: '""', __RERUN_PRODUCT_NAME__: '"Rerun Dev"', __RERUN_APP_ID__: '"build.rerun.desktop.dev"', __RERUN_EXECUTABLE__: '"rerun-dev"', __RERUN_UPDATES__: 'true' },
    // The link tests wait up to 10 s for a socket to come online: a cold start on Windows needs more than the default 5 s.
    test: { include: ['test/**/*.test.ts'], testTimeout: 20_000 },
})
