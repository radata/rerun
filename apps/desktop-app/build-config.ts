import { isDesktopShellChannel, type DesktopShellChannel } from '@rerun/contracts'
import { CHANNEL_IDENTITIES, type DesktopIdentity } from './src/shared/channels'

// What a build bakes in, read from the environment of `electron-vite build` and of the packaging:
//
//   RERUN_DESKTOP_CHANNEL       stable | staging | dev (dev under `electron-vite dev`, stable otherwise)
//   RERUN_DESKTOP_DEFAULT_URL   the server the app opens on. The official builds set it to
//                               https://app.rerun.build or https://staging.rerun.build. A build from the
//                               sources without it opens on the "Connect to your server" page.
//
// A build under another name (an organization's own app) changes who the app is, each left to the
// channel's when unset:
//
//   RERUN_DESKTOP_PRODUCT_NAME  what the computer calls it: menu bar, Dock, settings, installer
//   RERUN_DESKTOP_APP_ID        its bundle id, and Windows' AppUserModelID
//   RERUN_DESKTOP_EXECUTABLE    the file name of its executable and of its installers
//   RERUN_DESKTOP_ICONS         the folder of its icon.png, from apps/desktop-app
//   RERUN_DESKTOP_UPDATE_URL    the folder its updates are published to. Unset, Rerun's own apps update
//                               from downloads.rerun.build and an app under another name not at all.
export type BuildSettings = { channel: DesktopShellChannel; defaultServerUrl: string; identity: DesktopIdentity; updateFeed: string | null }

export function buildSettings(env: NodeJS.ProcessEnv = process.env): BuildSettings {
    const development = env.NODE_ENV_ELECTRON_VITE === 'development'
    const requested = env.RERUN_DESKTOP_CHANNEL
    if (requested && !isDesktopShellChannel(requested)) throw new Error(`RERUN_DESKTOP_CHANNEL must be stable, staging or dev, got "${requested}".`)
    const channel: DesktopShellChannel = isDesktopShellChannel(requested) ? requested : development ? 'dev' : 'stable'
    const localHub = `http://localhost:${env.CONDUCTOR_PORT ?? 3050}`
    const defaultServerUrl = env.RERUN_DESKTOP_DEFAULT_URL ?? (channel === 'dev' ? localHub : '')
    const identity = desktopIdentity(channel, env)
    return { channel, defaultServerUrl, identity, updateFeed: updateFeedOf(channel, identity, env) }
}

// Rerun's feed carries Rerun's app: a build under another name would fail on it, or install Rerun over itself.
export function updateFeedOf(channel: DesktopShellChannel, identity: DesktopIdentity, env: NodeJS.ProcessEnv = process.env): string | null {
    const given = env.RERUN_DESKTOP_UPDATE_URL?.trim()
    if (given) return given
    const official = CHANNEL_IDENTITIES[channel]
    const rerunApp = (Object.keys(official) as (keyof DesktopIdentity)[]).every(key => identity[key] === official[key])
    return rerunApp ? `https://downloads.rerun.build/desktop/${channel}` : null
}

export function desktopIdentity(channel: DesktopShellChannel, env: NodeJS.ProcessEnv = process.env): DesktopIdentity {
    const official = CHANNEL_IDENTITIES[channel]
    const named = (value: string | undefined) => value?.trim() || undefined
    return {
        appId: named(env.RERUN_DESKTOP_APP_ID) ?? official.appId,
        productName: named(env.RERUN_DESKTOP_PRODUCT_NAME) ?? official.productName,
        executableName: named(env.RERUN_DESKTOP_EXECUTABLE) ?? official.executableName,
        iconDir: named(env.RERUN_DESKTOP_ICONS) ?? official.iconDir,
    }
}

export function buildDefines(): Record<string, string> {
    const settings = buildSettings()
    return {
        __RERUN_CHANNEL__: JSON.stringify(settings.channel),
        __RERUN_DEFAULT_SERVER_URL__: JSON.stringify(settings.defaultServerUrl),
        __RERUN_PRODUCT_NAME__: JSON.stringify(settings.identity.productName),
        __RERUN_APP_ID__: JSON.stringify(settings.identity.appId),
        __RERUN_EXECUTABLE__: JSON.stringify(settings.identity.executableName),
        __RERUN_UPDATES__: JSON.stringify(settings.updateFeed !== null),
    }
}
