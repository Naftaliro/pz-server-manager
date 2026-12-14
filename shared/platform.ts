// What's different between Windows and Linux, in one place. No Node or browser APIs in here:
// the main process passes process.platform in, the window gets it from the preload, and the
// tests can ask for either one on any PC.
//
// The rest of the app asks here (or electron/platform for the parts that run programs)
// instead of checking the platform itself.

export type HostOS = 'windows' | 'linux'

// macOS isn't supported, but it's a Unix too, so it gets the Linux answers
export function hostOS(platform: string): HostOS {
  return platform === 'win32' ? 'windows' : 'linux'
}

export interface PlatformFacts {
  os: HostOS
  sep: '\\' | '/'
  // C:\Zomboid and c:\zomboid are the same folder on Windows, /home/a/Zomboid and
  // /home/a/zomboid are two on Linux
  caseInsensitive: boolean
  // the game's own data folder, as a profile stores it (expanded by expandDataPath)
  dataFolder: string
  // the file in a server install that starts it
  serverLauncher: string
  // what "the game server is installed here" goes by
  serverMarkers: string[]
  // the game itself (Play mode)
  gameMarkers: string[]
  // the app adds and removes its own firewall rule
  firewallHelper: boolean
  // the server runs in a console window of its own (Windows), or in the background with its
  // output in a file (Linux)
  consoleWindow: boolean
  // SteamCMD runs 32-bit and some Linux installs don't have the libraries for that
  needs32BitLibs: boolean
}

const FACTS: Record<HostOS, PlatformFacts> = {
  windows: {
    os: 'windows',
    sep: '\\',
    caseInsensitive: true,
    dataFolder: '%USERPROFILE%\\Zomboid',
    serverLauncher: 'StartServer64.bat',
    serverMarkers: ['StartServer64.bat', 'ProjectZomboidServer.bat'],
    gameMarkers: ['ProjectZomboid64.exe'],
    firewallHelper: true,
    consoleWindow: true,
    needs32BitLibs: false,
  },
  linux: {
    os: 'linux',
    sep: '/',
    caseInsensitive: false,
    dataFolder: '~/Zomboid',
    serverLauncher: 'start-server.sh',
    serverMarkers: ['start-server.sh'],
    // the native Linux game, or the Windows one through Proton
    gameMarkers: ['ProjectZomboid64', 'projectzomboid.sh', 'ProjectZomboid64.exe'],
    firewallHelper: false,
    consoleWindow: false,
    needs32BitLibs: true,
  },
}

export function platformFacts(os: HostOS): PlatformFacts {
  return FACTS[os]
}

// Paths joined the way that OS writes them. For showing paths in the window and for the
// stored %USERPROFILE% / ~ forms, the main process uses Node's path module
export function joinPath(os: HostOS, ...parts: string[]): string {
  const sep = FACTS[os].sep
  const strip = os === 'windows' ? /[\\/]+$/ : /\/+$/
  return parts.filter(p => p !== '').map((p, i) => (i < parts.length - 1 ? p.replace(strip, '') : p)).join(sep)
}

// The words that change with the OS, for the window
export interface PlatformText {
  // the setting that starts the app when the user logs in
  startWithLogin: string
  // where the user's own folders are, in the words people know them by
  dataFolderShown: string
  // what opens a folder
  fileManager: string
  // the machine, in "this PC has 16 GB"
  machine: string
}

const TEXT: Record<HostOS, PlatformText> = {
  windows: {
    startWithLogin: 'Start Knox Launcher with Windows',
    dataFolderShown: '%USERPROFILE%\\Zomboid',
    fileManager: 'Explorer',
    machine: 'PC',
  },
  linux: {
    startWithLogin: 'Start Knox Launcher when you log in',
    dataFolderShown: '~/Zomboid',
    fileManager: 'your file manager',
    machine: 'computer',
  },
}

export function platformText(os: HostOS): PlatformText {
  return TEXT[os]
}

// ── Linux: firewall commands ─────────────────────────────────────────────────
// Desktop Linux usually has no firewall turned on. When there is one, opening a port takes
// root, which the app doesn't ask for: it shows the command instead, for ufw (Ubuntu, Mint,
// Pop) and firewalld (Fedora, openSUSE)

function cleanPorts(ports: number[]): number[] {
  return [...new Set(ports)].filter(p => Number.isInteger(p) && p >= 1 && p <= 65535).sort((a, b) => a - b)
}

export function linuxFirewallCommands(ports: number[]): { ufw: string; firewalld: string } | null {
  const list = cleanPorts(ports)
  if (list.length === 0) return null
  return {
    ufw: `sudo ufw allow ${list.join(',')}/udp`,
    firewalld: `sudo firewall-cmd --permanent ${list.map(p => `--add-port=${p}/udp`).join(' ')} && sudo firewall-cmd --reload`,
  }
}

// ── Linux: SteamCMD's 32-bit libraries ───────────────────────────────────────
// SteamCMD is a 32-bit program. Ubuntu, Debian, Fedora and Arch don't come with the 32-bit
// C runtime it needs, SteamOS does (Steam needs it too). Installing it takes root, so the app
// says what to run and never runs sudo itself

export interface DistroInfo {
  // ID and ID_LIKE from /etc/os-release
  id: string
  like: string[]
  // PRETTY_NAME, for the message
  name?: string
}

export function parseOsRelease(text: string): DistroInfo {
  const get = (key: string) => {
    const m = text.match(new RegExp(`^${key}=(.*)$`, 'm'))
    return m ? m[1].trim().replace(/^(["'])(.*)\1$/, '$2') : ''
  }
  return {
    id: get('ID').toLowerCase(),
    like: get('ID_LIKE').toLowerCase().split(/\s+/).filter(Boolean),
    name: get('PRETTY_NAME') || undefined,
  }
}

export type DistroFamily = 'debian' | 'fedora' | 'arch' | 'suse' | 'steamos' | 'other'

export function distroFamily(d: DistroInfo): DistroFamily {
  const all = [d.id, ...d.like]
  if (d.id === 'steamos') return 'steamos'
  if (all.some(x => ['debian', 'ubuntu'].includes(x))) return 'debian'
  if (all.some(x => ['fedora', 'rhel', 'centos'].includes(x))) return 'fedora'
  if (all.some(x => ['arch', 'archlinux'].includes(x))) return 'arch'
  if (all.some(x => x.startsWith('opensuse') || x === 'suse' || x === 'sles')) return 'suse'
  return 'other'
}

export interface LibsAdvice {
  // what to tell the user, in plain words
  message: string
  // the command to copy, when there's one for their distro
  command?: string
}

export function libs32Advice(d: DistroInfo): LibsAdvice {
  const what = "SteamCMD (Valve's download tool) is a 32-bit program, and this computer doesn't have the 32-bit libraries it needs yet."
  switch (distroFamily(d)) {
    case 'debian':
      return { message: `${what} Run this in a terminal, then try again:`, command: 'sudo apt install lib32gcc-s1' }
    case 'fedora':
      return { message: `${what} Run this in a terminal, then try again:`, command: 'sudo dnf install glibc.i686 libstdc++.i686' }
    case 'arch':
      return { message: `${what} Turn on the [multilib] repository in /etc/pacman.conf if it isn't yet, then run this in a terminal and try again:`, command: 'sudo pacman -S lib32-gcc-libs' }
    case 'suse':
      return { message: `${what} Run this in a terminal, then try again:`, command: 'sudo zypper install glibc-32bit libgcc_s1-32bit' }
    case 'steamos':
      return { message: `${what} SteamOS normally has them. If you changed the system, a SteamOS update or repair puts them back.` }
    default:
      return { message: `${what} Install your distro's 32-bit C runtime (the package is usually called lib32gcc, libgcc 32-bit or glibc i686), then try again.` }
  }
}
