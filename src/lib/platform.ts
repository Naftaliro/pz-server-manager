// The OS the app runs on, for the words and paths the window shows (shared/platform.ts has
// what differs). Read when asked, not when this file loads, so the tests can import it

import { platformFacts, platformText, joinPath, linuxFirewallCommands, type HostOS, type PlatformFacts, type PlatformText } from '../../shared/platform'

export function currentOS(): HostOS {
  return (typeof window !== 'undefined' && window.electronAPI?.platform?.os) || 'windows'
}

export const isLinux = () => currentOS() === 'linux'
export const osFacts = (): PlatformFacts => platformFacts(currentOS())
export const osText = (): PlatformText => platformText(currentOS())

// Zomboid\mods on Windows, Zomboid/mods on Linux
export const osPath = (...parts: string[]) => joinPath(currentOS(), ...parts)

// The same folder? Windows ignores case, Linux doesn't
export function samePathShown(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false
  const norm = (p: string) => (currentOS() === 'windows' ? p.replace(/[\\/]+$/, '').toLowerCase() : p.replace(/\/+$/, ''))
  return norm(a) === norm(b)
}

// Where the app puts things when the settings haven't loaded yet (they always say, normally)
export const fallbackServerDir = () => (isLinux() ? '~/PZServer' : 'C:\\PZServer')
export const fallbackSteamCmdDir = () => (isLinux() ? '~/.local/share/knox-launcher/steamcmd' : 'C:\\PZServerManager\\steamcmd')

export { linuxFirewallCommands }
