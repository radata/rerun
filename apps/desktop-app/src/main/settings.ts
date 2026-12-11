import { app } from 'electron'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type WindowBounds = { x?: number; y?: number; width: number; height: number; maximized: boolean }

export type ShellSettings = {
    // The origin the app opens on, when the person picked one. Unset, the build's default.
    serverUrl?: string
    windowBounds?: WindowBounds
    // The language the web app last told the shell, for the menus.
    locale?: string
    // The name the web app last gave the product on that server, for the menus: an organization's.
    brand?: { server: string; name: string }
    openAtLogin?: boolean
    // Windows and Linux: closing the window keeps the app in the tray.
    closeToTray?: boolean
    // Written by the shells that predate `quickAskShortcut`, still read when that one is absent.
    quickAsk?: boolean
    // An accelerator, or null when the person turned Quick ask off.
    quickAskShortcut?: string | null
    // The one that opens Quick ask listening, or null when turned off.
    quickAskVoiceShortcut?: string | null
    // The balloon that says so was shown once.
    explainedTray?: boolean
    // This computer, as the coworkers of the linked workspaces use it.
    // `screen`: coworkers may ask for a window of this screen (macOS), switched on here only.
    // `admin`: Admin commands, sudo with the password kept by remote-computer/admin.ts, switched on here only.
    remoteComputer?: { paused?: boolean; workDir?: string; screen?: boolean; admin?: boolean }
    // The coworker dock: on unless turned off, and where the person put it.
    coworkerDock?: StoredCoworkerDock
    // Where a link to another site opens; unset, the system's browser.
    linkTarget?: 'app' | 'browser'
}

// `arrangements`: the order and the hidden coworkers of each server and workspace (coworker-dock-arrangement).
export type StoredCoworkerDock = { enabled?: boolean; edge?: 'left' | 'right'; y?: number; maxHeight?: number | null; displayId?: number; collapsed?: boolean; arrangements?: unknown }

const FILE_NAME = 'settings.json'

function settingsPath(): string {
    return join(app.getPath('userData'), FILE_NAME)
}

let cache: ShellSettings | null = null

export function readSettings(): ShellSettings {
    if (cache) return cache
    try {
        const parsed: unknown = JSON.parse(readFileSync(settingsPath(), 'utf8'))
        cache = parsed && typeof parsed === 'object' ? (parsed as ShellSettings) : {}
    } catch {
        cache = {}
    }
    return cache
}

// Written to a temporary file and renamed over the old one: a crash mid-write leaves the previous
// settings, never half of a JSON file.
export function updateSettings(patch: Partial<ShellSettings>): ShellSettings {
    const next = { ...readSettings(), ...patch }
    cache = next
    const path = settingsPath()
    mkdirSync(dirname(path), { recursive: true })
    const temporary = `${path}.tmp`
    writeFileSync(temporary, JSON.stringify(next, null, 2))
    renameSync(temporary, path)
    return next
}
