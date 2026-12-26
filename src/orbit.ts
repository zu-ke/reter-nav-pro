// All lengths in this layer use the apparent radius of the shadow as one unit.
// The expensive light paths live in lens.webp. Only highlights and dust move.
const tau = Math.PI * 2
const laneCount = 38

function random(n: number) {
  const v = Math.sin(n * 763.43) * 39871.311
  return v - Math.floor(v)
}

function gasLane(i: number) {
  const path = new Path2D()
  const depth = random(i + 15) ** 1.5
  const h = 1.285 + .45 * depth
  const r = 1.41 + .91 * depth
  const y = .14 + .22 * depth
  // Foreshortened near side, lensed far side, and the secondary arc beneath.
  if (i % 3 === 0) {
    path.moveTo(3.5, y - .17)
    path.bezierCurveTo(1.7, y + .09, -1.7, y + .09, -3.5, y - .17)
  } else if (i % 3 === 1) {
    path.moveTo(-r, .07)
    path.bezierCurveTo(-r * .69, -.03, -h * .89, -h, 0, -h)
    path.bezierCurveTo(h * .89, -h, r * .69, -.03, r, .07)
  } else {
    path.arc(0, 0, 1.16 + depth * .36, .16, Math.PI - .16)
  }
  return {
    path, offset: random(i + 53) * 6, speed: .39 + random(i + 119) * .58,
    width: .003 + .011 * random(i + 101), length: .12 + .41 * random(i + 289),
  }
}

export function orbitLayer(ctx: CanvasRenderingContext2D) {
  const lanes = Array.from({ length: laneCount }, (_, i) => gasLane(i))
  const dust = Array.from({ length: 560 }, (_, i) => ({
    phase: random(i + 301) * tau,
    distance: 1.025 + 4.8 * random(i + 1329) ** 1.3,
    speed: .04 + .19 * random(i + 833),
    energy: random(i + 42) ** 4,
  }))

  return (x: number, y: number, radius: number, time: number) => {
    if (!radius) return
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(-.0775)
    ctx.scale(radius, radius)
    ctx.lineCap = 'round'
    ctx.globalCompositeOperation = 'screen'
    ctx.strokeStyle = '#bee4ff'
    for (const p of dust) {
      const d = p.distance
      const angle = p.phase + time * p.speed / (d * Math.sqrt(d))
      const u = Math.cos(angle), v = Math.sin(angle)
      const len = .003 + p.energy ** 3 * .058
      ctx.globalAlpha = (.13 + .52 * p.energy) * Math.min(1, (5.83 - d) / 2) *
        (.78 + .22 * Math.cos(time * 1.3 + p.phase * 9))
      ctx.lineWidth = (.39 + p.energy * .54) / radius
      ctx.beginPath()
      ctx.moveTo(d * u, d * v)
      ctx.lineTo(d * u - len * v, d * v + len * u)
      ctx.stroke()
    }
    ctx.strokeStyle = '#e6faff'
    for (const lane of lanes) {
      ctx.globalAlpha = .046 + .045 * Math.sin(time * lane.speed * 3 + lane.offset)
      ctx.lineWidth = lane.width
      ctx.setLineDash([lane.length, 1.8])
      ctx.lineDashOffset = lane.offset - time * lane.speed
      ctx.stroke(lane.path)
    }
    ctx.restore()
  }
}
