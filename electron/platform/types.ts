// What the app needs from the OS that's done differently on Windows and Linux. One object per
// OS (windows.ts, linux.ts), picked once in index.ts. Everything else in the app goes through
// it instead of checking the platform itself. No Electron in here or in either OS's file, so
// the tests can load both on any PC.

import type { HostOS, LibsAdvice } from '../../shared/platform'

export interface ServerLaunch {
  // letters, digits, _ and - only (getServerName)
  serverName: string
  // the game server install
  serverDir: string
  // the server's data folder, the game gets it as -cachedir
  dataPath: string
  adminPassword: string
  // managed servers: the profile's memory in MB. Passthrough ones keep the game's own setting
  memoryMb?: number
  // a line for the server's console in the app
  log: (line: string) => void
}

export interface SteamCmdFacts {
  // the file in the SteamCMD folder that's run
  exeName: string
  // Valve's download
  downloadUrl: string
  // the download's file name in the SteamCMD folder
  archiveName: string
}

export interface Platform {
  os: HostOS

  // ── The game server's process ──────────────────────────────────────────────

  // Why this server can't be started with these values, null when it can
  launchProblem(o: { adminPassword: string; dataPath: string }): string | null
  // Start the server. Its process shows up in findServerPids a few seconds later
  launchServer(o: ServerLaunch): Promise<void>
  // Every running game server of this user that has a -servername, keyed by that name.
  // With two copies of one server, the one that started first
  findServerPids(): Promise<Map<string, number>>
  isPidAlive(pid: number): Promise<boolean>
  // Stop a process and everything it started, right away (no saving). Only ever a PID the
  // app found as a game server or started itself, never a program by its name
  killTree(pid: number): Promise<void>
  // The console window a server runs in, looked up while the server is still there (Windows).
  // null when there's none or it isn't ours
  consoleWindowOf(serverPid: number): Promise<number | null>
  // Close the console windows left behind by this server's crashes and failed starts
  closeConsoleWindows(serverName: string): Promise<void>
  // Type a command into the server's console, for when RCON isn't answering. false when
  // there's no way to reach it
  sendConsoleCommand(serverName: string, text: string): Promise<boolean>
  // The last lines the server printed outside its log, for a start that went wrong. Empty
  // when it has a window of its own to read them in
  lastOutput(serverName: string, serverDir: string): string[]
  // Keep that output from growing forever while the server runs
  trimOutput(serverName: string, serverDir: string): void
  // Where to read what a server printed, for the message after it closed while starting or
  // never got going
  outputHint(serverName: string, serverDir: string, when: 'closed' | 'never-started'): string

  // ── Files ──────────────────────────────────────────────────────────────────

  // A folder's size, worked out in a process of its own. null when that didn't work (the
  // caller then adds it up itself)
  fastFolderSize(dir: string): Promise<number | null>

  // ── Steam ──────────────────────────────────────────────────────────────────

  steamcmd: SteamCmdFacts
  // Unpack Valve's SteamCMD download into its folder
  unpackSteamCmd(archive: string, dir: string): Promise<void>
  // Is this the SteamCMD the app runs (by its full path and file name)
  isSteamCmd(path: string): boolean
  // How to run it: the program and its arguments, and what it gets for an environment
  steamCmdCommand(exe: string, args: string[]): { command: string; args: string[]; env: NodeJS.ProcessEnv }
  // What SteamCMD's own log is called, for the progress it doesn't print
  steamCmdLogs(steamcmdDir: string): string[]
  // What's missing for SteamCMD to run here, null when nothing is
  steamCmdMissing(): Promise<LibsAdvice | null>
  // The Steam client's folders (the main library), most likely first
  steamRoots(): Promise<string[]>
  // The usual places a Steam library is, for the "Find it" button in Play
  steamLibrarySpots(): string[]
  // The player's Zomboid folder for the game found here, when it isn't the usual one (Linux:
  // Flatpak or Snap Steam, or the Windows game through Proton). null = the usual one
  gameDataFolder(gameDir: string, library: string): string | null
}
