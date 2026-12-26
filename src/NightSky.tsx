import { useEffect, useRef, useState, type RefObject } from 'react'
import { Pause, Play } from 'lucide-react'
import { IconButton } from './ui'
import { orbitLayer } from './orbit'

const staticScene = '(prefers-reduced-motion: reduce), (forced-colors: active)'
const motionKey = 'starship-still'

function localPhase() {
  const h = new Date().getHours()
  return h >= 6 && h < 9 ? 'dawn' : h >= 9 && h < 16 ? 'day' : h >= 16 && h < 20 ? 'dusk' : 'night'
}

export function NightSky({ scene = 'orbit', anchor }: {
  scene?: 'orbit' | 'horizon'
  anchor?: RefObject<HTMLDivElement | null>
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const lensRef = useRef<HTMLDivElement>(null)
  const setMotion = useRef<((enabled: boolean) => void) | null>(null)
  const [paused, setPaused] = useState(() => localStorage.getItem(motionKey) === '1')
  const [reduced, setReduced] = useState(() => matchMedia(staticScene).matches)
  const [phase, setPhase] = useState(localPhase)
  useEffect(() => {
    const update = () => setPhase(localPhase())
    const timer = window.setInterval(update, 60_000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  useEffect(() => {
    const query = matchMedia(staticScene)
    const change = () => setReduced(query.matches)
    query.addEventListener('change', change)
    change()
    return () => query.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === motionKey || event.key === null)) {
        setPaused(localStorage.getItem(motionKey) === '1')
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const lens = lensRef.current
    const slot = anchor?.current
    const orbit = lens && orbitLayer(ctx)
    let moving = false
    let cx = 0, cy = 0, radius = 0
    const stars = Array.from({ length: lens ? 630 : 270 }, (_, i) => {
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
    let lastWave = -Infinity
    const waves: { x: number; y: number; born: number }[] = []
    const draw = () => {
      ctx.clearRect(0, 0, width, height)
      if (orbit) orbit(cx, cy, radius, time)
      while (waves.length && time - waves[0].born >= 1.3) waves.shift()
      for (let i = 0; i < density; i++) {
        const { x: u, y: v, phase, depth } = stars[i]
        const wave = time * (.29 + depth * .95) + phase
        const size = lens ? 2.1 + depth * 5.1 : 3.4 + depth * 8.5
        const baseX = u * width + (x * 19 + Math.sin(wave * .38) * 5) * depth
        const baseY = v * height + (y * 14 + Math.cos(wave * .31) * 3) * depth
        let sx = baseX, sy = baseY
        let glint = 0
        // Each wave dissipates where the pointer passed, even after it moves away.
        for (const crest of waves) {
          const ax = baseX - crest.x, ay = baseY - crest.y
          const age = (time - crest.born) / 1.3
          const distance = Math.sqrt(ax * ax + ay * ay) || 1
          const delta = (distance - age * 260) / 36
          if (Math.abs(delta) > 2.5) continue
          const wake = Math.exp(-delta * delta) * (1 - age)
          const displacement = wake * delta * 9 / distance
          sx += ax * displacement
          sy += ay * displacement
          glint += wake * .4
        }
        if (lens && (sx - cx) ** 2 + (sy - cy) ** 2 < (radius * 1.02) ** 2) continue
        const energy = .36 + .23 * Math.cos(wave) + depth * .28
        ctx.globalAlpha = Math.min(1, (lens ? energy * .67 : energy) * (1 - v ** 3) + glint)
        ctx.drawImage(glow, sx - size / 2, sy - size / 2, size, size)
      }
      ctx.globalAlpha = 1
      if (!moving || scene !== 'horizon') return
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
      if (delta >= (width < 700 || time - lastWave > 1.45 ? 32 : 16)) {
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
      if (moving && inView && !document.hidden) {
        last = performance.now()
        id = requestAnimationFrame(frame)
      }
    }
    const resize = () => {
      width = canvas.clientWidth
      height = canvas.clientHeight
      if (!width || !height) return
      // The detailed disk stays at native resolution. Limit only the moving layer.
      const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(2_400_000 / (width * height)))
      density = Math.min(stars.length, Math.round(width * (lens ? .38 : .155)))
      if (lens && slot) {
        // The layout reserves one slot. Keep the disk, shadow and particles
        // concentric when the grid switches between columns and rows.
        const scene = slot.getBoundingClientRect()
        const area = canvas.getBoundingClientRect()
        cx = scene.left + scene.width * .5 - area.left
        cy = scene.top + scene.height * .5 - area.top
        radius = Math.min(scene.width * .23, scene.height * .29)
        lens.style.left = `${cx}px`
        lens.style.top = `${cy}px`
        // scripts/lens.mjs renders a 12 × 6 field in units of shadow radii.
        lens.style.width = `${radius * 12}px`
      }
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0)
      draw()
    }
    const pointer = (e: PointerEvent) => {
      if (!moving || !inView || e.pointerType === 'touch') return
      const rect = canvas.getBoundingClientRect()
      const px = e.clientX - rect.left, py = e.clientY - rect.top
      if (py < 0 || py > height) return reset()
      aimX = px / width - .5
      aimY = py / height - .5
      if (time - lastWave > .095) {
        waves.push({ x: px, y: py, born: time })
        lastWave = time
      }
    }
    const reset = () => { aimX = aimY = 0 }
    const observer = new ResizeObserver(resize)
    const intersection = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting
      sync()
    })
    resize()
    observer.observe(canvas)
    if (slot) observer.observe(slot)
    intersection.observe(canvas)
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('pointermove', pointer, {passive: true})
    document.documentElement.addEventListener('pointerleave', reset)
    // Pause the same clock and canvas instead of reseeding the scene.
    setMotion.current = (enabled) => {
      moving = enabled
      sync()
    }
    return () => {
      setMotion.current = null
      cancelAnimationFrame(id)
      observer.disconnect()
      intersection.disconnect()
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('pointermove', pointer)
      document.documentElement.removeEventListener('pointerleave', reset)
    }
  }, [scene, anchor])
  useEffect(() => {
    setMotion.current?.(!paused && !reduced)
  }, [paused, reduced, scene])
  return (
    <div className={`sky ${scene}`} data-time-phase={phase} data-static={paused || reduced ? 'true' : 'false'}>
      {scene === 'orbit' && <div aria-hidden="true" ref={lensRef} className="lens" />}
      <canvas aria-hidden="true" ref={ref} className="hero-particles" />
      {scene === 'orbit' && !reduced && (
        <IconButton title={paused ? '播放星空动效' : '暂停星空动效'} className="motion-toggle"
          onClick={() => {
            localStorage.setItem(motionKey, paused ? '0' : '1')
            setPaused(!paused)
          }}>
          {paused ? <Play size={14} fill="currentColor" /> : <Pause size={14} fill="currentColor" />}
        </IconButton>
      )}
    </div>
  )
}
