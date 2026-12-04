import { describe, it, expect } from 'vitest'
import { spawnSync } from 'child_process'
import {
  parseProcStat, parseCmdline, serverNameOf, pickServerPids, descendantsOf, patchVmMemory, childEnv, CLOSE_FDS_THEN_RUN,
  desktopExecArg, autostartEntry, autostartExec, isAppImage, parseChecksums, isElf32, looksLikeMissingLibs,
  gameDataFolderFor, outputFileName, lastLines,
} from './linuxCore'

// a real /proc/<pid>/stat line, with a name that has a space and a bracket in it
const stat = (pid: number, name: string, state: string, ppid: number, start: number) =>
  `${pid} (${name}) ${state} ${ppid} ${pid} ${pid} 0 -1 4194304 100 0 0 0 5 3 0 0 20 0 30 0 ${start} 123456 789 18446744073709551615 1 1 0 0 0 0 0 0 0 0 0 0 17 3 0 0 0 0 0`

describe('/proc', () => {
  it('reads state, parent and start time from stat, whatever the name is', () => {
    expect(parseProcStat(stat(4242, 'ProjectZomboid6', 'S', 4200, 987654))).toEqual({ pid: 4242, state: 'S', ppid: 4200, pgrp: 4242, startTime: 987654 })
    expect(parseProcStat(stat(7, 'odd ) name (x', 'Z', 1, 5))).toMatchObject({ pid: 7, state: 'Z', ppid: 1, startTime: 5 })
    expect(parseProcStat('')).toBeNull()
    expect(parseProcStat('12 (short) S 1')).toBeNull()
  })

  it('splits cmdline on NULs, empty arguments included', () => {
    expect(parseCmdline('./ProjectZomboid64\0-servername\0Friday Night\0\0-x\0')).toEqual(['./ProjectZomboid64', '-servername', 'Friday Night', '', '-x'])
    expect(parseCmdline(Buffer.from('java\0-Xmx4g\0'))).toEqual(['java', '-Xmx4g'])
  })

  it('finds the server name on the game server, not on the shell that started it', () => {
    expect(serverNameOf(['./ProjectZomboid64', '-servername', 'Friday', '-adminpassword', 'x'])).toBe('Friday')
    expect(serverNameOf(['/srv/pz/jre64/bin/java', '-Xmx4g', 'zombie.network.GameServer', '-servername=Friday'])).toBe('Friday')
    expect(serverNameOf(['bash', '/srv/pz/start-server.sh', '-servername', 'Friday'])).toBeNull()
    expect(serverNameOf(['/usr/bin/grep', '-servername', 'Friday'])).toBeNull()
    expect(serverNameOf(['./ProjectZomboid64'])).toBeNull()
    expect(serverNameOf([])).toBeNull()
  })

  it('takes the copy that started first when there are two', () => {
    const pids = pickServerPids([
      { pid: 300, name: 'A', startTime: 50 },
      { pid: 200, name: 'A', startTime: 10 },
      { pid: 400, name: 'B', startTime: 99 },
    ])
    expect(pids.get('A')).toBe(200)
    expect(pids.get('B')).toBe(400)
  })

  it('lists everything under a process, the deepest first, and nothing else', () => {
    const rows = [
      { pid: 1, ppid: 0 }, { pid: 10, ppid: 1 }, { pid: 11, ppid: 10 }, { pid: 12, ppid: 11 },
      { pid: 13, ppid: 10 }, { pid: 20, ppid: 1 }, { pid: 21, ppid: 20 },
    ]
    expect(descendantsOf(10, rows)).toEqual([12, 11, 13])
    expect(descendantsOf(21, rows)).toEqual([])
    // a loop in bad data doesn't hang it
    expect(descendantsOf(5, [{ pid: 6, ppid: 5 }, { pid: 5, ppid: 6 }])).toEqual([6])
  })
})

describe('memory in ProjectZomboid64.json', () => {
  const steam = `{
\t"mainClass": "zombie/network/GameServer",
\t"classpath": ["java/.", "java/projectzomboid.jar"],
\t"vmArgs": [
\t\t"-Djava.awt.headless=true",
\t\t"-Xmx8g",
\t\t"-Dzomboid.steam=1",
\t\t"-XX:+UseZGC"
\t]
}
`
  it('changes only the numbers, the rest of the file stays as it is', () => {
    const out = patchVmMemory(steam, 6144)!
    expect(out).toBe(steam.replace('"-Xmx8g"', '"-Xmx6144m"'))
  })

  it('sets both when the file has -Xms too', () => {
    const out = patchVmMemory(steam.replace('"-Xmx8g"', '"-Xms2g",\n\t\t"-Xmx8g"'), 4096)!
    expect(JSON.parse(out).vmArgs).toEqual(expect.arrayContaining(['-Xms4096m', '-Xmx4096m', '-XX:+UseZGC']))
  })

  it('adds them when the file has none', () => {
    const out = patchVmMemory('{"mainClass":"x","vmArgs":["-Dzomboid.steam=1"]}', 4096)!
    expect(JSON.parse(out)).toEqual({ mainClass: 'x', vmArgs: ['-Dzomboid.steam=1', '-Xms4096m', '-Xmx4096m'] })
  })

  it("leaves a file it doesn't understand alone", () => {
    expect(patchVmMemory('not json', 4096)).toBeNull()
    expect(patchVmMemory('{"vmArgs":"-Xmx2g"}', 4096)).toBeNull()
    expect(patchVmMemory(steam, 512)).toBeNull()
    expect(patchVmMemory(steam, 4096.5)).toBeNull()
  })
})

describe("what the app's processes hand on", () => {
  it("takes the AppImage's own folders out, keeps the rest", () => {
    const env = {
      APPDIR: '/tmp/.mount_KnoxAb', APPIMAGE: '/home/me/Knox.AppImage', ARGV0: 'Knox', OWD: '/home/me',
      LD_LIBRARY_PATH: '/tmp/.mount_KnoxAb/usr/lib:/opt/lib',
      PATH: '/tmp/.mount_KnoxAb:/tmp/.mount_KnoxAb/usr/bin:/usr/bin:/bin',
      XDG_DATA_DIRS: '/tmp/.mount_KnoxAb/usr/share',
      HOME: '/home/me',
    }
    const out = childEnv(env)
    expect(out.LD_LIBRARY_PATH).toBe('/opt/lib')
    expect(out.PATH).toBe('/usr/bin:/bin')
    expect(out.XDG_DATA_DIRS).toBeUndefined()
    expect(out.APPDIR).toBeUndefined()
    expect(out.APPIMAGE).toBeUndefined()
    expect(out.HOME).toBe('/home/me')
    // not a lookalike folder
    expect(childEnv({ APPDIR: '/tmp/a', PATH: '/tmp/ab/bin:/usr/bin' }).PATH).toBe('/tmp/ab/bin:/usr/bin')
  })

  it('changes nothing outside an AppImage', () => {
    const env = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/lib' }
    expect(childEnv(env)).toEqual(env)
  })
})

// a real bash on Linux: the server gets none of the app's open files, and its arguments arrive
// exactly as given (spaces, quotes, $ and ; are not touched by a shell)
describe.runIf(process.platform === 'linux')("starting the server without the app's open files", () => {
  it('closes every descriptor above stderr, then runs the script with the arguments as they are', () => {
    // the last command replaces bash, so ls lists the descriptors the script itself had (plus
    // its own handle on the folder it reads)
    const script = "printf '%s\\n' \"$@\"; ls -l /proc/self/fd"
    // stdio 3 to 5 stand in for the files and sockets Chromium leaves open
    const r = spawnSync('bash', ['-c', CLOSE_FDS_THEN_RUN, 'knox-server', '-c', script, 'x', '-servername', 'My Server', "it's $HOME; echo injected", '-cachedir=/home/me/Zomboid/Knox servers/My Server'], {
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe'], encoding: 'utf-8',
    })
    const lines = r.stdout.trim().split('\n')
    expect(lines.slice(0, 4)).toEqual(['-servername', 'My Server', "it's $HOME; echo injected", '-cachedir=/home/me/Zomboid/Knox servers/My Server'])
    const open = lines.slice(4).map(l => l.match(/ (\d+) -> (.*)$/)).filter(m => m !== null).map(m => ({ fd: Number(m![1]), to: m![2] }))
    expect(open.map(o => o.fd)).toEqual(expect.arrayContaining([0, 1, 2]))
    // above stderr: nothing handed down from the parent, only ls reading /proc
    for (const o of open.filter(o => o.fd > 2)) expect(o.to, `fd ${o.fd}`).toMatch(/^\/proc\//)
  })
})

describe('autostart entry', () => {
  it('quotes the program and its arguments the way .desktop files want', () => {
    expect(desktopExecArg('/home/me/Apps/Knox Launcher.AppImage')).toBe('"/home/me/Apps/Knox Launcher.AppImage"')
    // $ -> \$ inside the quotes -> \\$ in the file
    expect(desktopExecArg('/home/me/$x')).toBe('"/home/me/\\\\$x"')
    expect(desktopExecArg('/home/me/100%')).toBe('"/home/me/100%%"')
  })

  it('writes an entry that reads back to the same program', () => {
    for (const exe of ['/home/me/Apps/Knox Launcher.AppImage', '/opt/Knox Launcher/knox-launcher', '/home/me/100% $weird "name" `x` a\\b']) {
      const entry = autostartEntry(exe, ['--started-with-windows'])
      expect(entry).toMatch(/^\[Desktop Entry\]\nType=Application\n/)
      expect(entry).toContain('Name=Knox Launcher')
      expect(autostartExec(entry)).toBe(exe)
    }
    expect(autostartExec('[Desktop Entry]\nExec=/usr/bin/knox-launcher --x\n')).toBe('/usr/bin/knox-launcher')
    expect(autostartExec('[Desktop Entry]\nName=x\n')).toBeNull()
  })
})

describe('the AppImage update', () => {
  it('knows an AppImage by its header', () => {
    const appImage = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0x41, 0x49, 0x02, 0, 0, 0, 0, 0])
    expect(isAppImage(appImage)).toBe(true)
    expect(isAppImage(appImage.slice(0, 8))).toBe(false)
    const plainElf = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0, 0, 0, 0, 0])
    expect(isAppImage(plainElf)).toBe(false)
    expect(isAppImage(Buffer.from('<!DOCTYPE html>'))).toBe(false)
  })

  it("reads sha256sum's output, binary mode too", () => {
    const a = 'a'.repeat(64)
    const b = 'B'.repeat(64)
    const sums = parseChecksums(`${a}  Knox-Launcher-1.7.0-x86_64.AppImage\r\n${b} *Knox-Launcher-1.7.0-win.zip\nnot a line\n${'c'.repeat(63)}  short.txt\n`)
    expect(sums.get('Knox-Launcher-1.7.0-x86_64.AppImage')).toBe(a)
    expect(sums.get('Knox-Launcher-1.7.0-win.zip')).toBe('b'.repeat(64))
    expect(sums.size).toBe(2)
  })
})

describe("SteamCMD's 32-bit libraries", () => {
  it('tells a 32-bit library from a 64-bit one', () => {
    expect(isElf32(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 1]))).toBe(true)
    expect(isElf32(Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 2]))).toBe(false)
    expect(isElf32(Buffer.from('/* GNU ld script */'))).toBe(false)
  })

  it('recognises the errors SteamCMD gives without them', () => {
    expect(looksLikeMissingLibs(['steamcmd.sh: line 39: /home/me/steamcmd/linux32/steamcmd: No such file or directory'])).toBe(true)
    expect(looksLikeMissingLibs(['linux32/steamcmd: error while loading shared libraries: libgcc_s.so.1: cannot open shared object file'])).toBe(true)
    expect(looksLikeMissingLibs(['Loading Steam API...OK', 'Success! App \'380870\' fully installed.'])).toBe(false)
  })
})

describe("the player's Zomboid folder", () => {
  const home = '/home/me'
  it('is the usual one for the native game in native Steam', () => {
    expect(gameDataFolderFor({ gameDir: '/home/me/.local/share/Steam/steamapps/common/ProjectZomboid', library: '/home/me/.local/share/Steam', home, nativeGame: true })).toBeNull()
  })
  it('is inside Flatpak or Snap Steam when the game came from there', () => {
    const flat = '/home/me/.var/app/com.valvesoftware.Steam'
    expect(gameDataFolderFor({ gameDir: `${flat}/.local/share/Steam/steamapps/common/ProjectZomboid`, library: `${flat}/.local/share/Steam`, home, nativeGame: true })).toBe(`${flat}/Zomboid`)
    expect(gameDataFolderFor({ gameDir: '/mnt/games/SteamLibrary/steamapps/common/ProjectZomboid', library: `${flat}/.local/share/Steam`, home, nativeGame: true })).toBe(`${flat}/Zomboid`)
    expect(gameDataFolderFor({ gameDir: '/home/me/snap/steam/common/.local/share/Steam/steamapps/common/ProjectZomboid', library: '/home/me/snap/steam/common/.local/share/Steam', home, nativeGame: true })).toBe('/home/me/snap/steam/common/Zomboid')
  })
  it('is in the Proton prefix for the Windows game', () => {
    expect(gameDataFolderFor({ gameDir: '/mnt/ssd/SteamLibrary/steamapps/common/ProjectZomboid', library: '/mnt/ssd/SteamLibrary', home, nativeGame: false }))
      .toBe('/mnt/ssd/SteamLibrary/steamapps/compatdata/108600/pfx/drive_c/users/steamuser/Zomboid')
  })
})

describe("the server's output", () => {
  it('goes in a file named after the server, and the last lines are the ones shown', () => {
    expect(outputFileName('Friday')).toBe('_pzm_output_Friday.txt')
    expect(lastLines('a\n\n  \nb   \r\nc\n', 2)).toEqual(['b', 'c'])
  })
})
