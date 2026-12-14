import { ipcMain, app, dialog, shell, BrowserWindow } from 'electron'
import { join, dirname } from 'path'
import { createHash, randomUUID } from 'crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdirSync, renameSync } from 'fs'
import { readdir, readFile, stat } from 'fs/promises'
import { steamLibraries, installedBuild, cachedBranches } from './steamcmd'
import { learnedBuilds } from './gameBuilds'
import { parseAppManifest, versionOf, shortVersion, type ClientGame } from '../../shared/gameVersion'
import { scanModFolders, PZ_APP_ID } from './modManager'
import { getProfile, getServerName, type ServerProfile } from './profileManager'
import { resolveDataPath } from './serverManager'
import { loadSettings, saveSettings } from './appSettings'
import { platform, facts } from '../platform'
import { enabledIds, orderModIds, orderedModMaps } from '../../shared/modCore'
import { parseIni, parseSandbox, deepMerge, type SettingsTree } from '../../shared/gameConfig'
import { steamImageUrl } from '../../shared/workshopItem'
import {
  PACK_FORMAT, PACK_VERSION, PACK_MAX_BYTES, validatePack, cleanHostSettings, checkPack, modFingerprint, launchUrl, isSafeRelPath, accountProblem, parseJoinAddress, publicIni,
  packGameErrors, type ServerPack, type PackLocalMod, type PackHost, type ClientState, type PackGame,
} from '../../shared/serverPack'

// ---------------------------------------------------------------------------
// Play mode: the player's side. Find the game, compare the player's mods with a
// host's server pack, copy the host's fix mods in, and launch the game.
// ---------------------------------------------------------------------------

// ProjectZomboid64.exe on Windows; the Linux game, or the Windows one through Proton, on Linux
const GAME_EXE = facts.gameMarkers[0]
const isGameDir = (dir: string) => facts.gameMarkers.some(m => existsSync(join(dir, m)))

// the game found last, for where its Zomboid folder is (see playerDataDir)
let lastGame: { gameDir: string; library: string } | null = null

// Where Project Zomboid (the game, not the server) is installed. The user's pick
// wins, then Steam's own library list, which covers every drive Steam uses
export async function findGame(): Promise<{ gameDir: string; library: string } | null> {
  lastGame = await lookForGame()
  return lastGame
}

async function lookForGame(): Promise<{ gameDir: string; library: string } | null> {
  const picked = loadSettings().gameDir
  if (picked && isGameDir(picked)) return { gameDir: picked, library: libraryOf(picked) }
  for (const lib of await steamLibraries()) {
    const dir = join(lib, 'steamapps', 'common', 'ProjectZomboid')
    if (isGameDir(dir)) return { gameDir: dir, library: lib }
  }
  return null
}

// <library>\steamapps\common\ProjectZomboid -> <library>
function libraryOf(gameDir: string): string {
  return dirname(dirname(dirname(gameDir)))
}

// "Find it" button: Steam's list missed it (moved library, Steam not set up yet), so look
// in the usual Steam folders on each drive. Only these folders, not a whole-disk search
export function searchDrives(): string[] {
  const found: string[] = []
  for (const spot of platform.steamLibrarySpots()) {
    const dir = join(spot, 'steamapps', 'common', 'ProjectZomboid')
    if (isGameDir(dir) && !found.includes(dir)) found.push(dir)
  }
  return found
}

// The player's Zomboid folder (saves, settings, local mods). The one picked in settings, or
// where the game found last keeps it (Flatpak Steam and Proton have their own, see platform)
export function playerDataDir(): string {
  const picked = loadSettings().clientDataDir
  if (picked) return resolveDataPath(picked)
  return (lastGame && platform.gameDataFolder(lastGame.gameDir, lastGame.library)) || resolveDataPath()
}
const clientDataDir = playerDataDir

function workshopDir(library: string): string {
  return join(library, 'steamapps', 'workshop', 'content', PZ_APP_ID)
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

// All files under a folder, paths relative to it with forward slashes
function listFiles(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base))
    else if (name !== '.gitkeep') out.push(p.slice(base.length + 1).replace(/\\/g, '/'))
  }
  return out
}

async function listFilesAsync(dir: string, base = dir): Promise<string[]> {
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...await listFilesAsync(p, base))
    else if (e.name !== '.gitkeep') out.push(p.slice(base.length + 1).replace(/\\/g, '/'))
  }
  return out
}

async function folderFingerprint(dir: string): Promise<string> {
  const files = await listFilesAsync(dir)
  return modFingerprint(await Promise.all(files.map(async path => ({ path, sha256: sha256(await readFile(join(dir, path))) }))))
}

// folders: the fix mods the player's server packs care about. Only those get read and
// hashed: lots of players keep gigabytes of their own mods in Zomboid\mods, and hashing
// all of that (without stopping the rest of the app) on every visit to Play was the slow part
export async function clientState(folders: string[] = []): Promise<ClientState & { gameDir?: string; dataDir: string }> {
  const game = await findGame()
  const dataDir = clientDataDir()
  const modsDir = join(dataDir, 'mods')
  const localMods: Record<string, string> = {}
  await Promise.all([...new Set(folders.map(f => f.toLowerCase()))].map(async name => {
    const p = join(modsDir, name)
    try { if ((await stat(p)).isDirectory()) localMods[name] = await folderFingerprint(p) } catch { /* not there or unreadable */ }
  }))
  let workshopDownloaded: string[] = []
  if (game) {
    try { workshopDownloaded = readdirSync(workshopDir(game.library)).filter(n => /^\d+$/.test(n)) } catch { /* nothing downloaded */ }
  }
  return { gameFound: !!game, gameDir: game?.gameDir, dataDir, workshopDownloaded, localMods }
}

// ── Host side: build a pack from a server profile ─────────────────────────────

// What someone needs to host a copy: the settings as the server actually runs them (the
// game's files, with the app's settings on top, same as at start), minus private bits
function hostSection(profile: ServerProfile): PackHost {
  const serverDir = join(resolveDataPath(profile.worldSavePath), 'Server')
  const name = getServerName(profile)
  const read = (file: string) => (existsSync(file) ? readFileSync(file, 'utf-8') : '')
  const ini = { ...parseIni(read(join(serverDir, `${name}.ini`))).values, ...profile.iniSettings }
  const { VERSION, Version, ...sandbox } = deepMerge(
    parseSandbox(read(join(serverDir, `${name}_SandboxVars.lua`))).values,
    (profile.sandboxSettings || {}) as SettingsTree,
  )
  return {
    mods: profile.mods.map(m => ({ workshopId: m.workshopId, modId: m.workshopId ? m.modId : enabledIds(m).join(';'), name: m.name, thumbnailUrl: m.thumbnailUrl })),
    mapOrder: profile.mapOrder,
    baseMap: typeof profile.iniSettings?.Map === 'string' ? profile.iniSettings.Map : undefined,
    maxPlayers: profile.maxPlayers,
    memory: profile.memory,
    ini: publicIni(ini),
    sandbox,
  }
}

// The Steam branch and version the host's server runs, so players can check theirs matches
function hostGame(profile: ServerProfile): PackGame | undefined {
  const inst = installedBuild(profile.serverInstallPath)
  if (!inst.buildId) return undefined
  const version = shortVersion(versionOf(inst.buildId, { learned: learnedBuilds(), branches: cachedBranches() }))
  const game: PackGame = { branch: inst.branch, buildId: inst.buildId, version }
  // only what passes the same check a player's app does on the pack
  return packGameErrors(game).length ? { branch: inst.branch } : game
}

// The player's game: which build and Steam branch Steam installed (appmanifest_108600.acf)
export async function clientGame(): Promise<ClientGame | null> {
  const game = await findGame()
  if (!game) return null
  try {
    return parseAppManifest(readFileSync(join(game.library, 'steamapps', `appmanifest_${PZ_APP_ID}.acf`), 'utf-8'))
  } catch {
    return null
  }
}

export async function buildPack(profileId: string, opts: { address?: string; includePassword?: boolean; includeSettings?: boolean }): Promise<ServerPack> {
  const profile = getProfile(profileId)
  if (!profile) throw new Error('That server profile no longer exists.')
  // a playit address comes with its own port, which isn't the server's port
  const joinAt = parseJoinAddress(opts.address, profile.port)
  if (joinAt.error) throw new Error(joinAt.error)
  const dataMods = join(resolveDataPath(profile.worldSavePath), 'mods')
  const folders = await scanModFolders(dataMods)

  const localMods: PackLocalMod[] = []
  for (const m of profile.mods.filter(m => !m.workshopId)) {
    for (const id of enabledIds(m)) {
      const hit = folders.find(f => f.info.id === id)
      if (!hit) throw new Error(`The fix mod "${m.name}" isn't in ${dataMods}, so it can't go in the pack.`)
      if (localMods.some(l => l.folder === hit.folder)) continue
      const dir = join(dataMods, hit.folder)
      const files = listFiles(dir).map(path => {
        const buf = readFileSync(join(dir, path))
        return { path, sha256: sha256(buf), data: buf.toString('base64') }
      })
      localMods.push({ id, name: m.name, folder: hit.folder, files })
      // base64 is a third bigger, and the pack has to stay under PACK_MAX_BYTES to open
      const total = localMods.reduce((n, l) => n + l.files.reduce((s, f) => s + f.data.length, 0), 0)
      if (total > PACK_MAX_BYTES * 0.9) {
        throw new Error(`The fix mods are too big for a server pack (${Math.round(total / 1024 / 1024)} MB, the limit is ${PACK_MAX_BYTES / 1024 / 1024} MB). "${m.name}" is probably a whole mod: put it on the Workshop instead (Mods tab → Put on Workshop).`)
      }
    }
  }

  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    createdAt: new Date().toISOString(),
    server: {
      name: profile.name,
      address: joinAt.address,
      port: joinAt.port,
      password: opts.includePassword && profile.serverPassword ? profile.serverPassword : undefined,
      build: profile.buildVersion === 'b41' ? 'b41' : 'b42',
      game: hostGame(profile),
    },
    workshopItems: profile.mods.filter(m => m.workshopId).map(m => ({ workshopId: m.workshopId, name: m.name })),
    mods: orderModIds(profile.mods).order,
    maps: orderedModMaps(profile.mods, profile.mapOrder),
    localMods,
    host: opts.includeSettings ? hostSection(profile) : undefined,
  }
}

// ── Player side: saved servers ────────────────────────────────────────────────

// account = the name the player picked for this server. PZ makes the account the first
// time someone logs in with a new name, but its login box never says so
interface SavedServer { id: string; addedAt: string; pack: ServerPack; account?: { username: string; password: string } }

function savedPath(): string {
  return join(app.getPath('userData'), 'play-servers.json')
}

function loadSaved(): SavedServer[] {
  try { return JSON.parse(readFileSync(savedPath(), 'utf-8')) } catch { return [] }
}

function storeSaved(list: SavedServer[]) {
  mkdirSync(dirname(savedPath()), { recursive: true })
  writeFileSync(savedPath(), JSON.stringify(list, null, 2), 'utf-8')
}

// forHosting: also check the settings for hosting a copy, and leave out any that aren't safe
// to write into this PC's server files (droppedSettings says which)
export function readPackFile(path: string, forHosting = false): ServerPack & { droppedSettings?: string[] } {
  if (statSync(path).size > PACK_MAX_BYTES) throw new Error("That file is too big to be a server pack.")
  let raw: unknown
  try { raw = JSON.parse(readFileSync(path, 'utf-8')) } catch { throw new Error("That file isn't a server pack.") }
  const errors = validatePack(raw, forHosting)
  if (errors.length) throw new Error(errors.join(' '))
  const pack = raw as ServerPack
  if (!forHosting || !pack.host) return pack
  const { ini, sandbox, dropped } = cleanHostSettings(pack.host)
  // pictures only from Steam's own image servers (anything else could watch who opens the list)
  const mods = pack.host.mods.map(m => ({ ...m, thumbnailUrl: steamImageUrl(m.thumbnailUrl) }))
  return { ...pack, host: { ...pack.host, mods, ini, sandbox }, droppedSettings: dropped }
}

// Same server again (same name + address + port) replaces the old copy, so a newer
// pack from the host just updates it
function addSaved(pack: ServerPack): SavedServer {
  const list = loadSaved()
  const same = (s: SavedServer) => s.pack.server.name === pack.server.name && s.pack.server.address === pack.server.address && s.pack.server.port === pack.server.port
  const existing = list.find(same)
  const entry: SavedServer = { id: existing?.id || randomUUID(), addedAt: new Date().toISOString(), pack, account: existing?.account }
  storeSaved([entry, ...list.filter(s => !same(s))])
  return entry
}

// Copy the host's fix mods into <Zomboid>\mods. Anything already there under the same
// folder name gets moved aside (not deleted) first, in case it was the player's own
export async function installFixes(id: string): Promise<{ installed: string[]; backedUp: string[] }> {
  const saved = loadSaved().find(s => s.id === id)
  if (!saved) throw new Error('That server is no longer in your list.')
  return installPackFixes(saved.pack, clientDataDir())
}

// dataDir: the Zomboid folder the mods go into (the player's, or the host's for a copy of the server)
export async function installPackFixes(pack: ServerPack, dataDir: string): Promise<{ installed: string[]; backedUp: string[] }> {
  const errors = validatePack(pack)
  if (errors.length) throw new Error(errors.join(' '))

  const modsDir = join(dataDir, 'mods')
  const have: Record<string, string> = {}
  for (const m of pack.localMods) {
    const p = join(modsDir, m.folder)
    if (existsSync(p) && statSync(p).isDirectory()) have[m.folder.toLowerCase()] = await folderFingerprint(p)
  }
  const check = checkPack(pack, { gameFound: true, workshopDownloaded: [], localMods: have })
  const backupRoot = join(dataDir, 'pzm-mod-backups')
  mkdirSync(modsDir, { recursive: true })
  const installed: string[] = []
  const backedUp: string[] = []

  for (const mod of pack.localMods) {
    if (check.localMods.find(m => m.folder === mod.folder)?.status === 'ok') continue
    // decode and check every file before touching anything on disk
    const files = mod.files.map(f => {
      if (!isSafeRelPath(f.path)) throw new Error(`"${mod.name}" has a file that isn't allowed.`)
      const buf = Buffer.from(f.data, 'base64')
      if (sha256(buf) !== f.sha256) throw new Error(`"${mod.name}" is damaged in this pack (a file doesn't match). Ask the host for a new pack.`)
      return { path: f.path, buf }
    })
    const target = join(modsDir, mod.folder)
    if (existsSync(target)) {
      mkdirSync(backupRoot, { recursive: true })
      const aside = join(backupRoot, `${mod.folder}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
      renameSync(target, aside)
      backedUp.push(aside)
    }
    for (const f of files) {
      const dest = join(target, ...f.path.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, f.buf)
    }
    // B42 wants a common folder even when it's empty
    mkdirSync(join(target, 'common'), { recursive: true })
    installed.push(mod.name)
  }
  return { installed, backedUp }
}

export function setupClientHandlers(mainWindow: BrowserWindow | null) {
  const wrap = <A extends unknown[], R>(fn: (...args: A) => Promise<R> | R) => async (_e: unknown, ...args: A) => {
    try { return { success: true, ...(await fn(...args)) } } catch (e) {
      return { success: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  ipcMain.handle('client:state', wrap(async () => clientState()))
  ipcMain.handle('client:searchDrives', wrap(() => ({ found: searchDrives() })))

  // the player picked the game folder themselves (or a "Find it" result)
  ipcMain.handle('client:useGameDir', wrap((dir: string) => {
    const gameDir = isGameDir(dir) ? dir : join(dir, 'steamapps', 'common', 'ProjectZomboid')
    if (!isGameDir(gameDir)) throw new Error(`Project Zomboid isn't in that folder (looked for ${GAME_EXE}).`)
    saveSettings({ gameDir })
    return { gameDir }
  }))

  ipcMain.handle('client:listServers', wrap(async () => {
    const saved = loadSaved()
    const state = await clientState(saved.flatMap(s => s.pack.localMods.map(m => m.folder)))
    return { servers: saved.map(s => ({ ...s, check: checkPack(s.pack, state) })), gameDir: state.gameDir, game: await clientGame() }
  }))

  ipcMain.handle('client:openPack', wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open a server pack',
      filters: [{ name: 'Server pack', extensions: ['pzpack'] }, { name: 'All files', extensions: ['*'] }],
      properties: ['openFile'],
    })
    if (res.canceled || !res.filePaths[0]) return { cancelled: true }
    return { saved: addSaved(readPackFile(res.filePaths[0])) }
  }))

  ipcMain.handle('client:setAccount', wrap((id: string, account: { username: string; password: string }) => {
    const problem = accountProblem(account)
    if (problem) throw new Error(problem)
    const list = loadSaved()
    const s = list.find(x => x.id === id)
    if (!s) throw new Error('That server is no longer in your list.')
    s.account = { username: account.username.trim(), password: account.password }
    storeSaved(list)
    return {}
  }))

  ipcMain.handle('client:removeServer', wrap((id: string) => {
    storeSaved(loadSaved().filter(s => s.id !== id))
    return {}
  }))

  ipcMain.handle('client:installFixes', wrap((id: string) => installFixes(id)))

  ipcMain.handle('client:launch', wrap(async (id?: string, join?: boolean) => {
    const pack = id ? loadSaved().find(s => s.id === id)?.pack : undefined
    await shell.openExternal(launchUrl(join && pack ? pack.server : undefined))
    return {}
  }))

  // host side: make a copy of someone's server from their pack. The pack stays on disk
  // and only its settings go to the window (the fix mods inside can be big)
  ipcMain.handle('client:openPackForHost', wrap(async () => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: 'Open a server pack',
      filters: [{ name: 'Server pack', extensions: ['pzpack'] }, { name: 'All files', extensions: ['*'] }],
      properties: ['openFile'],
    })
    if (res.canceled || !res.filePaths[0]) return { cancelled: true }
    const { droppedSettings, ...pack } = readPackFile(res.filePaths[0], true)
    return { path: res.filePaths[0], pack: { ...pack, localMods: pack.localMods.map(m => ({ ...m, files: [] })) }, droppedSettings: droppedSettings || [] }
  }))

  ipcMain.handle('client:installPackFixes', wrap(async (path: string, worldSavePath?: string) => {
    return installPackFixes(readPackFile(path, true), resolveDataPath(worldSavePath))
  }))

  ipcMain.handle('client:exportPack', wrap(async (profileId: string, opts: { address?: string; includePassword?: boolean; includeSettings?: boolean }) => {
    const pack = await buildPack(profileId, opts)
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Save server pack',
      defaultPath: `${pack.server.name.replace(/[^\w-]+/g, '_')}.pzpack`,
      filters: [{ name: 'Server pack', extensions: ['pzpack'] }],
    })
    if (res.canceled || !res.filePath) return { cancelled: true }
    writeFileSync(res.filePath, JSON.stringify(pack), 'utf-8')
    return { path: res.filePath, fixMods: pack.localMods.length, workshopItems: pack.workshopItems.length }
  }))
}
