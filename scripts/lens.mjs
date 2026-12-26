// Offline artwork for the homepage. Run with node scripts/lens.mjs.
import { chromium } from 'playwright'
import { writeFile } from 'node:fs/promises'

function render(scale) {
  const width = scale * 12, height = scale * 6
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  const pixels = ctx.createImageData(width, height)
  const ease = x => (x = Math.max(0, Math.min(1, x)), x * x * (3 - 2 * x))
  const mix = (a, b, t) => a + (b - a) * t
  const bell = x => Math.exp(-x * x)
  let seed = 19651
  function rand() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const map = Float32Array.from({ length: 512 * 512 }, rand)
  function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y)
    const a = xi & 511, b = (xi + 1) & 511, c = (yi & 511) * 512, d = ((yi + 1) & 511) * 512
    const u = ease(x - xi), v = ease(y - yi)
    return mix(mix(map[c + a], map[c + b], u), mix(map[d + a], map[d + b], u), v)
  }

  // Tabulate rays around a non-rotating black hole. In units G = c = M = 1,
  // the inverse radius u along each ray obeys u'' = 3u² - u.
  const steps = 768, density = 650, stride = steps * 2 + 2
  const h = Math.PI / steps
  const rays = new Float32Array(7 * density * stride)
  for (let i = 1; i < 7 * density; i++) {
    let u = 0, v = density / (Math.sqrt(27) * i)
    for (let j = 0; j < stride && u >= 0; j++) {
      rays[i * stride + j] = Math.min(u, .5)
      if (u >= .5) continue
      v += .5 * h * u * (3 * u - 1)
      u += h * v
      v += .5 * h * u * (3 * u - 1)
    }
  }
  const inclination = .147
  const blur = document.createElement('canvas')
  blur.width = width
  blur.height = height
  const glow = blur.getContext('2d')
  for (let i = 0; i < width * height; i++) {
    const X = (i % width + .5 - width / 2) / scale
    const Y = (Math.floor(i / width) + .5 - height / 2) / scale
    const x = X * .997 - Y * .0774, y = Y * .997 + X * .0774
    const r = Math.hypot(x, y)
    const a = Math.atan2(inclination * r, y)
    const doppler = .086 + .94 * ((1 + x / r) * .5) ** 1.5
    const u = r * density, f = u % 1
    let red = 0, green = 0, blue = 0
    for (let side = 0; side < 2; side++) {
      const t = a / h + side * steps
      const s = Math.floor(u) * stride + Math.floor(t)
      const q = mix(mix(rays[s], rays[s + 1], t % 1), mix(rays[s + stride], rays[s + stride + 1], t % 1), f)
      if (q < .022 || q > .202) continue
      const radius = 1 / q
      const front = side === 0 ? Math.cos(a) : -Math.cos(a)
      const swirl = x / r * Math.sin(a) + .2 * Math.cos(a)
      const d = radius - 6
      const theta = swirl + d * .45
      const grain = rand() + rand() - 1
      const l = radius + .17 * (noise(3 * theta, d * 1.3) - .5) + .042 * (noise(theta * 16, d * 7) - .5)
      const gas = .48 + .35 * noise(theta, l * 2) + .23 * noise(theta * 3, l * 6.6)
        + .24 * noise(theta * 9, l * 31) + .18 * noise(theta * 25, l * 72) + .13 * grain
      const streaks = (.38 + .62 * gas ** 3.7) * (1 + .09 * Math.sin(l * 37 + theta))
      const core = ease((d + .4) * 1.12) * Math.pow(6 / radius, 2.43)
      const boost = mix(doppler, .51 + .32 * x / r, ease(front * 1.3)) *
        (1.06 - .26 * front) * (1 + .48 * bell(y / r * 3))
      const flux = core * streaks * boost * (side ? .83 : 1)
      const white = bell((l - 6.3) / 1.29)
      const cold = ease(.45 + front * 1.18)
      red += flux * mix(mix(206, 85, cold), 255, white)
      green += flux * mix(mix(125, 239, cold), 262, white)
      blue += flux * mix(mix(207, 322, cold), 290, white)
    }
    const ring = (bell((r - 1.014) * 266) * 182 + 9 * bell((r - 1.014) * 65)
      + 12 * bell((r - 1.047) * 23) + 3 * bell((r - 1.04) * 6)) * (doppler + .18)
    const mist = ease((r - .93) * 7) * bell((r - 1.42) / .82) * (5 + noise(x * 3, y * 3) * 6)
    const fade = ease((6 - Math.abs(X)) * .65) * ease(3 - Math.abs(Y))
    const level = v => (v < 128 ? v : 255 - 127 * Math.exp((128 - v) / 127)) * fade
    pixels.data[i * 4] = level(red + ring * .62 + mist)
    pixels.data[i * 4 + 1] = level(green + ring * .85 + mist * .86)
    pixels.data[i * 4 + 2] = level(blue + ring * 1.12 + mist * 1.62)
    pixels.data[i * 4 + 3] = 255
  }
  ctx.putImageData(pixels, 0, 0)
  glow.drawImage(canvas, 0, 0)
  ctx.globalCompositeOperation = 'screen'
  for (const [radius, opacity] of [[.012, .15], [.06, .21], [.21, .22], [.55, .19]]) {
    ctx.filter = `blur(${scale * radius}px)`
    ctx.globalAlpha = opacity
    ctx.drawImage(blur, 0, 0)
  }
  return canvas.toDataURL('image/webp', .965).split(',')[1]
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL })
try {
  const page = await browser.newPage()
  const bytes = Buffer.from(await page.evaluate(render, Number(process.env.SCALE || 240)), 'base64')
  await writeFile(process.env.TARGET || 'public/lens.webp', bytes)
  console.log('lens.webp', bytes.length)
} finally { await browser.close() }
