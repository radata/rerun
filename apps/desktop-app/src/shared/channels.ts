import { DESKTOP_SHELL_APP_NAMES, type DesktopShellChannel } from '@rerun/contracts'

// Who an app is, shared by the shell and its packaging: the id is also Windows' AppUserModelID,
// which notifications and the taskbar group by. `iconDir` holds its icon.png, from apps/desktop-app.
export type DesktopIdentity = { appId: string; productName: string; executableName: string; iconDir: string }

// Rerun's own three apps. A build may be someone else's: `desktopIdentity` in build-config.ts.
export const CHANNEL_IDENTITIES: Record<DesktopShellChannel, DesktopIdentity> = {
    stable: { appId: 'build.rerun.desktop', productName: DESKTOP_SHELL_APP_NAMES.stable, executableName: 'rerun', iconDir: 'resources/icons/stable' },
    staging: { appId: 'build.rerun.desktop.staging', productName: DESKTOP_SHELL_APP_NAMES.staging, executableName: 'rerun-staging', iconDir: 'resources/icons/staging' },
    dev: { appId: 'build.rerun.desktop.dev', productName: DESKTOP_SHELL_APP_NAMES.dev, executableName: 'rerun-dev', iconDir: 'resources/icons/dev' },
}
