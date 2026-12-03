import { useEffect, useState } from 'react'
import { FolderOpen, HardDrive, Wrench, RefreshCw, Info, ExternalLink, CheckCircle, AlertCircle, Globe, Shield, Loader, KeyRound, Power } from 'lucide-react'
import { useAppStore } from '../store/useAppStore'
import InstallRunner from '../components/InstallRunner'
import { buildOfBranch, shortVersion, steamSwitchSteps } from '../../shared/gameVersion'
import PlayitSetup from '../components/PlayitSetup'
import { triggerManualUpdateCheck } from '../components/UpdateBanner'
import CopyDiagnosticsButton from '../components/CopyDiagnosticsButton'
import ModBackupsCard from '../components/ModBackupsCard'
import CommandBox from '../components/CommandBox'
import { isLinux, osText, fallbackServerDir, fallbackSteamCmdDir, linuxFirewallCommands } from '../lib/platform'

export default function AppSettings() {
  const { settings, setSettings, profiles } = useAppStore()
  const [installed, setInstalled] = useState<boolean | null>(null)
  const [version, setVersion] = useState('')
  const [mode, setMode] = useState<'install' | 'update'>('update')
  const [firewall, setFirewall] = useState<Awaited<ReturnType<typeof window.electronAPI.network.firewallStatus>> | null>(null)
  const [fwBusy, setFwBusy] = useState(false)
  const [fwMsg, setFwMsg] = useState('')
  const [serverUpdate, setServerUpdate] = useState<ServerUpdateInfo | null>(null)
  const [branches, setBranches] = useState<SteamBranchOption[] | null>(null)
  const [branchMsg, setBranchMsg] = useState('')
  const [apiKey, setApiKey] = useState(settings?.steamApiKey || '')
  useEffect(() => { setApiKey(settings?.steamApiKey || '') }, [settings?.steamApiKey])

  const serverDir = settings?.serverInstallPath || fallbackServerDir()
  const advanced = !!settings?.advancedMode

  const refreshInstalled = () => window.electronAPI.steamcmd.checkInstalled(serverDir).then(ok => {
    setInstalled(ok)
    setMode(ok ? 'update' : 'install')
  })

  useEffect(() => { refreshInstalled() }, [serverDir])
  const refreshFirewall = () => window.electronAPI.network.firewallStatus().then(setFirewall).catch(() => setFirewall(null))
  useEffect(() => { void refreshFirewall() }, [])
  const refreshUpdate = () => window.electronAPI.steamcmd.checkUpdate(serverDir).then(setServerUpdate).catch(() => undefined)
  useEffect(() => { void refreshUpdate() }, [serverDir, installed])
  // Steam's list of game versions, only once someone opens the advanced options
  useEffect(() => {
    if (!advanced || branches) return
    window.electronAPI.steamcmd.branches().then(r => setBranches(r.branches || [])).catch(() => setBranches([]))
  }, [advanced])

  const pickBranch = async (name: string) => {
    setBranchMsg('')
    const r = await window.electronAPI.steamcmd.chooseBranch(serverDir, name === serverUpdate?.branch ? '' : name)
    if (!r.success) { setBranchMsg(r.message || "Couldn't pick that."); return }
    // new servers default to the build the branch is
    await update({ buildVersion: buildOfBranch(name) })
    await refreshUpdate()
  }

  const allowFirewall = async () => {
    setFwBusy(true)
    setFwMsg('')
    const r = await window.electronAPI.network.addFirewallRule(serverDir)
    setFwBusy(false)
    await refreshFirewall()
    if (!r.success && r.message) setFwMsg(r.message)
  }

  const removeFirewall = async () => {
    setFwBusy(true)
    setFwMsg('')
    const r = await window.electronAPI.network.removeFirewallRule()
    setFwBusy(false)
    await refreshFirewall()
    if (!r.success && r.message) setFwMsg(r.message)
  }
  useEffect(() => { window.electronAPI.updater.getVersion().then(v => setVersion(v.version)).catch(() => undefined) }, [])

  const update = async (patch: Partial<NonNullable<typeof settings>>) => setSettings(await window.electronAPI.settings.set(patch))

  const pickServerDir = async () => {
    const folder = await window.electronAPI.dialog.openFolder()
    if (!folder) return
    const found = await window.electronAPI.fs.findServerBat(folder)
    const dir = found.success && found.path ? found.path : folder
    await update({ serverInstallPath: dir })
    // keep existing servers pointed at the same install
    for (const p of profiles) {
      if (p.serverInstallPath === dir) continue
      // latest copy from disk, so this doesn't undo changes made since the list was loaded
      const latest = (await window.electronAPI.profiles.get(p.id)) || p
      await window.electronAPI.profiles.save({ ...latest, serverInstallPath: dir })
    }
    useAppStore.getState().setProfiles(await window.electronAPI.profiles.list())
  }

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-2xl mx-auto space-y-4">
        <h1 className="text-xl font-semibold text-pz-text">App settings</h1>

        <div className="card p-5 space-y-4">
          <h3 className="section-title flex items-center gap-2"><HardDrive size={14} /> Game server files</h3>
          <div>
            <label className="label">Installed at</label>
            <div className="flex gap-2">
              <input value={serverDir} readOnly className="input" />
              <button onClick={pickServerDir} className="btn-outline flex-shrink-0" title="Change"><FolderOpen size={14} /></button>
            </div>
            <p className={`text-xs mt-1 flex items-center gap-1 ${installed ? 'text-pz-green' : 'text-pz-yellow'}`}>
              {installed === null ? '' : installed
                ? <><CheckCircle size={12} /> Server is installed</>
                : <><AlertCircle size={12} /> No server here yet</>}
            </p>
          </div>
          {serverUpdate?.installed && (
            <p className="text-xs text-pz-subtext">
              Game version <b className="text-pz-text">{shortVersion(serverUpdate.installedVersion) || `build ${serverUpdate.installed}`}</b>
              {' · '}{serverUpdate.branch === 'public' ? 'the normal version'
                : <span className="text-pz-blue">{serverUpdate.branchLabel.startsWith(shortVersion(serverUpdate.installedVersion) || '-') ? serverUpdate.branchLabel.replace(/^\S+\s*/, '') || serverUpdate.branchLabel : serverUpdate.branchLabel}</span>}
              <span className="text-pz-muted"> (Steam branch {serverUpdate.branch}, build {serverUpdate.installed})</span>
            </p>
          )}
          {serverUpdate?.branchMissing ? (
            <p className="text-xs flex items-center gap-1 text-pz-red">
              <AlertCircle size={12} /> Steam doesn't offer the "{serverUpdate.branch}" version anymore, so this install can't get updates. Pick another version below (Advanced).
            </p>
          ) : serverUpdate?.checked && (
            <p className={`text-xs flex items-center gap-1 ${serverUpdate.updateAvailable ? 'text-pz-yellow' : 'text-pz-green'}`}>
              {serverUpdate.updateAvailable
                ? <><AlertCircle size={12} /> A newer version is out{serverUpdate.latestVersion ? ` (${shortVersion(serverUpdate.latestVersion)})` : ''}, update it so friends on the new game version can join.</>
                : <><CheckCircle size={12} /> Up to date{serverUpdate.branch === 'public' ? ' with the latest game version' : ` on ${serverUpdate.branchLabel}`}</>}
            </p>
          )}
          {serverUpdate?.behindPublic && (
            <p className="text-xs text-pz-subtext flex items-start gap-1">
              <Info size={12} className="mt-0.5 flex-shrink-0 text-pz-blue" />
              Players on the normal version{serverUpdate.publicVersion ? ` (${shortVersion(serverUpdate.publicVersion)})` : ''} can't join servers on this install. {steamSwitchSteps(serverUpdate.branch)}
            </p>
          )}
          {serverUpdate?.chosenBranch && (
            <p className="text-xs text-pz-yellow flex items-center gap-1">
              <AlertCircle size={12} /> "Update server" switches it to {serverUpdate.chosenBranch === 'public' ? 'the normal version' : branches?.find(b => b.name === serverUpdate.chosenBranch)?.label || serverUpdate.chosenBranch}.
            </p>
          )}
          <button onClick={() => update({ askBeforeServerUpdate: settings?.askBeforeServerUpdate === false })} className="w-full flex items-center gap-3 text-left">
            <div className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 ${settings?.askBeforeServerUpdate !== false ? 'bg-pz-green' : 'bg-pz-border'}`}>
              <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-pz-text transition-transform ${settings?.askBeforeServerUpdate !== false ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </div>
            <div>
              <div className="text-sm text-pz-text">Ask before updating the game server</div>
              <div className="text-xs text-pz-muted">
                {settings?.askBeforeServerUpdate !== false
                  ? 'When the game gets an update, the server waits until you say so on its Overview. The worlds get backed up first.'
                  : 'Updates go in by themselves at the next daily or mod update restart, with a backup first. Crash restarts never update.'}
              </div>
            </div>
          </button>
          {settings?.steamManaged ? (
            <p className="text-xs text-pz-subtext">This server came from your Steam library, so Steam keeps it updated. Open Steam to update "Project Zomboid Dedicated Server".</p>
          ) : (<>
          <p className="text-xs text-pz-subtext">
            When the game gets an update on Steam, update the server too, otherwise nobody can join. Stop your servers first, every world on this install gets backed up before the update.
          </p>
          <InstallRunner
            key={`${serverDir}-${settings?.buildVersion}-${mode}-${serverUpdate?.chosenBranch || ''}`}
            steamcmdDir={settings?.steamcmdDir || fallbackSteamCmdDir()}
            serverDir={serverDir}
            buildVersion={settings?.buildVersion || 'b42'}
            mode={mode}
            onDone={() => { void refreshInstalled(); void refreshUpdate() }}
          />
          </>)}
        </div>

        <div className="card p-5 space-y-3">
          <h3 className="section-title flex items-center gap-2"><Globe size={14} /> Let friends join from anywhere</h3>
          <PlayitSetup />
        </div>

        {isLinux() || firewall?.unsupported ? <LinuxFirewallCard ports={firewall?.ports || []} /> : <div className="card p-5 space-y-3">
          <h3 className="section-title flex items-center gap-2"><Shield size={14} /> Windows Firewall</h3>
          {firewall?.upToDate ? (
            <>
              <p className="text-sm text-pz-green flex items-center gap-2">
                <CheckCircle size={14} /> The server is allowed through Windows Firewall
                {firewall.ports.length > 0 && !firewall.unknown && <span className="text-pz-subtext">(UDP {firewall.ports.join(', ')})</span>}
              </p>
              {firewall.anyRule && (
                <button onClick={removeFirewall} disabled={fwBusy} className="btn-ghost text-xs">
                  {fwBusy ? <Loader size={12} className="animate-spin" /> : null} Remove the rule (Windows will ask)
                </button>
              )}
            </>
          ) : (
            <>
              <p className="text-sm text-pz-subtext">
                {firewall?.oldRule
                  ? 'The rule from an older version opens every port of the server, including the admin console (RCON), to your network. Replace it with one that only opens the game ports.'
                  : firewall?.anyRule
                    ? "The rule doesn't cover all your servers' ports yet (they changed, or there's a new server). Update it so friends don't get blocked."
                    : "Windows blocks new programs from the network until you allow them. Do it once here and friends won't get blocked."}
              </p>
              <div className="flex items-center gap-2 flex-wrap">
                <button onClick={allowFirewall} disabled={fwBusy || !installed} className="btn-primary">
                  {fwBusy ? <Loader size={14} className="animate-spin" /> : <Shield size={14} />}
                  {firewall?.oldRule ? ' Replace the rule (Windows will ask)' : firewall?.anyRule ? ' Update the rule (Windows will ask)' : ' Allow the server (Windows will ask)'}
                </button>
                {firewall?.anyRule && (
                  <button onClick={removeFirewall} disabled={fwBusy} className="btn-ghost text-xs">Remove the rule</button>
                )}
              </div>
            </>
          )}
          {fwMsg && <p className="text-xs text-pz-yellow">{fwMsg}</p>}
        </div>}

        <div className="card p-5 space-y-3">
          <h3 className="section-title flex items-center gap-2"><KeyRound size={14} /> Steam Web API key (optional)</h3>
          <p className="text-sm text-pz-subtext">
            With your own key, installing a modpack also finds the mods each mod needs, even ones the pack forgot.
            Without one, the Mods tab still points out anything missing once the files are downloaded.
          </p>
          <div className="flex gap-2">
            <input
              type="password"
              value={apiKey}
              onChange={e => setApiKey(e.target.value)}
              onBlur={() => { if (apiKey.trim() !== (settings?.steamApiKey || '')) update({ steamApiKey: apiKey.trim() }) }}
              className="input font-mono"
              placeholder="Paste your key here"
            />
            <button
              onClick={() => window.electronAPI.shell.openExternal('https://steamcommunity.com/dev/apikey')}
              className="btn-outline flex-shrink-0 text-xs"
            >
              <ExternalLink size={12} /> Get a free key
            </button>
          </div>
          <p className="text-xs text-pz-muted">
            On Steam's page, any domain name works (for example "localhost"). The key stays on this PC and is only sent to Steam.
          </p>
        </div>

        <StartupCard />

        <ModBackupsCard />

        <div className="card p-5 space-y-3">
          <h3 className="section-title flex items-center gap-2"><Wrench size={14} /> Advanced mode</h3>
          <button onClick={() => update({ advancedMode: !advanced })} className="w-full flex items-center gap-3 text-left">
            <div className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 ${advanced ? 'bg-pz-green' : 'bg-pz-border'}`}>
              <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-pz-text transition-transform ${advanced ? 'translate-x-5' : 'translate-x-0.5'}`} />
            </div>
            <div>
              <div className="text-sm text-pz-text">Show advanced options</div>
              <div className="text-xs text-pz-muted">Mod IDs, ports, raw config files, launch modes and Build 41. Most people never need these.</div>
            </div>
          </button>

          {advanced && (
            <div className="pt-2 space-y-3 border-t border-pz-border">
              <div>
                <label className="label">Game version (Steam branch)</label>
                {branches === null ? (
                  <p className="text-xs text-pz-muted flex items-center gap-2"><Loader size={12} className="animate-spin" /> Asking Steam which versions it has...</p>
                ) : branches.length === 0 ? (
                  <p className="text-xs text-pz-yellow">Couldn't ask Steam which versions it has. Check your internet connection.</p>
                ) : (
                  <select
                    value={serverUpdate?.chosenBranch || serverUpdate?.branch || (settings?.buildVersion === 'b41' ? 'legacy41' : 'public')}
                    onChange={e => pickBranch(e.target.value)}
                    className="input"
                  >
                    {branches.filter(b => !b.pwdRequired).map(b => (
                      <option key={b.name} value={b.name}>
                        {b.name === 'public' ? 'Latest (normal version)' : b.label}{b.version && !b.label.startsWith(shortVersion(b.version) || '-') ? ` · ${shortVersion(b.version)}` : ''}{b.description && b.name !== 'public' && !/fall-?back/i.test(b.description) ? ` · ${b.description}` : ''}
                      </option>
                    ))}
                    {serverUpdate?.branchMissing && <option value={serverUpdate.branch}>{serverUpdate.branch} (gone from Steam)</option>}
                  </select>
                )}
                {branchMsg && <p className="text-xs text-pz-red mt-1">{branchMsg}</p>}
                <p className="text-xs text-pz-muted mt-1">
                  Which version of the game this install runs. Players need the same one. Picking another one switches the install on the next "Update server" (every world on it is backed up first), and sets the default for new servers.
                </p>
              </div>
              <div>
                <label className="label">SteamCMD folder</label>
                <div className="flex gap-2">
                  <input value={settings?.steamcmdDir || ''} onChange={e => update({ steamcmdDir: e.target.value })} className="input" />
                  <button
                    onClick={async () => { const f = await window.electronAPI.dialog.openFolder(); if (f) update({ steamcmdDir: f }) }}
                    className="btn-outline flex-shrink-0"
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>
              </div>
              <button onClick={() => window.electronAPI.shell.openAppData()} className="btn-outline text-xs">
                <FolderOpen size={12} /> Open app data folder
              </button>
            </div>
          )}
        </div>

        <div className="card p-5 space-y-3">
          <h3 className="section-title flex items-center gap-2"><Info size={14} /> About</h3>
          <p className="text-sm text-pz-subtext">Knox Launcher {version && `v${version}`}</p>
          <p className="text-xs text-pz-muted">Something not working? Copy the diagnostics and paste them into your report. Passwords, IPs and Steam IDs are left out.</p>
          <div className="flex gap-2 flex-wrap">
            <button onClick={() => triggerManualUpdateCheck?.()} className="btn-outline text-xs"><RefreshCw size={12} /> Check for app updates</button>
            <button onClick={() => window.electronAPI.shell.openExternal('https://pzwiki.net/wiki/Dedicated_server')} className="btn-outline text-xs"><ExternalLink size={12} /> PZ server wiki</button>
            <CopyDiagnosticsButton />
            <button onClick={() => window.electronAPI.shell.openExternal('https://github.com/Naftaliro/pz-server-manager/issues/new')} className="btn-outline text-xs"><ExternalLink size={12} /> Report a problem</button>
          </div>
        </div>
      </div>
    </div>
  )
}

// Linux: the app doesn't touch the firewall (that takes root). Most desktops don't have one on,
// so this only says what to run for the two common ones if you do
function LinuxFirewallCard({ ports }: { ports: number[] }) {
  const cmds = linuxFirewallCommands(ports)
  return (
    <div className="card p-5 space-y-3">
      <h3 className="section-title flex items-center gap-2"><Shield size={14} /> Firewall</h3>
      <p className="text-sm text-pz-subtext">
        Most Linux desktops don't block the server, so there's usually nothing to do here. If you turned on a firewall,
        open the game ports{ports.length > 0 && <> (UDP {ports.join(', ')})</>} with the one you use. It asks for your password,
        the app never does this for you.
      </p>
      {cmds && (
        <>
          <CommandBox label="ufw (Ubuntu, Mint, Pop!_OS)" command={cmds.ufw} />
          <CommandBox label="firewalld (Fedora, openSUSE)" command={cmds.firewalld} />
        </>
      )}
    </div>
  )
}

// Start with Windows (on Linux: when you log in), so servers set to "Start when Knox Launcher
// opens" come back after a reboot
function StartupCard() {
  const { profiles, openServer } = useAppStore()
  const [on, setOn] = useState<boolean | null>(null)
  // a copy running from a temp folder can't start with Windows (it's gone next login)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    window.electronAPI.system.startWithWindows().then(setOn).catch(() => undefined)
    window.electronAPI.system.startupProblem().then(setProblem).catch(() => undefined)
  }, [])
  const autoServers = profiles.filter(p => p.startWithApp)

  return (
    <div className="card p-5 space-y-3">
      <h3 className="section-title flex items-center gap-2"><Power size={14} /> Startup</h3>
      <button onClick={async () => setOn(await window.electronAPI.system.startWithWindows(!on))} disabled={on === null || (!!problem && !on)} className="w-full flex items-center gap-3 text-left disabled:opacity-60">
        <div className={`w-10 h-5 rounded-full relative transition-colors flex-shrink-0 ${on ? 'bg-pz-green' : 'bg-pz-border'}`}>
          <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-pz-text transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </div>
        <div>
          <div className="text-sm text-pz-text">{osText().startWithLogin}</div>
          <div className="text-xs text-pz-muted">It opens minimized when you log in. Daily restarts and mod update restarts only happen while the app is open.</div>
        </div>
      </button>
      {problem && !on && <p className="text-xs text-pz-yellow">{problem}</p>}
      <p className="text-xs text-pz-subtext">
        {autoServers.length > 0
          ? <>Starts by itself when the app opens: {autoServers.map((p, i) => <span key={p.id}>{i > 0 && ', '}<button onClick={() => openServer(p.id, 'settings')} className="text-pz-green underline">{p.name}</button></span>)}.</>
          : 'No server starts by itself yet. Turn on "Start when Knox Launcher opens" in a server\'s Settings tab.'}
      </p>
    </div>
  )
}
