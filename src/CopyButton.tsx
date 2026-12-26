import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState('')
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(''), 2000)
    return () => window.clearTimeout(timer)
  }, [feedback])
  async function copy() {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text)
      else {
        // A LAN address over HTTP may not expose the async clipboard API.
        const temp = document.createElement('textarea')
        const previous = document.activeElement
        temp.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none'
        temp.value = text
        document.body.appendChild(temp)
        try {
          temp.select()
          if (!document.execCommand('copy')) throw new Error()
        } finally {
          temp.remove()
          if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
        }
      }
      setFeedback('已复制')
    } catch { setFeedback('请手动复制') }
  }
  return <button type="button" className="ai-action" onClick={copy} title={label} aria-label={label}>
    {feedback === '已复制' ? <Check size={14} /> : <Copy size={14} />}
    <span aria-live="polite">{feedback || (label === '复制代码' ? label : '复制')}</span>
  </button>
}
