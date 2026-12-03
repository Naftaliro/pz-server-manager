import { describe, it, expect } from 'vitest'
import { hostOS, platformFacts, joinPath, platformText, linuxFirewallCommands, parseOsRelease, distroFamily, libs32Advice } from './platform'

describe('which OS', () => {
  it('is Windows for win32 and Linux for the rest', () => {
    expect(hostOS('win32')).toBe('windows')
    expect(hostOS('linux')).toBe('linux')
    expect(hostOS('darwin')).toBe('linux')
  })

  it('knows what starts the server and where the data goes on each', () => {
    expect(platformFacts('windows').serverLauncher).toBe('StartServer64.bat')
    expect(platformFacts('linux').serverLauncher).toBe('start-server.sh')
    expect(platformFacts('linux').dataFolder).toBe('~/Zomboid')
    expect(platformFacts('linux').firewallHelper).toBe(false)
    expect(platformFacts('windows').firewallHelper).toBe(true)
  })

  it('uses the words people know on each', () => {
    expect(platformText('windows').startWithLogin).toMatch(/with Windows/)
    expect(platformText('linux').startWithLogin).toMatch(/when you log in/)
    expect(platformText('linux').startWithLogin).not.toMatch(/Windows/)
  })
})

describe('joinPath', () => {
  it('joins the way each OS writes paths', () => {
    expect(joinPath('windows', '%USERPROFILE%\\Zomboid\\', 'Server', 'a.ini')).toBe('%USERPROFILE%\\Zomboid\\Server\\a.ini')
    expect(joinPath('linux', '~/Zomboid/', 'Server', 'a.ini')).toBe('~/Zomboid/Server/a.ini')
    expect(joinPath('linux', 'Zomboid', 'Knox servers', 'Friday')).toBe('Zomboid/Knox servers/Friday')
  })
})

describe('linux firewall commands', () => {
  it('opens only the game ports, UDP, for ufw and firewalld', () => {
    const c = linuxFirewallCommands([16262, 16261, 16261])!
    expect(c.ufw).toBe('sudo ufw allow 16261,16262/udp')
    expect(c.firewalld).toBe('sudo firewall-cmd --permanent --add-port=16261/udp --add-port=16262/udp && sudo firewall-cmd --reload')
  })
  it('has nothing to say without real ports', () => {
    expect(linuxFirewallCommands([])).toBeNull()
    expect(linuxFirewallCommands([0, 70000, 1.5])).toBeNull()
  })
})

describe('32-bit libraries for SteamCMD', () => {
  const ubuntu = parseOsRelease('NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nID_LIKE=debian\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n')
  it('reads /etc/os-release', () => {
    expect(ubuntu).toEqual({ id: 'ubuntu', like: ['debian'], name: 'Ubuntu 24.04.1 LTS' })
    expect(parseOsRelease('')).toEqual({ id: '', like: [], name: undefined })
  })

  it('tells the distro families apart', () => {
    expect(distroFamily(ubuntu)).toBe('debian')
    expect(distroFamily(parseOsRelease('ID=linuxmint\nID_LIKE="ubuntu debian"'))).toBe('debian')
    expect(distroFamily(parseOsRelease('ID=fedora'))).toBe('fedora')
    expect(distroFamily(parseOsRelease('ID=nobara\nID_LIKE="rhel centos fedora"'))).toBe('fedora')
    expect(distroFamily(parseOsRelease('ID=arch'))).toBe('arch')
    expect(distroFamily(parseOsRelease('ID=endeavouros\nID_LIKE=arch'))).toBe('arch')
    // SteamOS says it's like Arch, but it has the libraries already
    expect(distroFamily(parseOsRelease('ID=steamos\nID_LIKE=arch'))).toBe('steamos')
    expect(distroFamily(parseOsRelease('ID="opensuse-tumbleweed"\nID_LIKE="opensuse suse"'))).toBe('suse')
    expect(distroFamily(parseOsRelease('ID=nixos'))).toBe('other')
  })

  it('gives the command for the distro, and never runs it itself', () => {
    expect(libs32Advice(ubuntu).command).toBe('sudo apt install lib32gcc-s1')
    expect(libs32Advice(parseOsRelease('ID=fedora')).command).toBe('sudo dnf install glibc.i686 libstdc++.i686')
    expect(libs32Advice(parseOsRelease('ID=arch')).message).toMatch(/multilib/)
    expect(libs32Advice(parseOsRelease('ID=arch')).command).toBe('sudo pacman -S lib32-gcc-libs')
    expect(libs32Advice(parseOsRelease('ID=steamos')).command).toBeUndefined()
    expect(libs32Advice(parseOsRelease('ID=nixos')).command).toBeUndefined()
    expect(libs32Advice(parseOsRelease('ID=nixos')).message).toMatch(/32-bit/)
  })
})
