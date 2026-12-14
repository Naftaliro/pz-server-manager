import { describe, it, expect } from 'vitest'
import { ownDataFolder, expandDataPath, sameFolder, sharingWith, serverFiles, backupsFolder, defaultDataFolder } from './dataFolder'

const env = { USERPROFILE: 'C:\\Users\\Me' }

describe('ownDataFolder', () => {
  it('puts each server in Zomboid\\Knox servers under its fixed name', () => {
    expect(ownDataFolder('Friday_Night')).toBe('%USERPROFILE%\\Zomboid\\Knox servers\\Friday_Night')
    expect(expandDataPath(ownDataFolder('Friday_Night'), env)).toBe('C:\\Users\\Me\\Zomboid\\Knox servers\\Friday_Night')
  })
})

describe('expandDataPath', () => {
  it('uses the shared Zomboid folder when none is set', () => {
    expect(expandDataPath(undefined, env)).toBe('C:\\Users\\Me\\Zomboid')
    expect(expandDataPath('  ', env)).toBe('C:\\Users\\Me\\Zomboid')
  })
  it('drops a trailing backslash', () => {
    expect(expandDataPath('D:\\PZData\\', env)).toBe('D:\\PZData')
  })
})

describe('sharingWith', () => {
  const profiles = [
    { id: 'a', name: 'Old one', worldSavePath: '' },
    { id: 'b', name: 'Old two', worldSavePath: '%USERPROFILE%\\Zomboid\\' },
    { id: 'c', name: 'New', worldSavePath: ownDataFolder('New') },
    { id: 'd', name: 'Typed by hand', worldSavePath: 'c:\\users\\me\\zomboid' },
  ]
  it('finds every other server on the same folder, however it was written', () => {
    expect(sharingWith(profiles[0], profiles, env).map(p => p.id)).toEqual(['b', 'd'])
  })
  it('a server with its own folder shares with nobody', () => {
    expect(sharingWith(profiles[2], profiles, env)).toEqual([])
  })
  it('compares folders without case or trailing slashes', () => {
    expect(sameFolder('C:\\Users\\Me\\Zomboid\\server-console.txt', 'c:/users/me/zomboid/server-console.txt')).toBe(true)
  })
})

describe('serverFiles', () => {
  it("copies only that server's files, not a copy's that starts with the same name", () => {
    const files = serverFiles('Base')
    expect(files).toContain('Server\\Base.ini')
    expect(files).toContain('Server\\Base_SandboxVars.lua')
    expect(files).toContain('Saves\\Multiplayer\\Base')
    expect(files).toContain('db\\Base.db')
    expect(files.some(f => f.includes('Base_copy'))).toBe(false)
  })
})

describe('on Linux', () => {
  const home = { HOME: '/home/me' }
  it('keeps the game\'s data in ~/Zomboid, each server in Knox servers', () => {
    expect(defaultDataFolder('linux')).toBe('~/Zomboid')
    expect(ownDataFolder('Friday_Night', 'linux')).toBe('~/Zomboid/Knox servers/Friday_Night')
    expect(expandDataPath(ownDataFolder('Friday_Night', 'linux'), home, 'linux')).toBe('/home/me/Zomboid/Knox servers/Friday_Night')
    expect(expandDataPath(undefined, home, 'linux')).toBe('/home/me/Zomboid')
  })

  it('expands ~ only at the start, and takes a folder written the Windows way', () => {
    expect(expandDataPath('/srv/pz/', home, 'linux')).toBe('/srv/pz')
    expect(expandDataPath('/srv/~pz', home, 'linux')).toBe('/srv/~pz')
    expect(expandDataPath('~pz', home, 'linux')).toBe('~pz')
    expect(expandDataPath('%USERPROFILE%\\Zomboid\\', home, 'linux')).toBe('/home/me/Zomboid')
    expect(expandDataPath('/', home, 'linux')).toBe('/')
  })

  it('tells folders apart by case', () => {
    expect(sameFolder('/home/me/Zomboid/', '/home/me/Zomboid', 'linux')).toBe(true)
    expect(sameFolder('/home/me/zomboid', '/home/me/Zomboid', 'linux')).toBe(false)
    const profiles = [
      { id: 'a', worldSavePath: '' },
      { id: 'b', worldSavePath: '~/Zomboid/' },
      { id: 'c', worldSavePath: '/home/me/zomboid' },
    ]
    expect(sharingWith(profiles[0], profiles, home, 'linux').map(p => p.id)).toEqual(['b'])
  })

  it('uses forward slashes inside the data folder', () => {
    expect(backupsFolder('Base', 'linux')).toBe('pzm-backups/Base')
    expect(serverFiles('Base', 'linux')).toEqual(expect.arrayContaining(['Server/Base.ini', 'Saves/Multiplayer/Base', 'db/Base.db', 'mods']))
  })
})
