import { ipcMain, app } from 'electron'
import { join } from 'path'
import os from 'os'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'
import { platform, IS_WINDOWS } from '../platform'

// App-wide settings (one server install shared by every profile)
export interface AppSettings {
  setupComplete: boolean
  steamcmdDir: string
  serverInstallPath: string
  buildVersion: 'b41' | 'b42'
  advancedMode: boolean
  // server came from the user's Steam library, so Steam keeps it updated (not steamcmd)
  steamManaged: boolean
  // "Works with playit.gg" turned on
  playitEnabled: boolean
  // optional, the user's own key from steamcommunity.com/dev/apikey. Lets modpack
  // installs find the mods each mod requires (Steam only shares that with a key)
  steamApiKey?: string
  // Play mode: where the game is if Steam's list doesn't say, and the player's Zomboid folder
  gameDir?: string
  clientDataDir?: string
  // what the first-run screen picked: hosting servers, or just playing on friends' servers
  role?: 'host' | 'player'
  // keep a copy of every Workshop mod after it downloads (modBackups.ts), and where
  modBackups?: boolean
  modBackupDir?: string
  // a Steam branch picked per server install (lowercased folder) that the next update switches to
  serverBranches?: Record<string, string>
  // "Ask before updating the game server", on unless turned off
  askBeforeServerUpdate?: boolean
  // "Not now" on an update: install folder (lowercased) -> the build that was skipped
  skippedServerUpdate?: Record<string, string>
  // the Overview shows dots instead of the public IP (streams, screenshots)
  hidePublicIp?: boolean
}

// Linux: the server in ~/PZServer where people can find it, SteamCMD (a tool nobody needs to
// look at) with the app's other data in ~/.local/share
const home = () => process.env.HOME || os.homedir()
const dataHome = () => process.env.XDG_DATA_HOME || join(home(), '.local', 'share')

const DEFAULTS: AppSettings = {
  setupComplete: false,
  steamcmdDir: IS_WINDOWS ? 'C:\\PZServerManager\\steamcmd' : join(dataHome(), 'knox-launcher', 'steamcmd'),
  serverInstallPath: IS_WINDOWS ? 'C:\\PZServer' : join(home(), 'PZServer'),
  buildVersion: 'b42',
  advancedMode: false,
  steamManaged: false,
  playitEnabled: false,
}

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): AppSettings {
  try {
    if (existsSync(settingsPath())) {
      return { ...DEFAULTS, ...JSON.parse(readFileSync(settingsPath(), 'utf-8')) }
    }
  } catch { /* fall through to defaults */ }
  return { ...DEFAULTS }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch }
  const dir = app.getPath('userData')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2), 'utf-8')
  return next
}

export function steamcmdExe(settings = loadSettings()): string {
  return join(settings.steamcmdDir, platform.steamcmd.exeName)
}

export function setupAppSettingsHandlers() {
  ipcMain.handle('settings:get', async () => loadSettings())
  ipcMain.handle('settings:set', async (_event, patch: Partial<AppSettings>) => saveSettings(patch))
}
