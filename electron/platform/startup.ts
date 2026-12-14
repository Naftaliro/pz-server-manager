// Starting the app when the user logs in, so servers set to "Start when Knox Launcher opens"
// come back after a reboot. Windows: a value in HKCU\...\Run (see ipc/startup.ts). Linux: an
// XDG autostart entry in ~/.config/autostart, which every desktop starts at login (Steam
// Deck's desktop mode too)

import { app } from 'electron'
import { execFile } from 'child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'fs'
import { join } from 'path'
import os from 'os'
import { STARTUP_ARG, RUN_KEY, RUN_VALUE, parseRunKey, runKeyPlan, startupProblem, type RunValue } from '../ipc/startup'
import { AUTOSTART_FILE, autostartEntry, autostartExec } from './linuxCore'
import { IS_WINDOWS, HOST_OS } from './index'

// The file that starts this copy: inside an AppImage the running program is in a temporary
// mount that's gone after it closes, the AppImage itself is what to start
export function selfExe(): string {
  return (!IS_WINDOWS && process.env.APPIMAGE) || app.getPath('exe')
}

function tempFolders(): string[] {
  return [os.tmpdir(), app.getPath('temp'), process.env.TEMP, process.env.TMP, ...(IS_WINDOWS ? [] : ['/tmp', '/var/tmp'])].filter((d): d is string => !!d)
}

// why this copy can't start at login (it runs from a temp folder), null when it can
export function loginStartProblem(): string | null {
  return startupProblem(selfExe(), tempFolders(), HOST_OS)
}

// ── Windows ──────────────────────────────────────────────────────────────────

function readRunKey(): Promise<RunValue[]> {
  return new Promise((resolve) => {
    execFile('reg.exe', ['query', RUN_KEY], { windowsHide: true, timeout: 10000 }, (err, stdout) => resolve(err ? [] : parseRunKey(String(stdout))))
  })
}

async function runKeyNow() {
  return runKeyPlan(await readRunKey(), app.getPath('exe'), existsSync)
}

async function setStartWithWindows(on: boolean): Promise<boolean> {
  const exe = app.getPath('exe')
  const plan = await runKeyNow()
  for (const name of plan.remove) app.setLoginItemSettings({ openAtLogin: false, name, path: exe, args: [STARTUP_ARG] })
  // the folder won't be there next login, the Startup card says why
  if (on && startupProblem(exe, tempFolders())) return false
  app.setLoginItemSettings({ openAtLogin: on, name: RUN_VALUE, path: exe, args: [STARTUP_ARG] })
  return (await runKeyNow()).on
}

// ── Linux ────────────────────────────────────────────────────────────────────

function autostartPath(): string {
  const config = process.env.XDG_CONFIG_HOME || join(process.env.HOME || os.homedir(), '.config')
  return join(config, 'autostart', AUTOSTART_FILE)
}

function readAutostart(): string | null {
  try { return readFileSync(autostartPath(), 'utf-8') } catch { return null }
}

function autostartOn(): boolean {
  const entry = readAutostart()
  return !!entry && !/^Hidden\s*=\s*true/mi.test(entry) && autostartExec(entry) === selfExe()
}

function setAutostart(on: boolean): boolean {
  const file = autostartPath()
  if (on) {
    if (loginStartProblem()) return false
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, autostartEntry(selfExe(), [STARTUP_ARG]), 'utf-8')
  } else if (existsSync(file)) {
    // only the app's own entry: it's the app's file name, but still
    if (/^Name=Knox Launcher$/m.test(readAutostart() || '')) unlinkSync(file)
  }
  return autostartOn()
}

// ── Both ─────────────────────────────────────────────────────────────────────

// No argument: just read it
export async function startAtLogin(on?: boolean): Promise<boolean> {
  if (!IS_WINDOWS) return typeof on === 'boolean' ? setAutostart(on) : autostartOn()
  if (typeof on === 'boolean') return setStartWithWindows(on)
  return (await runKeyNow()).on
}

// A value an older version wrote gets the new name (and this exe, after the rename). Windows
// only: Linux copies never had an older one
export async function migrateLoginStart(): Promise<void> {
  if (!IS_WINDOWS || !app.isPackaged) return
  const plan = await runKeyNow()
  if (plan.migrate) await setStartWithWindows(true)
}
