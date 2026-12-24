import { useEffect, useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { IconButton } from './ui'

// The expensive atmosphere and terrain live in horizon.webp. This layer only
// repaints points of light while the sky is in view and the tab is visible.
export function NightSky({ controls = true }: { controls?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [paused, setPaused] = useState(() => localStorage.getItem('starship-still') === '1')
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [phase, setPhase] = useState(() => {
    const h = new Date().getHours()
    return h >= 6 && h < 9 ? 'dawn' : h >= 9 && h < 16 ? 'day' : h >= 16 && h < 20 ? 'dusk' : 'night'
  })
  useEffect(() => {
    const update = () => {
      const h = new Date().getHours()
      setPhase(h >= 6 && h < 9 ? 'dawn' : h >= 9 && h < 16 ? 'day' : h >= 16 && h < 20 ? 'dusk' : 'night')
    }
    const timer = window.setInterval(update, 60_000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduced(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const still = reduced || paused
    const stars = Array.from({ length: 270 }, (_, i) => {
      const rand = (seed: number) => {
        const v = Math.sin(i * 35.1 + seed * 17.12) * 10726.473
        return v - Math.floor(v)
      }
      return { x: rand(8), y: rand(2), depth: rand(3) ** 2, phase: rand(14) * Math.PI * 2 }
    })
    const glow = document.createElement('canvas')
    glow.width = glow.height = 40
    const brush = glow.getContext('2d')!
    const light = brush.createRadialGradient(20, 20, 0, 20, 20, 20)
    light.addColorStop(0, '#fff')
    light.addColorStop(.14, '#e0edff')
    light.addColorStop(.24, '#addaff88')
    light.addColorStop(.44, '#65a3ff23')
    light.addColorStop(1, '#4689ff00')
    brush.fillStyle = light
    brush.fillRect(0, 0, 40, 40)
    let width = 0, height = 0, density = 0, id = 0, time = 0, last = 0
    let inView = false, aimX = 0, aimY = 0, x = 0, y = 0
    let pointerX = -1000, pointerY = -1000, lastWave = 0
    const waves: { x: number; y: number; born: number }[] = []
    const draw = () => {
      ctx.clearRect(0, 0, width, height)
      for (let i = 0; i < density; i++) {
        const { x: u, y: v, phase, depth } = stars[i]
        const wave = time * (.29 + depth * .95) + phase
        const size = 3.4 + depth * 8.5
        const baseX = u * width + (x * 19 + Math.sin(wave * .38) * 5) * depth
        const baseY = v * height + (y * 14 + Math.cos(wave * .31) * 3) * depth
        let sx = baseX, sy = baseY
        const dx = baseX - pointerX, dy = baseY - pointerY
        const distance = Math.hypot(dx, dy)
        const wake = Math.max(0, 1 - distance / 220)
        const pulse = Math.sin(distance * .055 - time * 7.8) * wake * wake * 7
        if (distance < 220) {
          sx += dx / Math.max(distance, 1) * pulse
          sy += dy / Math.max(distance, 1) * pulse
        }
        ctx.globalAlpha = (.36 + .23 * Math.cos(wave) + depth * .28) * (1 - v ** 3)
        ctx.drawImage(glow, sx - size / 2, sy - size / 2, size, size)
      }
      ctx.save()
      ctx.globalCompositeOperation = 'screen'
      for (let i = waves.length - 1; i >= 0; i--) {
        const wave = waves[i]
        const age = (performance.now() - wave.born) / 1800
        if (age >= 1) { waves.splice(i, 1); continue }
        const radius = age * 255
        const alpha = (1 - age) ** 1.7 * .34
        ctx.globalAlpha = alpha
        ctx.strokeStyle = '#a9d7ff'
        ctx.lineWidth = 1.15 - age * .45
        for (let ring = 0; ring < 4; ring++) {
          ctx.beginPath()
          ctx.arc(wave.x, wave.y, Math.max(1, radius - ring * 21), 0, Math.PI * 2)
          ctx.stroke()
        }
      }
      ctx.restore()
      ctx.globalAlpha = 1
      if (still) return
      // Occasional trails have a brief acceleration and a long fade, never a loop of lines.
      const cycle = Math.floor((time + .43) / 9)
      const t = ((time + .43) % 9) / 1.65
      if (t < 1) {
        const sx = width * ([.34, .89, .26, .77][cycle % 4] - t * .19)
        const sy = height * (.08 + t * .4)
        const length = Math.min(125, width * .16)
        const tail = ctx.createLinearGradient(sx, sy, sx + length, sy - length * .35)
        tail.addColorStop(0, '#ecf7ff')
        tail.addColorStop(.25, '#b7d9ff77')
        tail.addColorStop(1, '#a3caff00')
        ctx.globalAlpha = Math.sin(t * Math.PI) ** 2 * .84
        ctx.beginPath()
        ctx.moveTo(sx, sy)
        ctx.lineTo(sx + length, sy - length * .35)
        ctx.strokeStyle = tail
        ctx.lineWidth = 1
        ctx.stroke()
        ctx.drawImage(glow, sx - 8, sy - 8, 16, 16)
        ctx.globalAlpha = 1
      }
    }
    const frame = (now: number) => {
      const delta = now - last
      if (delta >= (width < 700 ? 33 : 16)) {
        last = now
        const dt = Math.min(delta, 80) / 1000
        time += dt
        const factor = 1 - Math.exp(-dt * 4.7)
        x += (aimX - x) * factor
        y += (aimY - y) * factor
        draw()
      }
      id = requestAnimationFrame(frame)
    }
    const sync = () => {
      cancelAnimationFrame(id)
      if (!still && inView && !document.hidden) {
        last = performance.now()
        id = requestAnimationFrame(frame)
      }
    }
    const resize = () => {
      const ratio = Math.min(devicePixelRatio || 1, 2)
      width = canvas.clientWidth
      height = canvas.clientHeight
      density = Math.min(stars.length, Math.round(width * .155))
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      draw()
    }
    const pointer = (e: PointerEvent) => {
      if (!inView || e.pointerType === 'touch') return
      const rect = canvas.getBoundingClientRect()
      pointerX = e.clientX - rect.left
      pointerY = e.clientY - rect.top
      aimX = pointerX / innerWidth - .5
      aimY = pointerY / innerHeight - .5
      const now = performance.now()
      if (now - lastWave > 95 && pointerY >= 0 && pointerY <= height) {
        waves.push({ x: pointerX, y: pointerY, born: now })
        lastWave = now
      }
    }
    const reset = () => { aimX = aimY = 0; pointerX = pointerY = -1000 }
    const observer = new ResizeObserver(resize)
    const intersection = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      sync()
    })
    resize()
    observer.observe(canvas)
    if (!still) {
      intersection.observe(canvas)
      document.addEventListener('visibilitychange', sync)
      window.addEventListener('pointermove', pointer, {passive: true})
      document.documentElement.addEventListener('pointerleave', reset)
    }
    return () => {
      cancelAnimationFrame(id)
      observer.disconnect()
      intersection.disconnect()
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pointermove', pointer)
      document.documentElement.removeEventListener('pointerleave', reset)
    }
  }, [paused, reduced])
  return (
    <div className="sky" data-time-phase={phase}>
      <canvas aria-hidden="true" ref={ref} className="hero-particles" />
      {controls && !reduced && (
        <IconButton title={paused ? '播放星空动效' : '暂停星空动效'} className="motion-toggle"
          onClick={() => {
            localStorage.setItem('starship-still', paused ? '0' : '1')
            setPaused(!paused)
          }}>
          {paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
        </IconButton>
      )}
    </div>
  )
}
