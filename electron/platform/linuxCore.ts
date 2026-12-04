// The Linux side's text and parsing: /proc, the server's ProjectZomboid64.json, autostart
// entries, the AppImage update. No Electron and no file access in here, so the tests can
// check all of it on any PC. linux.ts does the reading and running.

import { posix } from 'path'

// ── Processes (/proc) ────────────────────────────────────────────────────────

export interface ProcStat {
  pid: number
  state: string
  ppid: number
  pgrp: number
  // clock ticks after boot, for "which one started first"
  startTime: number
}

// /proc/<pid>/stat: "1234 (name) S 1200 1200 ...". The name can have spaces and brackets
// in it, so everything is counted from the last ")"
export function parseProcStat(text: string): ProcStat | null {
  const close = text.lastIndexOf(')')
  const pid = parseInt(text, 10)
  if (close === -1 || !Number.isInteger(pid)) return null
  const f = text.slice(close + 2).trim().split(/\s+/)
  // f[0] is field 3 (state), so field n is f[n - 3]
  const num = (n: number) => Number(f[n - 3])
  if (f.length < 20 || !Number.isFinite(num(4))) return null
  return { pid, state: f[0], ppid: num(4), pgrp: num(5), startTime: num(22) }
}

// /proc/<pid>/cmdline: the arguments with a NUL after each
export function parseCmdline(raw: string | Buffer): string[] {
  const s = typeof raw === 'string' ? raw : raw.toString('utf-8')
  return s.split('\0').filter((a, i, all) => a !== '' || i < all.length - 1)
}

// What the game server's process is called: the launcher start-server.sh runs, or java
// itself in setups that start it directly. Never the shell running start-server.sh, which
// has the same -servername on its command line
export const SERVER_PROGRAMS = ['ProjectZomboid64', 'ProjectZomboid32', 'java']

export function serverNameOf(args: string[]): string | null {
  if (!args.length || !SERVER_PROGRAMS.includes(posix.basename(args[0]))) return null
  for (let i = 1; i < args.length; i++) {
    const a = args[i]
    if (/^-servername$/i.test(a)) return args[i + 1] || null
    const eq = a.match(/^-servername=(.+)$/i)
    if (eq) return eq[1]
  }
  return null
}

// With two copies of one server running, the one that started first got the ports
export function pickServerPids(procs: Array<{ pid: number; name: string; startTime: number }>): Map<string, number> {
  const best = new Map<string, { pid: number; startTime: number }>()
  for (const p of procs) {
    const had = best.get(p.name)
    if (!had || p.startTime < had.startTime) best.set(p.name, { pid: p.pid, startTime: p.startTime })
  }
  return new Map([...best].map(([name, p]) => [name, p.pid]))
}

// Every process a process started, and what those started, the deepest first (so nothing
// gets a new parent before it's stopped)
export function descendantsOf(pid: number, rows: Array<{ pid: number; ppid: number }>): number[] {
  const children = new Map<number, number[]>()
  for (const r of rows) {
    if (r.pid === r.ppid) continue
    children.set(r.ppid, [...(children.get(r.ppid) || []), r.pid])
  }
  const out: number[] = []
  const seen = new Set<number>([pid])
  const walk = (p: number) => {
    for (const c of children.get(p) || []) {
      if (seen.has(c)) continue
      seen.add(c)
      walk(c)
      out.push(c)
    }
  }
  walk(pid)
  return out
}

// ── The server's memory (ProjectZomboid64.json) ──────────────────────────────
// On Linux start-server.sh runs ProjectZomboid64, which starts java with the vmArgs in
// ProjectZomboid64.json. That's where the memory goes, the way the PZ wiki says to set it.
// The file is the game's own, so Steam puts its version back on an update and the app sets
// the memory again on the next start. Only -Xms and -Xmx change, the rest stays as it is.
// null when the file isn't what's expected (the game's own setting stays then)
export function patchVmMemory(json: string, memoryMb: number): string | null {
  if (!Number.isInteger(memoryMb) || memoryMb < 1024) return null
  let parsed: { vmArgs?: unknown }
  try { parsed = JSON.parse(json) } catch { return null }
  if (!parsed || !Array.isArray(parsed.vmArgs) || !parsed.vmArgs.every(a => typeof a === 'string')) return null
  if ((parsed.vmArgs as string[]).some(a => /^-Xmx\d+[mMgGkK]?$/.test(a))) {
    // in place, so the file looks the same apart from the numbers
    const out = json
      .replace(/"-Xms\d+[mMgGkK]?"/g, `"-Xms${memoryMb}m"`)
      .replace(/"-Xmx\d+[mMgGkK]?"/g, `"-Xmx${memoryMb}m"`)
    try { JSON.parse(out) } catch { return null }
    return out
  }
  const vmArgs = [...(parsed.vmArgs as string[]).filter(a => !/^-Xm[sx]/.test(a)), `-Xms${memoryMb}m`, `-Xmx${memoryMb}m`]
  return `${JSON.stringify({ ...parsed, vmArgs }, null, '\t')}\n`
}

// ── What the app's processes hand on ─────────────────────────────────────────
// Chromium keeps some of its files open without close-on-exec (app.asar, icudtl.dat, the V8
// snapshot, event fds), so a program the app starts gets them too. For the game server that
// would hold the AppImage's mount open for as long as the server runs (it often outlives the
// app), and it leaks the app's files into it. So the server is started through bash, which
// closes every descriptor above stderr and then runs start-server.sh with the arguments
// exactly as given ("$@": no shell parsing of them).
// Use: spawn('bash', ['-c', CLOSE_FDS_THEN_RUN, 'knox-server', '/path/start-server.sh', ...args])
export const CLOSE_FDS_THEN_RUN =
  'for fd in /proc/$$/fd/*; do n=${fd##*/}; if [ "$n" -gt 2 ] 2>/dev/null; then eval "exec $n<&-" 2>/dev/null; fi; done; exec bash "$@"'

// Inside an AppImage the app runs with the AppImage's own folders in LD_LIBRARY_PATH and
// friends. The game server and SteamCMD bring their own libraries and shouldn't pick up the
// app's, so those entries are taken out of what they get
export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env }
  const appDir = env.APPDIR
  if (appDir) {
    for (const key of ['LD_LIBRARY_PATH', 'LD_PRELOAD', 'PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR', 'PYTHONPATH', 'PERLLIB', 'QT_PLUGIN_PATH']) {
      const v = out[key]
      if (v === undefined) continue
      const kept = v.split(':').filter(p => p && p !== appDir && !p.startsWith(`${appDir}/`))
      if (kept.length) out[key] = kept.join(':')
      else delete out[key]
    }
    for (const key of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD']) delete out[key]
  }
  return out
}

// ── Start when you log in (XDG autostart) ────────────────────────────────────
// A .desktop file in ~/.config/autostart, which GNOME, KDE (Steam Deck's desktop mode too),
// Xfce, Cinnamon and the rest start at login

export const AUTOSTART_FILE = 'knox-launcher.desktop'

// One argument on a .desktop Exec line: quoted, with " ` $ \ escaped inside the quotes, %
// doubled (a single one is a field code), and then every \ doubled again because the whole
// value is a desktop-entry string first (the spec's two levels of escaping)
export function desktopExecArg(arg: string): string {
  const quoted = `"${arg.replace(/(["`$\\])/g, '\\$1')}"`
  return quoted.replace(/%/g, '%%').replace(/\\/g, '\\\\')
}

export function autostartEntry(exec: string, args: string[]): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Knox Launcher',
    'Comment=Host Project Zomboid servers',
    `Exec=${[exec, ...args].map(desktopExecArg).join(' ')}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n')
}

// The program an autostart entry starts (the first thing on its Exec line), to tell whether
// it's this copy of the app
export function autostartExec(entry: string): string | null {
  const line = entry.split(/\r?\n/).find(l => /^Exec=/.test(l))
  if (!line) return null
  // the string level first (\\ is one \), then the quoting
  const rest = line.slice(5).trim().replace(/\\\\/g, '\\')
  if (!rest.startsWith('"')) return rest.split(/\s+/)[0].replace(/%%/g, '%') || null
  let out = ''
  for (let i = 1; i < rest.length; i++) {
    const c = rest[i]
    if (c === '\\' && i + 1 < rest.length) { out += rest[++i]; continue }
    if (c === '"') return out.replace(/%%/g, '%')
    out += c
  }
  return null
}

// ── The AppImage update ──────────────────────────────────────────────────────

// An AppImage (type 2): a Linux program (ELF) with "AI" and 2 at byte 8
export function isAppImage(head: Uint8Array): boolean {
  return head.length >= 11 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46
    && head[8] === 0x41 && head[9] === 0x49 && head[10] === 0x02
}

// SHA256SUMS.txt from the release: "<64 hex>  <file name>" per line (sha256sum's own format,
// "*" before the name in binary mode)
export function parseChecksums(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/)
    if (m) out.set(m[2].trim(), m[1].toLowerCase())
  }
  return out
}

// ── SteamCMD's 32-bit libraries ──────────────────────────────────────────────

// Where each distro keeps the 32-bit loader and libgcc (Debian/Ubuntu multiarch and lib32,
// Fedora's /usr/lib, Arch's lib32). Each one found is checked to really be 32-bit: on Arch
// /usr/lib/libgcc_s.so.1 is the 64-bit one
export const LIBS32 = {
  loader: ['/lib/ld-linux.so.2', '/usr/lib/ld-linux.so.2', '/lib32/ld-linux.so.2', '/usr/lib32/ld-linux.so.2', '/lib/i386-linux-gnu/ld-linux.so.2', '/usr/lib/i386-linux-gnu/ld-linux.so.2'],
  libgcc: ['/lib32/libgcc_s.so.1', '/usr/lib32/libgcc_s.so.1', '/lib/i386-linux-gnu/libgcc_s.so.1', '/usr/lib/i386-linux-gnu/libgcc_s.so.1', '/lib/libgcc_s.so.1', '/usr/lib/libgcc_s.so.1'],
}

// ELF header byte 4: 1 = 32-bit, 2 = 64-bit
export function isElf32(head: Uint8Array): boolean {
  return head.length >= 5 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46 && head[4] === 1
}

// SteamCMD's own words for a missing library ("error while loading shared libraries", or the
// shell not finding linux32/steamcmd because its 32-bit loader isn't there)
export function looksLikeMissingLibs(output: string[]): boolean {
  return output.some(l => /error while loading shared libraries|linux32\/steamcmd: (No such file or directory|cannot execute)|ld-linux\.so\.2/i.test(l))
}

// ── The player's Zomboid folder ──────────────────────────────────────────────
// The game keeps it in ~/Zomboid, but Steam from Flatpak or Snap runs it with a home folder of
// its own, and the Windows game through Proton keeps it inside the Proton prefix. null =
// the usual ~/Zomboid
export function gameDataFolderFor(o: { gameDir: string; library: string; home: string; nativeGame: boolean }): string | null {
  const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir}/`)
  if (!o.nativeGame) return posix.join(o.library, 'steamapps', 'compatdata', '108600', 'pfx', 'drive_c', 'users', 'steamuser', 'Zomboid')
  const flatpak = posix.join(o.home, '.var', 'app', 'com.valvesoftware.Steam')
  if (under(o.gameDir, flatpak) || under(o.library, flatpak)) return posix.join(flatpak, 'Zomboid')
  const snap = posix.join(o.home, 'snap', 'steam')
  if (under(o.gameDir, snap) || under(o.library, snap)) return posix.join(snap, 'common', 'Zomboid')
  return null
}

// ── The server's output ──────────────────────────────────────────────────────

// What a Linux server prints goes in this file next to its install (the game's own log,
// server-console.txt, starts a bit later and misses errors from before java is up)
export const outputFileName = (serverName: string) => `_pzm_output_${serverName}.txt`

// The last few lines worth showing
export function lastLines(text: string, count: number): string[] {
  return text.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim()).slice(-count)
}
