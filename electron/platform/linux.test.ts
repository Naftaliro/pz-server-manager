// The Linux side with a pretend /proc, file system and child_process, so it runs on any PC.
// What it can't show (a real server starting, a real pipe) is in the Linux test checklist.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'

const fake = vi.hoisted(() => ({
  files: new Map<string, string | Buffer>(),
  uids: new Map<string, number>(),
  modes: new Map<string, number>(),
  fifos: new Set<string>(),
  spawned: [] as Array<{ command: string; args: string[]; options: Record<string, unknown> }>,
  execed: [] as Array<{ command: string; args: string[] }>,
  written: [] as Array<{ fd: number; text: string }>,
  opened: [] as Array<{ path: string; flags: unknown }>,
  chmods: [] as Array<{ path: string; mode: number }>,
  // who owns the app's runtime folder
  dirUid: 1000,
}))

const enoent = (p: string) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })
const read = (p: string) => {
  const v = fake.files.get(p)
  if (v === undefined) throw enoent(p)
  return v
}
const children = (dir: string) => [...new Set([...fake.files.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1).split('/')[0]))]

vi.mock('fs', () => {
  let nextFd = 10
  const fds = new Map<number, string>()
  const fs = {
    existsSync: (p: string) => fake.files.has(p) || fake.fifos.has(p) || children(p).length > 0,
    readFileSync: (p: string, enc?: string) => { const v = read(p); return enc ? v.toString() : Buffer.from(v) },
    writeFileSync: (p: string, data: string) => { fake.files.set(p, data) },
    openSync: (p: string, flags: unknown) => {
      fake.opened.push({ path: p, flags })
      if (!fake.files.has(p) && !fake.fifos.has(p) && flags === 'r') throw enoent(p)
      const fd = nextFd++
      fds.set(fd, p)
      return fd
    },
    closeSync: () => undefined,
    writeSync: (fd: number, text: string) => { fake.written.push({ fd, text }); return text.length },
    readSync: (fd: number, buf: Buffer, off: number, len: number, pos: number) => {
      const data = Buffer.from(read(fds.get(fd)!))
      return data.copy(buf, off, pos, pos + len)
    },
    fstatSync: (fd: number) => ({ size: Buffer.from(read(fds.get(fd)!)).length }),
    statSync: (p: string) => ({ isFile: () => fake.files.has(p), size: Buffer.from(read(p)).length, mode: fake.modes.get(p) ?? 0o644 }),
    lstatSync: (p: string) => {
      if (fake.fifos.has(p)) return { isFIFO: () => true, isDirectory: () => false, isSymbolicLink: () => false }
      if (children(p).length || p.endsWith('knox-launcher')) return { isFIFO: () => false, isDirectory: () => true, isSymbolicLink: () => false, uid: fake.dirUid, mode: 0o40700 }
      throw enoent(p)
    },
    mkdirSync: () => undefined,
    unlinkSync: (p: string) => { fake.fifos.delete(p); fake.files.delete(p) },
    chmodSync: (p: string, mode: number) => { fake.chmods.push({ path: p, mode }) },
    truncateSync: (p: string) => { fake.files.set(p, '') },
    readdirSync: (p: string) => { const c = children(p); if (!c.length) throw enoent(p); return c },
    realpathSync: (p: string) => p,
    constants: { O_WRONLY: 1, O_RDWR: 2, O_NONBLOCK: 2048 },
  }
  return { ...fs, default: fs }
})

vi.mock('fs/promises', () => {
  const fsp = {
    readdir: async (p: string) => children(p),
    readFile: async (p: string, enc?: string) => { const v = read(p); return enc ? v.toString() : Buffer.from(v) },
    stat: async (p: string) => ({ uid: fake.uids.get(p) ?? 1000 }),
  }
  return { ...fsp, default: fsp }
})

vi.mock('child_process', () => {
  const cp = {
    spawn: (command: string, args: string[], options: Record<string, unknown>) => {
      fake.spawned.push({ command, args, options })
      const child = Object.assign(new EventEmitter(), { unref: () => undefined, pid: 5000 })
      setTimeout(() => child.emit('spawn'), 0)
      return child
    },
    execFile: (command: string, args: string[], _opts: unknown, cb: (err: Error | null) => void) => {
      fake.execed.push({ command, args })
      if (command === 'mkfifo') fake.fifos.add(args[args.length - 1])
      cb(null)
    },
  }
  return { ...cp, default: cp }
})

const { linuxPlatform: linux } = await import('./linux')
const { CLOSE_FDS_THEN_RUN } = await import('./linuxCore')

const stat = (pid: number, state: string, ppid: number, start: number) =>
  `${pid} (x) ${state} ${ppid} ${pid} ${pid} 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${start} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0`
function proc(pid: number, args: string[], o: { ppid?: number; start?: number; state?: string; uid?: number } = {}) {
  fake.files.set(`/proc/${pid}/cmdline`, `${args.join('\0')}\0`)
  fake.files.set(`/proc/${pid}/stat`, stat(pid, o.state || 'S', o.ppid ?? 1, o.start ?? pid))
  if (o.uid !== undefined) fake.uids.set(`/proc/${pid}`, o.uid)
}

const realGetuid = process.getuid
beforeEach(() => {
  for (const v of Object.values(fake)) (v as { clear?: () => void; length?: number }).clear?.()
  fake.spawned.length = 0
  fake.execed.length = 0
  fake.written.length = 0
  fake.opened.length = 0
  fake.chmods.length = 0
  fake.dirUid = 1000
  process.getuid = () => 1000
  process.env.XDG_RUNTIME_DIR = '/run/user/1000'
  fake.files.set('/run/user/1000/.keep', '')
})
afterEach(() => {
  process.getuid = realGetuid
  delete process.env.XDG_RUNTIME_DIR
  vi.restoreAllMocks()
})

describe('finding the server', () => {
  it("finds this user's game servers by -servername, not the shell or anyone else's", async () => {
    proc(100, ['bash', '/srv/pz/start-server.sh', '-servername', 'Friday'])
    proc(101, ['./ProjectZomboid64', '-servername', 'Friday', '-adminpassword', 'pw'], { ppid: 100, start: 500 })
    proc(102, ['./ProjectZomboid64', '-servername', 'Other'], { uid: 1001 })
    proc(103, ['/srv/pz/jre64/bin/java', '-servername', 'Dead'], { state: 'Z' })
    proc(104, ['./ProjectZomboid64', '-servername', 'Friday'], { start: 900 })
    proc(105, ['/usr/bin/vim', '-servername', 'Friday'])
    const pids = await linux.findServerPids()
    expect([...pids]).toEqual([['Friday', 101]])
  })
})

describe('stopping it', () => {
  it('kills the process and everything under it by PID, deepest first', async () => {
    proc(1, ['/sbin/init'], { ppid: 0 })
    proc(200, ['./ProjectZomboid64', '-servername', 'A'], { ppid: 1 })
    proc(201, ['child'], { ppid: 200 })
    proc(202, ['grandchild'], { ppid: 201 })
    proc(300, ['unrelated'], { ppid: 1 })
    const killed: Array<[number, unknown]> = []
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig: unknown) => { killed.push([pid, sig]); return true }) as typeof process.kill)
    await linux.killTree(200)
    expect(killed).toEqual([[202, 'SIGKILL'], [201, 'SIGKILL'], [200, 'SIGKILL']])
  })

  it('never touches PID 1, 0 or the app itself', async () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill)
    await linux.killTree(1)
    await linux.killTree(0)
    await linux.killTree(-5)
    await linux.killTree(process.pid)
    expect(kill).not.toHaveBeenCalled()
  })

  it('counts a zombie as gone', async () => {
    vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill)
    proc(400, ['x'], { state: 'Z' })
    proc(401, ['x'], { state: 'S' })
    expect(await linux.isPidAlive(400)).toBe(false)
    expect(await linux.isPidAlive(401)).toBe(true)
    expect(await linux.isPidAlive(0)).toBe(false)
  })
})

describe('starting it', () => {
  const dir = '/home/me/PZ Server'
  beforeEach(() => {
    fake.files.set(`${dir}/start-server.sh`, '#!/bin/bash\n')
    fake.modes.set(`${dir}/start-server.sh`, 0o644)
    fake.files.set(`${dir}/ProjectZomboid64`, 'ELF')
    fake.modes.set(`${dir}/ProjectZomboid64`, 0o755)
    fake.files.set(`${dir}/ProjectZomboid64.json`, '{\n\t"vmArgs": [\n\t\t"-Xmx8g",\n\t\t"-Dzomboid.steam=1"\n\t]\n}\n')
  })

  it('runs start-server.sh with every argument as it is, in the background, its output in a file', async () => {
    const log: string[] = []
    await linux.launchServer({ serverName: 'Friday', serverDir: dir, dataPath: '/home/me/Zomboid/Knox servers/Friday', adminPassword: 'p a$s"`', memoryMb: 6144, log: l => log.push(l) })
    expect(fake.spawned).toHaveLength(1)
    const s = fake.spawned[0]
    expect(s.command).toBe('bash')
    // through the descriptor-closing bash snippet, the arguments after it untouched
    expect(s.args).toEqual(['-c', CLOSE_FDS_THEN_RUN, 'knox-server', `${dir}/start-server.sh`, '-servername', 'Friday', '-adminpassword', 'p a$s"`', '-cachedir=/home/me/Zomboid/Knox servers/Friday'])
    expect(s.options).toMatchObject({ cwd: dir, detached: true })
    // memory went into the game's own file, the rest of it as it was
    expect(fake.files.get(`${dir}/ProjectZomboid64.json`)).toBe('{\n\t"vmArgs": [\n\t\t"-Xmx6144m",\n\t\t"-Dzomboid.steam=1"\n\t]\n}\n')
    expect(log).toContain('[Knox] Memory: 6144 MB')
    // the script lost its program flag (copied from somewhere): it gets it back
    expect(fake.chmods).toEqual([{ path: `${dir}/start-server.sh`, mode: 0o755 }])
    // a fresh output file, and a private named pipe for its console
    expect(fake.files.get(`${dir}/_pzm_output_Friday.txt`)).toBe('')
    expect(fake.execed).toContainEqual({ command: 'mkfifo', args: ['-m', '600', '/run/user/1000/knox-launcher/Friday.console'] })
  })

  it("leaves the memory alone when the server's own setting is used", async () => {
    await linux.launchServer({ serverName: 'Friday', serverDir: dir, dataPath: '/d', adminPassword: 'x', log: () => undefined })
    expect(fake.files.get(`${dir}/ProjectZomboid64.json`)).toMatch(/-Xmx8g/)
  })

  it('only refuses what no argument can hold', () => {
    expect(linux.launchProblem({ adminPassword: 'a"b & c', dataPath: '/x' })).toBeNull()
    expect(linux.launchProblem({ adminPassword: 'a\0b', dataPath: '/x' })).not.toBeNull()
  })
})

describe('its console', () => {
  it("types a command into the server's pipe, one line", async () => {
    fake.fifos.add('/run/user/1000/knox-launcher/Friday.console')
    expect(await linux.sendConsoleCommand('Friday', 'servermsg "hi"\nquit')).toBe(true)
    expect(fake.written.map(w => w.text)).toEqual(['servermsg "hi" quit\n'])
    expect(fake.opened[fake.opened.length - 1]).toEqual({ path: '/run/user/1000/knox-launcher/Friday.console', flags: 1 | 2048 })
  })

  it("won't use a pipe folder somebody else owns", async () => {
    fake.fifos.add('/run/user/1000/knox-launcher/Friday.console')
    fake.dirUid = 0
    expect(await linux.sendConsoleCommand('Friday', 'quit')).toBe(false)
    expect(fake.written).toEqual([])
  })

  it("says so when there's no pipe", async () => {
    expect(await linux.sendConsoleCommand('Nobody', 'quit')).toBe(false)
    expect(fake.written).toEqual([])
  })

  it('shows the last lines it printed', () => {
    fake.files.set('/srv/pz/_pzm_output_Friday.txt', 'one\ntwo\n\nException in thread "main"\n')
    expect(linux.lastOutput('Friday', '/srv/pz')).toEqual(['one', 'two', 'Exception in thread "main"'])
    expect(linux.lastOutput('Nope', '/srv/pz')).toEqual([])
    expect(linux.outputHint('Friday', '/srv/pz', 'closed')).toBe('Everything it printed is in /srv/pz/_pzm_output_Friday.txt.')
  })
})

describe('SteamCMD', () => {
  it('runs steamcmd.sh through bash, and only that', () => {
    expect(linux.isSteamCmd('/home/me/.local/share/knox-launcher/steamcmd/steamcmd.sh')).toBe(true)
    expect(linux.isSteamCmd('steamcmd.sh')).toBe(false)
    expect(linux.isSteamCmd('/usr/bin/evil')).toBe(false)
    expect(linux.isSteamCmd('C:\\steamcmd\\steamcmd.exe')).toBe(false)
    const run = linux.steamCmdCommand('/s/steamcmd.sh', ['+login', 'anonymous'])
    expect(run.command).toBe('bash')
    expect(run.args).toEqual(['/s/steamcmd.sh', '+login', 'anonymous'])
  })

  it('says which package to install when the 32-bit libraries are missing', async () => {
    if (process.arch !== 'x64') return
    fake.files.set('/etc/os-release', 'ID=ubuntu\nID_LIKE=debian\n')
    // a 64-bit libgcc only (Arch keeps that one in /usr/lib)
    fake.files.set('/usr/lib/libgcc_s.so.1', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2]))
    expect((await linux.steamCmdMissing())?.command).toBe('sudo apt install lib32gcc-s1')
    fake.files.set('/lib/ld-linux.so.2', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1]))
    fake.files.set('/lib32/libgcc_s.so.1', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 1]))
    expect(await linux.steamCmdMissing()).toBeNull()
  })

  it('finds Steam libraries on other drives and the Steam Deck SD card', () => {
    fake.files.set('/mnt/games/.keep', '')
    fake.files.set('/run/media/mmcblk0p1/.keep', '')
    const spots = linux.steamLibrarySpots()
    expect(spots).toContain('/mnt/games/SteamLibrary')
    expect(spots).toContain('/run/media/mmcblk0p1')
  })
})
