// Masks public IPv4 addresses in text that may get pasted into a public issue (Copy diagnostics).
// Private and loopback addresses stay, they say nothing about who you are. Version numbers look
// like IPs too (a game version 42.12.3.1, a WSL kernel 6.6.87.2), so anything labelled as a
// version, build or kernel is kept.

export const isPrivateIp = (ip: string) =>
  /^(10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)

export function scrubIps(text: string): string {
  return text.replace(/\b(\d{1,3}\.){3}\d{1,3}\b/g, (ip, _octet, offset: number, all: string) =>
    isPrivateIp(ip) || /(version|build|kernel|v)[\s:=]*$/i.test(all.slice(Math.max(0, offset - 12), offset)) ? ip : '<public ip>')
}
