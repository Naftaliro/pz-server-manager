// shared/dataFolder.ts for the OS the app runs on (%USERPROFILE%\Zomboid on Windows,
// ~/Zomboid on Linux). Nothing else in here, so anything can import it.

import { HOST_OS } from '../platform'
import * as df from '../../shared/dataFolder'

export const defaultDataFolder = () => df.defaultDataFolder(HOST_OS)

export function expandDataPath(worldSavePath: string | undefined, env: Record<string, string | undefined> = process.env): string {
  return df.expandDataPath(worldSavePath, env, HOST_OS)
}

export const ownDataFolder = (serverName: string) => df.ownDataFolder(serverName, HOST_OS)
export const sameFolder = (a: string, b: string) => df.sameFolder(a, b, HOST_OS)
export const serverFiles = (serverName: string) => df.serverFiles(serverName, HOST_OS)
export const backupsFolder = (serverName: string) => df.backupsFolder(serverName, HOST_OS)

export function sharingWith<T extends { id: string; worldSavePath?: string }>(profile: T, all: T[]): T[] {
  return df.sharingWith(profile, all, process.env, HOST_OS)
}
