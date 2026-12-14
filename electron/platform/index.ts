// The OS the app is running on, and everything that's done differently there. The rest of
// the main process imports from here instead of checking process.platform itself.

import path from 'path'
import { hostOS, platformFacts, platformText, type HostOS } from '../../shared/platform'
import { windowsPlatform } from './windows'
import { linuxPlatform } from './linux'
import type { Platform } from './types'

export type { Platform, ServerLaunch } from './types'
export type { HostOS } from '../../shared/platform'

export const HOST_OS: HostOS = hostOS(process.platform)
export const IS_WINDOWS = HOST_OS === 'windows'
export const IS_LINUX = HOST_OS === 'linux'

export const facts = platformFacts(HOST_OS)
export const text = platformText(HOST_OS)

export const platform: Platform = IS_WINDOWS ? windowsPlatform : linuxPlatform

// Node's path functions for this OS
export const paths = IS_WINDOWS ? path.win32 : path.posix

// A path as a key for a Map or Set: the full path, lowercased where the OS ignores case
export function pathKey(p: string, os: HostOS = HOST_OS): string {
  return os === 'windows' ? path.win32.resolve(p).toLowerCase() : path.posix.resolve(p)
}

export function samePath(a: string, b: string, os: HostOS = HOST_OS): boolean {
  return pathKey(a, os) === pathKey(b, os)
}
