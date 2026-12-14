import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { allowedFile, allowedFolder, localPath, isInside, isServerName, installDirProblem, rememberPickedFolder, insidePickedFolder } from './allowedPaths'

// security review F8: what a script that got into the app's window could ask the file handlers for
describe.runIf(process.platform === 'win32')('allowed files and folders', () => {
  let base: string, zomboid: string, server: string, outside: string
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'pzm-paths-'))
    zomboid = join(base, 'Zomboid')
    server = join(zomboid, 'Server')
    outside = join(base, 'elsewhere')
    for (const d of [server, join(zomboid, 'mods', 'Fix', 'media', 'lua'), outside]) mkdirSync(d, { recursive: true })
    writeFileSync(join(server, 'Main.ini'), 'PVP=true')
    writeFileSync(join(outside, 'secret.ini'), 'x')
    writeFileSync(join(outside, 'tool.exe'), 'MZ')
    // a junction inside the Server folder that leads out of it (no admin needed for these)
    symlinkSync(outside, join(server, 'link'), 'junction')
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  const roots = () => [server]
  const none = new Set<string>()

  it("reads and writes the servers' config files, new ones too", () => {
    expect(allowedFile(join(server, 'Main.ini'), roots(), none)).toBe(join(server, 'Main.ini'))
    expect(allowedFile(join(server, 'Main_SandboxVars.lua'), roots(), none)).toBe(join(server, 'Main_SandboxVars.lua'))
    expect(allowedFile(join(server, 'MAIN.INI'), roots().map(r => r.toUpperCase()), none)).not.toBeNull()
  })

  it('turns away everything else', () => {
    for (const bad of [
      join(server, '..', 'mods', 'Fix', 'media', 'lua', 'evil.lua'),   // .. out of the Server folder
      join(server, 'link', 'secret.ini'),                              // junction out of it
      join(outside, 'secret.ini'),
      join(server, 'run.bat'), join(server, 'x.exe'), join(server, 'Main.ini.exe'),
      `${join(server, 'Main.ini')}:hidden.ini`,                         // alternate data stream
      '\\\\attacker.example\\share\\Server\\x.ini', '\\\\?\\C:\\Windows\\win.ini', 'Server\\Main.ini',
      'C:\\Windows\\win.ini', '%WINDIR%\\win.ini', '', 42, null,
    ]) expect(allowedFile(bad, roots(), none), String(bad)).toBeNull()
  })

  it('a file the user picked in a dialog is fine wherever it is', () => {
    const picked = new Set([join(outside, 'secret.ini').toLowerCase(), join(outside, 'tool.exe').toLowerCase()])
    expect(allowedFile(join(outside, 'secret.ini'), roots(), picked)).toBe(join(outside, 'secret.ini'))
    expect(allowedFile(join(outside, 'other.ini'), roots(), picked)).toBeNull()
  })

  it('only opens folders, never files or programs, and only the app\'s own', () => {
    expect(allowedFolder(zomboid, [zomboid])).toBe(zomboid)
    expect(allowedFolder(join(zomboid, 'mods'), [zomboid])).toBe(join(zomboid, 'mods'))
    expect(allowedFolder('%TEMP%', [zomboid])).toBeNull()
    expect(allowedFolder(join(server, 'Main.ini'), [zomboid])).toBeNull()
    expect(allowedFolder(join(outside, 'tool.exe'), [base])).toBeNull()
    expect(allowedFolder(join(server, 'link'), [zomboid])).toBeNull()
    expect(allowedFolder(join(zomboid, '..', 'elsewhere'), [zomboid])).toBeNull()
    expect(allowedFolder('\\\\attacker.example\\share', [zomboid])).toBeNull()
  })
})

// the same checks on a real Linux file system: symlinks instead of junctions, case matters,
// scripts and programs are refused like .exe and .bat are on Windows
describe.runIf(process.platform === 'linux')('allowed files and folders on Linux', () => {
  let base: string, zomboid: string, server: string, outside: string
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'pzm-paths-'))
    zomboid = join(base, 'Zomboid')
    server = join(zomboid, 'Server')
    outside = join(base, 'elsewhere')
    for (const d of [server, join(zomboid, 'mods', 'Fix', 'media', 'lua'), outside]) mkdirSync(d, { recursive: true })
    writeFileSync(join(server, 'Main.ini'), 'PVP=true')
    writeFileSync(join(outside, 'secret.ini'), 'x')
    writeFileSync(join(outside, 'tool.sh'), '#!/bin/sh')
    symlinkSync(outside, join(server, 'link'), 'dir')
    // a file link inside the Server folder that points at a file outside it
    symlinkSync(join(outside, 'secret.ini'), join(server, 'Evil.ini'))
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  const roots = () => [server]
  const none = new Set<string>()

  it("reads and writes the servers' config files, new ones too", () => {
    expect(allowedFile(join(server, 'Main.ini'), roots(), none)).toBe(join(server, 'Main.ini'))
    expect(allowedFile(join(server, 'Main_SandboxVars.lua'), roots(), none)).toBe(join(server, 'Main_SandboxVars.lua'))
  })

  it('turns away everything else', () => {
    for (const bad of [
      join(server, '..', 'mods', 'Fix', 'media', 'lua', 'evil.lua'),   // .. out of the Server folder
      join(server, 'link', 'secret.ini'),                              // folder link out of it
      join(server, 'Evil.ini'),                                        // file link out of it
      join(outside, 'secret.ini'),
      join(server, 'run.sh'), join(server, 'x'), join(server, 'Main.ini.sh'), join(server, 'x.desktop'),
      join(server, 'Main.ini').toUpperCase(),                          // case matters on Linux
      'Server/Main.ini', '/etc/passwd', `${join(server, 'Main.ini')}\0.ini`, '~other/Main.ini', '', 42, null,
    ]) expect(allowedFile(bad, roots(), none), String(bad)).toBeNull()
  })

  it('a file the user picked in a dialog is fine wherever it is, by its exact case', () => {
    const picked = new Set([join(outside, 'secret.ini')])
    expect(allowedFile(join(outside, 'secret.ini'), roots(), picked)).toBe(join(outside, 'secret.ini'))
    expect(allowedFile(join(outside, 'SECRET.ini'), roots(), picked)).toBeNull()
    expect(allowedFile(join(outside, 'other.ini'), roots(), picked)).toBeNull()
  })

  it("only opens folders, never files or programs, and only the app's own", () => {
    expect(allowedFolder(zomboid, [zomboid])).toBe(zomboid)
    expect(allowedFolder(join(zomboid, 'mods'), [zomboid])).toBe(join(zomboid, 'mods'))
    expect(allowedFolder('/tmp', [zomboid])).toBeNull()
    expect(allowedFolder(join(server, 'Main.ini'), [zomboid])).toBeNull()
    expect(allowedFolder(join(outside, 'tool.sh'), [base])).toBeNull()
    expect(allowedFolder(join(server, 'link'), [zomboid])).toBeNull()
    expect(allowedFolder(join(zomboid, '..', 'elsewhere'), [zomboid])).toBeNull()
  })
})

describe('path helpers', () => {
  it('expands %VARS% and refuses what is not a plain local path', () => {
    expect(localPath('%USERPROFILE%\\Zomboid', { USERPROFILE: 'C:\\Users\\Me' }, 'windows')).toBe('C:\\Users\\Me\\Zomboid')
    expect(localPath('%NOPE%\\x', {}, 'windows')).toBeNull()
    expect(localPath('C:/Users/Me/../Me/Zomboid/', process.env, 'windows')).toBe('C:\\Users\\Me\\Zomboid')
  })

  it('inside means inside, not a folder with a longer name', () => {
    expect(isInside('C:\\Zomboid\\Server\\a.ini', 'C:\\Zomboid', 'windows')).toBe(true)
    expect(isInside('C:\\Zomboid', 'C:\\Zomboid\\', 'windows')).toBe(true)
    expect(isInside('C:\\Zomboid2\\a.ini', 'C:\\Zomboid', 'windows')).toBe(false)
  })

  it('server names are folder-safe', () => {
    expect(isServerName('Friday_Night-2')).toBe(true)
    for (const bad of ['..', '..\\..\\Windows', 'a b', '', 'a/b', 5]) expect(isServerName(bad)).toBe(false)
  })
})

describe('folders the game server can be installed into', () => {
  const env = { SystemRoot: 'C:\\WINDOWS', APPDATA: 'C:\\Users\\Me\\AppData\\Roaming', ProgramData: 'C:\\ProgramData', USERPROFILE: 'C:\\Users\\Me' }
  it('takes normal folders, Steam libraries too', () => {
    for (const ok of ['C:\\PZServer', 'D:\\Games\\PZ Server', 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Project Zomboid Dedicated Server', 'C:\\Users\\Me\\PZ']) {
      expect(installDirProblem(ok, env, 'windows')).toBeNull()
    }
  })
  it('turns down network paths, whole drives, Windows and the Startup folders', () => {
    for (const bad of [
      '\\\\evil\\share\\pz', '//evil/share', 'C:\\', 'D:', 'C:\\Windows\\System32\\x', 'c:\\windows',
      'C:\\Users\\Me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
      'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp\\pz',
      'C:\\Users\\Me', 'relative\\dir', 'C:\\PZ\\a.txt:stream', '', 5,
    ]) expect(installDirProblem(bad, env, 'windows')).not.toBeNull()
  })
  it('remembers folders picked in the folder dialog, and what is inside them', () => {
    expect(insidePickedFolder('E:\\Picked\\PZ', 'windows')).toBe(false)
    rememberPickedFolder('E:\\Picked', 'windows')
    expect(insidePickedFolder('e:\\picked\\PZ', 'windows')).toBe(true)
    expect(insidePickedFolder('E:\\Pickedx', 'windows')).toBe(false)
  })
})

describe('on Linux', () => {
  const env = { HOME: '/home/me' }
  it('takes absolute paths, ~ and %HOME%, nothing relative', () => {
    expect(localPath('~/Zomboid', env, 'linux')).toBe('/home/me/Zomboid')
    expect(localPath('%HOME%/Zomboid/', env, 'linux')).toBe('/home/me/Zomboid')
    expect(localPath('/home/me/../me/Zomboid', env, 'linux')).toBe('/home/me/Zomboid')
    expect(localPath('Zomboid', env, 'linux')).toBeNull()
    expect(localPath('~other/x', env, 'linux')).toBeNull()
    expect(localPath('/a\0b', env, 'linux')).toBeNull()
    expect(localPath('C:\\PZServer', env, 'linux')).toBeNull()
  })

  it('cares about case', () => {
    expect(isInside('/home/me/Zomboid/Server/a.ini', '/home/me/Zomboid', 'linux')).toBe(true)
    expect(isInside('/home/me/zomboid/Server/a.ini', '/home/me/Zomboid', 'linux')).toBe(false)
    expect(isInside('/home/me/Zomboid2/a.ini', '/home/me/Zomboid', 'linux')).toBe(false)
  })

  it('takes normal folders, Steam libraries and drives for the game server', () => {
    for (const ok of [
      '~/PZServer', '/home/me/Games/PZ Server', '/srv/pz', '/opt/pzserver',
      '/home/me/.local/share/Steam/steamapps/common/Project Zomboid Dedicated Server',
      '/mnt/games/SteamLibrary/steamapps/common/Project Zomboid Dedicated Server',
      '/run/media/deck/sdcard/pz', '/media/me/disk',
    ]) expect(installDirProblem(ok, env, 'linux')).toBeNull()
  })

  it('turns down the system folders, the home folder itself, autostart and the app menu', () => {
    for (const bad of [
      '/', '/usr/local/pz', '/etc/pz', '/bin', '/run/user/1000/pz', '/proc/1', '/mnt', '/media', '/home',
      '/home/me', '~', '/home/me/.config/autostart', '/home/me/.config/systemd/user',
      '/home/me/.local/share/applications/pz', 'relative/dir', '', 5,
    ]) expect(installDirProblem(bad, env, 'linux')).not.toBeNull()
    expect(installDirProblem('/home/me/cfg/autostart', { ...env, XDG_CONFIG_HOME: '/home/me/cfg' }, 'linux')).not.toBeNull()
  })

  it('remembers picked folders by their exact case', () => {
    rememberPickedFolder('/home/me/Picked', 'linux')
    expect(insidePickedFolder('/home/me/Picked/PZ', 'linux')).toBe(true)
    expect(insidePickedFolder('/home/me/picked/PZ', 'linux')).toBe(false)
  })
})
