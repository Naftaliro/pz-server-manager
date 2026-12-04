// Where each server keeps its world, settings, player database and log. No Node or
// browser APIs in here, so the tests can check it without Electron.
//
// The game keeps all of that in one data folder (%USERPROFILE%\Zomboid on Windows, ~/Zomboid
// on Linux, unless it's started with -cachedir). Servers sharing one folder share one
// server-console.txt, one db folder and one set of the game's own backups, so two of them
// running at once get each other's log, ready message and backup rotation. New servers get a
// folder of their own next to the usual one: Zomboid\Knox servers\<server name>. That keeps
// everything in the Zomboid folder people already know (and back up), out of the game's own
// Saves and Server folders, and named after the server's fixed name, so renaming a server
// doesn't move anything.
//
// Every function here takes the OS the paths are for. Windows is the default, which is what
// profiles were always written for; the main process passes the one it runs on
// (electron/ipc/dataFolder.ts)

import { platformFacts, type HostOS } from './platform'

export const DEFAULT_DATA_FOLDER = platformFacts('windows').dataFolder

export function defaultDataFolder(os: HostOS = 'windows'): string {
  return platformFacts(os).dataFolder
}

export function ownDataFolder(serverName: string, os: HostOS = 'windows'): string {
  return [defaultDataFolder(os), 'Knox servers', serverName].join(platformFacts(os).sep)
}

// %USERPROFILE%\Zomboid -> C:\Users\Me\Zomboid, ~/Zomboid -> /home/me/Zomboid. Empty = the
// game's usual folder. On Linux a path written the Windows way (typed in, or %USERPROFILE%)
// gets its backslashes turned around
export function expandDataPath(worldSavePath: string | undefined, env: Record<string, string | undefined>, os: HostOS = 'windows'): string {
  const raw = (worldSavePath || '').trim() || defaultDataFolder(os)
  if (os === 'windows') {
    return raw
      .replace(/%USERPROFILE%/gi, env.USERPROFILE || env.HOME || '')
      .replace(/[\\/]+$/, '')
  }
  const home = env.HOME || env.USERPROFILE || ''
  const expanded = raw
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/%(USERPROFILE|HOME)%/gi, home)
    .replace(/\\/g, '/')
  return expanded.length > 1 ? expanded.replace(/\/+$/, '') : expanded
}

// Windows paths aren't case sensitive, Linux ones are
export function sameFolder(a: string, b: string, os: HostOS = 'windows'): boolean {
  if (os === 'windows') {
    const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    return norm(a) === norm(b)
  }
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
  return norm(a) === norm(b)
}

// The other servers that use the same data folder as this one
export function sharingWith<T extends { id: string; worldSavePath?: string }>(
  profile: T, all: T[], env: Record<string, string | undefined>, os: HostOS = 'windows',
): T[] {
  const mine = expandDataPath(profile.worldSavePath, env, os)
  return all.filter(p => p.id !== profile.id && sameFolder(expandDataPath(p.worldSavePath, env, os), mine, os))
}

// The app's backups of a server, inside its data folder
export function backupsFolder(serverName: string, os: HostOS = 'windows'): string {
  return ['pzm-backups', serverName].join(platformFacts(os).sep)
}

// What "give this server its own folder" copies for a server (paths inside the data folder).
// Only its own files: the folder is shared, everything else in it belongs to other servers
// (or to the game, when you play on this PC). mods\ is every local mod, servers need theirs
export function serverFiles(serverName: string, os: HostOS = 'windows'): string[] {
  const sep = platformFacts(os).sep
  // not "<name>_*": the copy of a server called Base is Base_copy, and its files start with Base_ too
  const own = ['.ini', '_SandboxVars.lua', '_spawnpoints.lua', '_spawnregions.lua'].map(end => `${serverName}${end}`)
  return [
    ...own.map(n => ['Server', n].join(sep)),
    ['Saves', 'Multiplayer', serverName].join(sep),
    ['db', `${serverName}.db`].join(sep),
    backupsFolder(serverName, os),
    'mods',
  ]
}
