import { describe, it, expect } from 'vitest'
import { scrubIps } from './scrubIps'

describe('hiding public IPs in diagnostics', () => {
  it('masks a public address', () => {
    expect(scrubIps('address: 81.2.69.160 port 16261')).toBe('address: <public ip> port 16261')
  })

  it('keeps private and loopback addresses', () => {
    expect(scrubIps('lan 192.168.1.20, 10.0.0.5, 172.20.1.1, 127.0.0.1')).toBe('lan 192.168.1.20, 10.0.0.5, 172.20.1.1, 127.0.0.1')
  })

  it('keeps version numbers that look like addresses', () => {
    expect(scrubIps('game version 42.12.3.1')).toBe('game version 42.12.3.1')
    expect(scrubIps('build=42.13.0.1')).toBe('build=42.13.0.1')
  })

  it('keeps the WSL kernel version', () => {
    const line = 'linux: Ubuntu 26.04.1 LTS (kernel 6.6.87.2-microsoft-standard-WSL2) x64'
    expect(scrubIps(line)).toBe(line)
  })
})
