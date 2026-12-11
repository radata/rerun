import type { DesktopShellCapability, DesktopShellChannel, DesktopShellPlatform } from '@rerun/contracts'

// The IPC channels between the preload and the main process. Requests go through `invoke`, events
// come back on the `event:` channels.
export const IPC = {
    bootstrap: 'rerun-shell:bootstrap',
    windowGetState: 'rerun-shell:window:get-state',
    windowSetChrome: 'rerun-shell:window:set-chrome',
    findOpen: 'rerun-shell:find:open',
    linksOpenExternal: 'rerun-shell:links:open-external',
    downloadsShow: 'rerun-shell:downloads:show',
    updateGetState: 'rerun-shell:update:get-state',
    updateCheck: 'rerun-shell:update:check',
    updateInstall: 'rerun-shell:update:install',
    authStart: 'rerun-shell:auth:start',
    authSubmitCode: 'rerun-shell:auth:submit-code',
    localRetry: 'rerun-shell:local:retry',
    notificationsShow: 'rerun-shell:notifications:show',
    badgeSet: 'rerun-shell:badge:set',
    settingsGet: 'rerun-shell:settings:get',
    settingsSet: 'rerun-shell:settings:set',
    localeSet: 'rerun-shell:locale:set',
    brandSet: 'rerun-shell:brand:set',
    serverOpenPicker: 'rerun-shell:server:open-picker',
    quickAskClose: 'rerun-shell:quick-ask:close',
    quickAskSent: 'rerun-shell:quick-ask:sent',
    quickAskSetShortcut: 'rerun-shell:quick-ask:set-shortcut',
    quickAskPauseShortcuts: 'rerun-shell:quick-ask:pause-shortcuts',
    quickAskHold: 'rerun-shell:quick-ask:hold',
    quickAskOpenMicrophoneSettings: 'rerun-shell:quick-ask:open-microphone-settings',
    quickAskTakePending: 'rerun-shell:quick-ask:take-pending',
    localServerInfo: 'rerun-shell:local:server-info',
    localServerConnect: 'rerun-shell:local:server-connect',
    localServerCancel: 'rerun-shell:local:server-cancel',
    localFind: 'rerun-shell:local:find',
    localFindClose: 'rerun-shell:local:find-close',
    remoteComputerGetState: 'rerun-shell:remote-computer:get-state',
    remoteComputerLink: 'rerun-shell:remote-computer:link',
    remoteComputerUnlink: 'rerun-shell:remote-computer:unlink',
    remoteComputerSetPaused: 'rerun-shell:remote-computer:set-paused',
    remoteComputerChooseWorkDir: 'rerun-shell:remote-computer:choose-work-dir',
    remoteComputerSetScreen: 'rerun-shell:remote-computer:set-screen',
    remoteComputerOpenScreenPermission: 'rerun-shell:remote-computer:open-screen-permission',
    remoteComputerSetAdmin: 'rerun-shell:remote-computer:set-admin',
    remoteComputerSaveAdminPassword: 'rerun-shell:remote-computer:save-admin-password',
    remoteComputerForgetAdminPassword: 'rerun-shell:remote-computer:forget-admin-password',
    localScreenStop: 'rerun-shell:local:screen-stop',
    coworkerDockPublish: 'rerun-shell:coworker-dock:publish',
    coworkerDockGet: 'rerun-shell:coworker-dock:get',
    coworkerDockOpen: 'rerun-shell:coworker-dock:open',
    coworkerDockCreate: 'rerun-shell:coworker-dock:create',
    coworkerDockDrop: 'rerun-shell:coworker-dock:drop',
    coworkerDockResize: 'rerun-shell:coworker-dock:resize',
    coworkerDockSetCollapsed: 'rerun-shell:coworker-dock:set-collapsed',
    coworkerDockShowMenu: 'rerun-shell:coworker-dock:show-menu',
    coworkerDockReorder: 'rerun-shell:coworker-dock:reorder',
    coworkerDockSetInteractive: 'rerun-shell:coworker-dock:set-interactive',
    coworkerDockOpenNote: 'rerun-shell:coworker-dock:open-note',
    coworkerDockMarkRead: 'rerun-shell:coworker-dock:mark-read',
    coworkerDockSetRegions: 'rerun-shell:coworker-dock:set-regions',
    coworkerDockSetFocusable: 'rerun-shell:coworker-dock:set-focusable',
    coworkerDockOpenChat: 'rerun-shell:coworker-dock:open-chat',
    browserAttach: 'rerun-shell:browser:attach',
    browserSetBounds: 'rerun-shell:browser:set-bounds',
    browserBack: 'rerun-shell:browser:back',
    browserForward: 'rerun-shell:browser:forward',
    browserReload: 'rerun-shell:browser:reload',
    browserOpenInSystem: 'rerun-shell:browser:open-in-system',
    browserClose: 'rerun-shell:browser:close',
} as const

export const IPC_EVENTS = {
    windowState: 'rerun-shell:event:window-state',
    updateState: 'rerun-shell:event:update-state',
    authResult: 'rerun-shell:event:auth-result',
    download: 'rerun-shell:event:download',
    findResult: 'rerun-shell:event:find-result',
    findFocus: 'rerun-shell:event:find-focus',
    oauthReturn: 'rerun-shell:event:oauth-return',
    notificationClick: 'rerun-shell:event:notification-click',
    quickAskShortcut: 'rerun-shell:event:quick-ask-shortcut',
    quickAskHidden: 'rerun-shell:event:quick-ask-hidden',
    remoteComputerState: 'rerun-shell:event:remote-computer-state',
    screenOverlay: 'rerun-shell:event:screen-overlay',
    coworkerDockView: 'rerun-shell:event:coworker-dock-view',
    coworkerDockOpen: 'rerun-shell:event:coworker-dock-open',
    coworkerDockCreate: 'rerun-shell:event:coworker-dock-create',
    coworkerDockOpenNote: 'rerun-shell:event:coworker-dock-open-note',
    coworkerDockMarkRead: 'rerun-shell:event:coworker-dock-mark-read',
    coworkerDockOpenChat: 'rerun-shell:event:coworker-dock-open-chat',
    browserOpen: 'rerun-shell:event:browser-open',
    browserState: 'rerun-shell:event:browser-state',
} as const

export type AppBootstrap = {
    audience: 'app'
    apiVersion: number
    version: string
    platform: DesktopShellPlatform
    channel: DesktopShellChannel
    productName: string
    capabilities: readonly DesktopShellCapability[]
}

// `brandName`: what the shell's own pages call the product (main/messages.ts).
export type ShellBootstrap = AppBootstrap | { audience: 'local'; locale: string; brandName: string; platform: DesktopShellPlatform } | null

export type FindRequest = { text: string; forward: boolean; findNext: boolean }

export type FindResult = { active: number; total: number }

export type ServerInfo = { current: string | null; defaultServer: string | null; canCancel: boolean }

export type ServerConnectResult = { ok: true } | { ok: false; reason: 'invalid' | 'unreachable' | 'notRerun' | 'tooOld'; version?: string }

// What the overlay of screen control draws while a coworker drives a window of this computer (main/remote-computer/screen).
export type ScreenOverlayPhase = 'driving' | 'taken-back' | 'done'

export type ScreenOverlayView = {
    coworker: { id: string; name: string }
    app: string
    // The window on the screen, in points.
    bounds: { x: number; y: number; width: number; height: number }
    // Where the coworker last pointed, in points of the screen.
    cursor: { x: number; y: number } | null
    phase: ScreenOverlayPhase
}

// The view, with where the overlay window itself sits on the screen.
export type ScreenOverlayMessage = ScreenOverlayView & { origin: { x: number; y: number } }
