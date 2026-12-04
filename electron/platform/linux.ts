// Linux: the server runs start-server.sh in the background, with what it prints going to a
// file and a named pipe as its console input. The app finds its process in /proc and stops it
// by PID, never by name. The text and parsing is in linuxCore.ts (tested there).

import { spawn, execFile } from 'child_process'
import { posix } from 'path'
import os from 'os'
import {
  existsSync, readFileSync, writeFileSync, openSync, closeSync, writeSync, readSync, fstatSync,
  statSync, lstatSync, mkdirSync, unlinkSync, chmodSync, truncateSync, readdirSync, realpathSync, constants as fsc,
} from 'fs'
import { readdir, readFile, stat } from 'fs/promises'
import {
  parseProcStat, parseCmdline, serverNameOf, pickServerPids, descendantsOf, patchVmMemory, childEnv, CLOSE_FDS_THEN_RUN,
  LIBS32, isElf32, outputFileName, lastLines, gameDataFolderFor,
} from './linuxCore'
import { libs32Advice, parseOsRelease } from '../../shared/platform'
import type { Platform, ServerLaunch } from './types'

// Linux paths, also when the tests run this on Windows
const { join } = posix

const PROC = '/proc'

function myUid(): number {
  return typeof process.getuid === 'function' ? process.getuid() : -1
}

// ── Finding and stopping the server ──────────────────────────────────────────

async function procRows(): Promise<Array<{ pid: number; ppid: number }>> {
  let names: string[]
  try { names = await readdir(PROC) } catch { return [] }
  const rows = await Promise.all(names.filter(n => /^\d+$/.test(n)).map(async n => {
    try {
      const st = parseProcStat(await readFile(join(PROC, n, 'stat'), 'utf-8'))
      return st ? { pid: st.pid, ppid: st.ppid } : null
    } catch { return null }
  }))
  return rows.filter((r): r is { pid: number; ppid: number } => !!r)
}

// Every game server process of this user with a -servername, by that name
async function findServerPids(): Promise<Map<string, number>> {
  const uid = myUid()
  let names: string[]
  try { names = await readdir(PROC) } catch { return new Map() }
  const found = await Promise.all(names.filter(n => /^\d+$/.test(n)).map(async n => {
    try {
      const dir = join(PROC, n)
      if (uid !== -1 && (await stat(dir)).uid !== uid) return null
      const name = serverNameOf(parseCmdline(await readFile(join(dir, 'cmdline'))))
      if (!name) return null
      const st = parseProcStat(await readFile(join(dir, 'stat'), 'utf-8'))
      if (!st || st.state === 'Z') return null
      return { pid: st.pid, name, startTime: st.startTime }
    } catch { return null }
  }))
  return pickServerPids(found.filter((f): f is { pid: number; name: string; startTime: number } => !!f))
}

// A process that has ended but whose parent hasn't collected it yet ("zombie") still answers
// signal 0, so /proc gets the last word
function isPidAlive(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(false)
  try {
    process.kill(pid, 0)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return Promise.resolve(false)
  }
  try {
    const st = parseProcStat(readFileSync(join(PROC, String(pid), 'stat'), 'utf-8'))
    return Promise.resolve(!!st && st.state !== 'Z' && st.state !== 'X')
  } catch {
    return Promise.resolve(true)
  }
}

// The process and everything under it, by PID (the process tree in /proc). Never the app
// itself, never PID 1
async function killTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return
  const tree = [...descendantsOf(pid, await procRows()), pid].filter(p => p > 1 && p !== process.pid)
  for (const p of tree) {
    try { process.kill(p, 'SIGKILL') } catch { /* gone already, or not ours */ }
  }
}

// ── The server's console input: a named pipe ─────────────────────────────────
// The server reads commands typed into its console from its input. It gets a named pipe for
// that, which the app can write "quit" into when RCON isn't answering, also after the app was
// closed and opened again. The pipe lives in the user's own runtime folder (only they can
// get in), so nobody else on the computer can type into the server's admin console

function runtimeDir(): string | null {
  const uid = myUid()
  const base = process.env.XDG_RUNTIME_DIR && existsSync(process.env.XDG_RUNTIME_DIR)
    ? join(process.env.XDG_RUNTIME_DIR, 'knox-launcher')
    : join(os.tmpdir(), `knox-launcher-${uid}`)
  try {
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const st = lstatSync(base)
    // a folder somebody else made (or a link) in a shared /tmp isn't safe to use
    if (!st.isDirectory() || st.isSymbolicLink() || (uid !== -1 && st.uid !== uid) || (st.mode & 0o077) !== 0) return null
    return base
  } catch {
    return null
  }
}

const consolePipe = (serverName: string) => {
  const dir = runtimeDir()
  return dir ? join(dir, `${serverName}.console`) : null
}

function makePipe(path: string): Promise<boolean> {
  try { if (existsSync(path)) unlinkSync(path) } catch { return Promise.resolve(false) }
  return new Promise(resolve => {
    execFile('mkfifo', ['-m', '600', path], { timeout: 5000 }, err => resolve(!err))
  })
}

async function sendConsoleCommand(serverName: string, text: string): Promise<boolean> {
  const path = consolePipe(serverName)
  if (!path) return false
  try {
    if (!lstatSync(path).isFIFO()) return false
    // non-blocking: with nobody reading (the server is gone) this fails instead of hanging
    const fd = openSync(path, fsc.O_WRONLY | fsc.O_NONBLOCK)
    try {
      writeSync(fd, `${text.replace(/[\r\n]+/g, ' ')}\n`)
    } finally {
      closeSync(fd)
    }
    return true
  } catch {
    return false
  }
}

// ── Starting it ──────────────────────────────────────────────────────────────

const outputFile = (serverDir: string, serverName: string) => join(serverDir, outputFileName(serverName))

// Files Steam ships as programs. A folder copied over from somewhere else can lose that
function makeRunnable(serverDir: string) {
  for (const rel of ['start-server.sh', 'ProjectZomboid64', join('jre64', 'bin', 'java')]) {
    const p = join(serverDir, rel)
    try {
      const st = statSync(p)
      if (st.isFile() && (st.mode & 0o100) === 0) chmodSync(p, st.mode | 0o755)
    } catch { /* not in this version of the server */ }
  }
}

function setMemory(serverDir: string, memoryMb: number, log: (line: string) => void) {
  const file = join(serverDir, 'ProjectZomboid64.json')
  try {
    const patched = patchVmMemory(readFileSync(file, 'utf-8'), memoryMb)
    if (!patched) throw new Error("it doesn't look like the game's own file")
    writeFileSync(file, patched, 'utf-8')
    log(`[Knox] Memory: ${memoryMb} MB`)
  } catch (e) {
    log(`[Knox] ⚠ Couldn't set the memory in ProjectZomboid64.json, the game's own setting is used: ${e instanceof Error ? e.message : String(e)}`)
  }
}

async function launchServer(o: ServerLaunch): Promise<void> {
  if (o.memoryMb) setMemory(o.serverDir, o.memoryMb, o.log)
  makeRunnable(o.serverDir)

  const pipe = consolePipe(o.serverName)
  const hasPipe = !!pipe && (await makePipe(pipe))
  if (!hasPipe) o.log("[Knox] ⚠ Couldn't make the server's console input, so if RCON stops answering the app can't type into it.")

  const out = outputFile(o.serverDir, o.serverName)
  writeFileSync(out, '')
  // appending, so the app can empty it while the server keeps writing (trimOutput)
  const outFd = openSync(out, 'a')
  // read and write: the server is a writer of its own pipe too, so it never sees the end of it
  const inFd = hasPipe ? openSync(pipe!, fsc.O_RDWR) : null
  try {
    // every argument goes to start-server.sh as it is, spaces and all ("$@" in
    // CLOSE_FDS_THEN_RUN, which first closes the app's files the server would inherit).
    // detached = its own session, so it keeps running when the app closes
    const child = spawn('bash', ['-c', CLOSE_FDS_THEN_RUN, 'knox-server', join(o.serverDir, 'start-server.sh'), '-servername', o.serverName, '-adminpassword', o.adminPassword, `-cachedir=${o.dataPath}`], {
      cwd: o.serverDir,
      env: childEnv(process.env),
      detached: true,
      stdio: [inFd ?? 'ignore', outFd, outFd],
    })
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', () => resolve())
      child.once('error', reject)
    })
    child.unref()
  } finally {
    closeSync(outFd)
    if (inFd !== null) closeSync(inFd)
  }
}

function lastOutput(serverName: string, serverDir: string): string[] {
  const file = outputFile(serverDir, serverName)
  try {
    const fd = openSync(file, 'r')
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, 64 * 1024)
      const buf = Buffer.alloc(length)
      readSync(fd, buf, 0, length, size - length)
      return lastLines(buf.toString('utf-8'), 15)
    } finally {
      closeSync(fd)
    }
  } catch {
    return []
  }
}

// The game's own log has the same lines, this file is only for what comes before it starts
// (and a crash), so it's emptied once it gets past a couple of MB
function trimOutput(serverName: string, serverDir: string) {
  const file = outputFile(serverDir, serverName)
  try { if (statSync(file).size > 2 * 1024 * 1024) truncateSync(file, 0) } catch { /* not there */ }
}

// ── Files ────────────────────────────────────────────────────────────────────

// find lists every file's size in its own process and the app adds them up as they come
function findSize(dir: string): Promise<number | null> {
  return new Promise((resolve) => {
    let total = 0
    let rest = ''
    let failed = false
    const proc = spawn('find', [dir, '-type', 'f', '-printf', '%s\\n'], { stdio: ['ignore', 'pipe', 'ignore'] })
    const timer = setTimeout(() => { failed = true; proc.kill('SIGKILL') }, 120000)
    proc.stdout.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString('latin1')).split('\n')
      rest = lines.pop() || ''
      for (const l of lines) total += Number(l) || 0
    })
    proc.on('error', () => { failed = true })
    proc.on('close', () => {
      clearTimeout(timer)
      total += Number(rest) || 0
      resolve(failed ? null : total)
    })
  })
}

// ── Steam ────────────────────────────────────────────────────────────────────

function readHead(path: string, bytes: number): Buffer | null {
  try {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.alloc(bytes)
      const n = readSync(fd, buf, 0, bytes, 0)
      return buf.subarray(0, n)
    } finally {
      closeSync(fd)
    }
  } catch {
    return null
  }
}

async function steamCmdMissing() {
  const distro = parseOsRelease((() => { try { return readFileSync('/etc/os-release', 'utf-8') } catch { return '' } })())
  if (process.arch !== 'x64') {
    return { message: "SteamCMD and the Project Zomboid server only run on 64-bit Intel and AMD processors, so they can't run on this one." }
  }
  const has = (paths: string[]) => paths.some(p => { const h = readHead(p, 5); return !!h && isElf32(h) })
  if (has(LIBS32.loader) && has(LIBS32.libgcc)) return null
  return libs32Advice(distro)
}

const home = () => process.env.HOME || os.homedir()

// Native Steam, the Flatpak and the Snap, most common first
function steamRootCandidates(): string[] {
  return [
    join(home(), '.steam', 'steam'),
    join(home(), '.local', 'share', 'Steam'),
    join(home(), '.steam', 'root'),
    join(home(), '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'),
    join(home(), 'snap', 'steam', 'common', '.local', 'share', 'Steam'),
  ]
}

async function steamRoots(): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  for (const dir of steamRootCandidates()) {
    try {
      if (!existsSync(join(dir, 'steamapps'))) continue
      const real = realpathSync(dir)
      if (seen.has(real)) continue
      seen.add(real)
      out.push(dir)
    } catch { /* not there */ }
  }
  return out
}

// Other drives: /mnt/<disk>, /media/<user>/<disk>, /run/media/<user>/<disk> (Steam Deck's SD
// card is /run/media/mmcblk0p1 or /run/media/deck/<name>)
function steamLibrarySpots(): string[] {
  const user = os.userInfo().username
  const spots = [...steamRootCandidates(), join(home(), 'SteamLibrary'), join(home(), 'Games', 'SteamLibrary')]
  for (const base of ['/mnt', '/media', join('/media', user), '/run/media', join('/run/media', user)]) {
    let children: string[] = []
    try { children = readdirSync(base) } catch { continue }
    for (const c of children) spots.push(join(base, c), join(base, c, 'SteamLibrary'), join(base, c, 'Steam'))
  }
  return [...new Set(spots)]
}

export const linuxPlatform: Platform = {
  os: 'linux',

  // every argument goes to the server as it is, so there's nothing that can't be in them
  launchProblem: ({ adminPassword, dataPath }) => (/\0/.test(adminPassword) || /\0/.test(dataPath) ? "The admin password or the data folder has a character that can't be used." : null),
  launchServer,
  findServerPids,
  isPidAlive,
  killTree,
  // no window of its own: it's in the background, and its output is in a file
  consoleWindowOf: async () => null,
  closeConsoleWindows: async () => undefined,
  sendConsoleCommand,
  lastOutput,
  trimOutput,
  outputHint: (serverName, serverDir) => `Everything it printed is in ${outputFile(serverDir, serverName)}.`,

  fastFolderSize: findSize,

  steamcmd: {
    exeName: 'steamcmd.sh',
    downloadUrl: 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz',
    archiveName: 'steamcmd_linux.tar.gz',
  },
  unpackSteamCmd: (archive, dir) => new Promise((resolve, reject) => {
    execFile('tar', ['-xzf', archive, '-C', dir], { timeout: 120000 }, (err) => (err ? reject(new Error(`tar couldn't unpack it (${err.message})`)) : resolve()))
  }),
  isSteamCmd: (p) => typeof p === 'string' && posix.isAbsolute(p) && posix.basename(p) === 'steamcmd.sh',
  // through bash, so it runs even when the script lost its "program" flag
  steamCmdCommand: (exe, args) => ({ command: 'bash', args: [exe, ...args], env: childEnv(process.env) }),
  steamCmdLogs: (dir) => [join(dir, 'logs', 'console_log.txt')],
  steamCmdMissing,
  steamRoots,
  steamLibrarySpots,
  gameDataFolder: (gameDir, library) => gameDataFolderFor({
    gameDir, library, home: home(),
    nativeGame: existsSync(join(gameDir, 'ProjectZomboid64')) || existsSync(join(gameDir, 'projectzomboid.sh')),
  }),
}
