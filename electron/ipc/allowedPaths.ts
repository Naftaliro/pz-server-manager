// Where the window's generic file and folder handlers (fs:readFile, fs:writeFile,
// shell:openPath, the world and config writers) are allowed to go. The window only ever needs
// the app's own folders, so a bug that let a web page script into it still couldn't read or
// replace anything else on the PC, or start a program.
//
// Every check takes the OS it's for (the one the app runs on unless a test says otherwise):
// Windows paths are C:\..., not case sensitive, and network paths look like \\server\share;
// Linux paths start with /, ~ is the home folder, and case matters

import { win32, posix } from 'path'
import { existsSync, realpathSync, statSync } from 'fs'
import { HOST_OS, type HostOS } from '../platform'

const pathOf = (os: HostOS) => (os === 'windows' ? win32 : posix)
const key = (p: string, os: HostOS) => (os === 'windows' ? p.toLowerCase() : p)

// %USERPROFILE%, %APPDATA% and the like
export function expandEnvVars(p: string, env: NodeJS.ProcessEnv = process.env): string {
  return p.replace(/%([^%]+)%/g, (_, name) => env[name] || `%${name}%`)
}

// A full, tidied-up path, or null for anything that isn't a plain local path.
// Windows: relative paths, \\server\share (just looking at one sends the PC's login to that
// server), \\?\ device paths, and paths with characters Windows doesn't allow.
// Linux: relative paths and NUL; ~ and %HOME% are the home folder
export function localPath(p: unknown, env?: NodeJS.ProcessEnv, os: HostOS = HOST_OS): string | null {
  if (typeof p !== 'string' || !p || p.length > 1024) return null
  if (os === 'linux') {
    const e = env || process.env
    const home = e.HOME || ''
    let expanded = p.replace(/^~(?=$|\/)/, home).replace(/%(HOME|USERPROFILE)%/g, home)
    expanded = expandEnvVars(expanded, e)
    if (/\0/.test(expanded) || /%[^%]+%/.test(expanded) || !expanded.startsWith('/')) return null
    return posix.resolve(expanded)
  }
  const expanded = expandEnvVars(p, env)
  if (/[\0<>"|?*]/.test(expanded) || /%[^%]+%/.test(expanded)) return null
  if (!/^[A-Za-z]:[\\/]/.test(expanded)) return null
  // C:\a\b.txt:stream would be the file's hidden data, not the file
  if (expanded.indexOf(':', 2) !== -1) return null
  return win32.resolve(expanded)
}

export function isInside(child: string, root: string, os: HostOS = HOST_OS): boolean {
  const path = pathOf(os)
  const c = key(path.resolve(child), os)
  const r = key(path.resolve(root), os).replace(os === 'windows' ? /\\+$/ : /\/+$/, '')
  return c === r || c.startsWith(`${r}${path.sep}`) || (os === 'linux' && r === '')
}

// The real place a path ends up after links and junctions, for a file that might not be
// there yet too (the nearest folder that is gets followed)
export function realPath(p: string, os: HostOS = HOST_OS): string {
  const path = pathOf(os)
  let existing = p
  const rest: string[] = []
  while (!existsSync(existing)) {
    const up = path.dirname(existing)
    if (up === existing) return p
    rest.unshift(path.basename(existing))
    existing = up
  }
  return path.join(realpathSync.native(existing), ...rest)
}

// Inside one of the roots, as written and after following links (a junction inside the
// Server folder pointing at C:\Windows doesn't count as inside)
export function insideRoots(p: string, roots: string[], os: HostOS = HOST_OS): boolean {
  const ok = roots.filter(r => isInside(p, r, os))
  if (ok.length === 0) return false
  const real = realPath(p, os)
  return ok.some(r => isInside(real, realPath(r, os), os))
}

// The settings files the editors open: <name>.ini, <name>_SandboxVars.lua and the like
export const CONFIG_FILE_TYPES = ['.ini', '.lua', '.txt']

// How a picked file is remembered (see allowedFile)
export const pickedKey = (p: string, os: HostOS = HOST_OS) => key(p, os)

/**
 * Can the window read or write this file? Yes for the config file types inside one of the
 * roots (every server's Zomboid\Server folder), and for files the user picked themselves in
 * an Open or Save dialog. Returns the path to use, or null.
 */
export function allowedFile(p: unknown, roots: string[], picked: Set<string>, os: HostOS = HOST_OS): string | null {
  const path = localPath(p, undefined, os)
  if (!path) return null
  if (picked.has(key(path, os))) return path
  if (!CONFIG_FILE_TYPES.includes(pathOf(os).extname(path).toLowerCase())) return null
  return insideRoots(path, roots, os) ? path : null
}

// Can the window open this in Explorer? Only folders (never a program or a document that
// would start one), and only the app's own
export function allowedFolder(p: unknown, roots: string[], os: HostOS = HOST_OS): string | null {
  const path = localPath(p, undefined, os)
  if (!path || !insideRoots(path, roots, os)) return null
  try { return statSync(path).isDirectory() ? path : null } catch { return null }
}

// The folder name the game gives a server (getServerName): letters, digits, _ and -
export function isServerName(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(name)
}

// ── Folders SteamCMD may install the game server into ───────────────────────

// Folders the user picked in a folder dialog this session (and anything inside them)
const pickedFolders = new Set<string>()
export function rememberPickedFolder(p: string | null | undefined, os: HostOS = HOST_OS) {
  const full = localPath(p, undefined, os)
  if (full) pickedFolders.add(key(full, os))
}
export function insidePickedFolder(p: string, os: HostOS = HOST_OS): boolean {
  return [...pickedFolders].some(root => isInside(p, root, os))
}

// Linux folders that belong to the system, and the user's own folders where what lands gets
// run: autostart (at login) and the app menu's entries
const LINUX_SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/libx32', '/proc', '/root', '/run', '/sbin', '/sys', '/usr']

/**
 * Why SteamCMD shouldn't put the game server's files (.bat and .sh files included) in this
 * folder, whoever asks: not a network path, not a whole drive, not the system's own folders,
 * not a folder where the system would run what lands there (Windows' Startup and Start Menu,
 * Linux's autostart and app menu), not the home folder itself
 */
export function installDirProblem(dir: unknown, env: NodeJS.ProcessEnv = process.env, os: HostOS = HOST_OS): string | null {
  const bad = `"${String(dir)}" isn't a folder the game server can go in.`
  if (os === 'linux') {
    if (typeof dir !== 'string') return bad
    const full = localPath(dir, env, os)
    if (!full || full === '/') return bad
    const home = env.HOME ? posix.resolve(env.HOME) : null
    const configHome = env.XDG_CONFIG_HOME || (home ? posix.join(home, '.config') : null)
    const dataHome = env.XDG_DATA_HOME || (home ? posix.join(home, '.local', 'share') : null)
    const off = [
      ...LINUX_SYSTEM,
      ...(configHome ? [posix.join(configHome, 'autostart'), posix.join(configHome, 'systemd')] : []),
      ...(dataHome ? [posix.join(dataHome, 'applications')] : []),
    ]
    // a whole drive (/mnt/disk, /media/me/disk) is fine on Linux, a folder in it is the usual
    // Steam library place, but not the folders the drives hang off
    if (['/mnt', '/media', '/run/media', '/home'].includes(full)) return bad
    // removable drives are under /run/media, which is fine (Steam Deck's SD card is there)
    if (off.some(root => isInside(full, root, os)) && !isInside(full, '/run/media', os)) return bad
    if (home && full === home) return bad
    return null
  }
  if (typeof dir !== 'string' || /^[\\/]{2}/.test(dir.trim())) return bad
  const full = localPath(dir, env, os)
  if (!full || /^[A-Za-z]:\\?$/.test(full)) return bad
  const off = [
    env.SystemRoot || env.windir || 'C:\\Windows',
    ...[env.APPDATA, env.ProgramData].filter((d): d is string => !!d).map(d => win32.join(d, 'Microsoft', 'Windows', 'Start Menu')),
  ]
  if (off.some(root => isInside(full, root, os))) return bad
  if (env.USERPROFILE && win32.resolve(full).toLowerCase() === win32.resolve(env.USERPROFILE).toLowerCase()) return bad
  return null
}
