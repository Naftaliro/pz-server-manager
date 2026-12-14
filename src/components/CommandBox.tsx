import { useState } from 'react'
import { Copy, CheckCircle } from 'lucide-react'

// A terminal command the user runs themselves (the app never runs sudo), with a copy button
export default function CommandBox({ command, label }: { command: string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText(command).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }).catch(() => undefined)
  }
  return (
    <div className="space-y-1">
      {label && <p className="text-xs text-pz-muted">{label}</p>}
      <div className="flex items-center gap-2 bg-pz-darker border border-pz-border rounded-md px-3 py-2">
        <code className="console-output text-pz-text select-text flex-1 break-all">{command}</code>
        <button onClick={copy} className="btn-ghost text-xs flex-shrink-0" title="Copy">
          {copied ? <CheckCircle size={12} className="text-pz-green" /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}
