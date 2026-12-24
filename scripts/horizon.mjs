// Render the original local wallpaper only when the artwork changes.
// Usage: node scripts/horizon.mjs [1 or 2.4] (requires the existing test browser)
import { chromium } from 'playwright'
import { writeFile } from 'node:fs/promises'

function render(scale) {
  const width = 1600 * scale, height = 560 * scale
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', {alpha:false})
  const image = ctx.createImageData(width, height)
  const {data} = image
  let seed = 809327
  function rand() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const map = Float32Array.from({ length: 1024*1024 }, rand)
  const sat = n => Math.min(1, Math.max(0, n))
  const ease = n => (n=sat(n), n*n*(3-2*n))
  const mix = (a,b,t) => a+(b-a)*t
  const bell = x => Math.exp(-x*x)
  function noise(x,y) {
    const i=Math.floor(x), j=Math.floor(y)
    const a= i&1023, b=(i+1)&1023, c=(j&1023)*1024, d=((j+1)&1023)*1024
    const u=ease(x-i), v=ease(y-j)
    return mix(mix(map[c+a],map[c+b],u),mix(map[d+a],map[d+b],u),v)
  }
  function field(x,y,octaves=7,gain=.54) {
    let n=0,f=1-gain
    for(let i=0;i<octaves;i++) {
      n+=noise(x,y)*f
      const nx = 1.65*x+1.23*y
      y=1.65*y-1.23*x+206.82
      x=nx+13.18
      f*=gain
    }
    return n
  }
  // The planet is projected from a point just above the night side.
  const radius=2620, center=958
  const edge=x=>303+radius-Math.sqrt(radius*radius-(x-center)**2)
  const sunX=1283, sunY=edge(sunX)+.6
  const cities = []
  for(let j=0;j<90;j++) {
    let x=rand()*1640-20, y=8+Math.pow(rand(),1.45)*107
    let size=Math.pow(rand(),3)*26+3
    for(let k=0;k<size*size*.8;k++) {
      const a=rand()*6.28, r=Math.pow(rand(),1.55)*size*2
      const u=x+r*Math.cos(a), v=y+r*Math.sin(a)*.35
      if (v>4 && field(.024*u,.067*v,3)>.32) cities.push([u,edge(u)+v,rand()**3,v])
    }
  }
  for(let ix=0;ix<width;ix++) {
    const x=ix/scale, offset=x-sunX, horizon=edge(x)
    const dawn=bell(offset/355), warmth=bell(offset/99), dawnWide=bell(offset/715)
    for(let iy=0;iy<height;iy++) {
      const idx=(iy*width+ix)*4, y=iy/scale, d=y-horizon, dy=y-sunY
      const h=Math.abs(d), range=Math.hypot(offset,dy)
      const atmosphere = Math.exp(-h/(30+50*dawnWide))
      const rim = Math.exp(-h/7.8), thin = Math.exp(-h/1.48)
      let r=3, g=6, b=14
      const scatter=(.4 + .25*dawnWide + .66*dawn+.29*bell((x-140)/235))
      const grain=(rand()+rand()-1)
      if(d<0) {
        const mist=field(x/230+.85, (y+x*.34)/91,8,.56)
        const lane=y-292+x*.31+Math.sin(x*.006)*25+80*(mist-.45)
        const dust=bell(lane/135)*(.39+.61*bell((x-240)/380))
        const streaks=field(x/128+mist,y/50+x/147+mist*1.7,8,.57)
        const cloudy=Math.pow(sat((streaks+mist*.6-.33)/.71),3.1)*dust
        const tone=(.65+Math.sin(x*.005-.6)*.25)*ease(y/260)
        r+=2.6*tone+cloudy*20+3*mist
        g+=6*tone+cloudy*30+3*mist
        b+=16*tone+cloudy*59+8*mist
        const halo = Math.exp(-h/109)*(.45+.5*dawnWide+.5*bell((x-140)/450))
        r+=halo*3+scatter*(atmosphere*11+rim*43+thin*139)
        g+=halo*14+scatter*(atmosphere*58+rim*100+thin*150)
        b+=halo*35+scatter*(atmosphere*132+rim*132+thin*126)
        const airglow=bell((h-15)/3.3)*(.5+noise(x/127,45))
        r+=1.3*airglow; g+=4.2*airglow; b+=6.5*airglow
        const ray=field(Math.atan2(dy,offset)*14+100,3.8,5,.65)*.38+.78
        const daylight=dawn*atmosphere*ray
        r+=62*daylight;g+=91*daylight;b+=106*daylight
      } else {
        const arc=Math.sqrt(d*1080+20)
        const u=(x-center)*(1-arc/3200)+1500, v=arc-0.21*(x-center)
        const t=u/168, s=v/138
        const w=field(t+43,s,6), q=field(t+78,s-5,6)
        const sea=field(t*.73,s*.85,7)
        const land=ease((sea-.45)*19)
        const swirl=field(t*2.7+6*w, s*1.94+6*q,8,.62)
        const detail=field(u/15+w*4,v/11+q*7,6,.64)
        const cloud=ease((swirl*.63+detail*.27+w*.1-.42)*6.8)
        const filament=noise(u*.39+q*3,v*.69+w*7)
        const light=cloud*(.27+detail*.73)*(.46+filament*.66)
        const ocean=(1-land)*(.62+sea)+.24*land
        const falloff=Math.exp(-d/85)
        const sunPath=bell(offset/(62+h*1.7))*Math.exp(-h/37)
        const lit=falloff*(.3+.38*dawnWide+.7*dawn+.2*bell((x-150)/295))
        r+=lit*(2+light*82+ocean*3)+sunPath*68*(light+ocean)
        g+=lit*(9+light*107+ocean*12)+sunPath*87*(light+ocean)
        b+=lit*(23+light*154+ocean*27)+sunPath*106*(light+ocean)
        const haze= (1-.32*light)*scatter
        r+=haze*(thin*121+rim*50+atmosphere*5)
        g+=haze*(thin*147+rim*91+atmosphere*15)
        b+=haze*(thin*126+rim*163+atmosphere*33)
        // Sparse distant settlements and reflected light.
        const roads=noise(u/8,v/9)*.35+noise(u/32,v/39)*.65
        const points=sat((roads-.61)*5)*sat((rand()-.81)*6)**2*land*(1-cloud)*Math.exp(-h/118)
        r+=points*218;g+=points*160;b+=points*87
      }
      const glow=Math.exp(-range/139)*(.49+.3*dawnWide)
      const amber=warmth*Math.exp(-h/13)
      const glint=bell(range/38)+.7*bell(offset/103)*bell(dy/5.5)
      const core=bell(range/9)+.6*bell(dy/1.05)*bell(offset/195)
      r+=glow*76+amber*141+glint*173+core*218
      g+=glow*78+amber*72+glint*142+core*228
      b+=glow*85+amber*32+glint*86+core*249
      const fade=ease((y-384)/175)
      const film=grain*(d<0?2.45:4.7)
      data[idx]=mix(r+film,7,fade)
      data[idx+1]=mix(g+film,10,fade)
      data[idx+2]=mix(b+film,16,fade)
      data[idx+3]=255
    }
  }
  ctx.putImageData(image,0,0)
  ctx.scale(scale,scale)
  ctx.globalCompositeOperation='lighter'
  function halo(x,y,radius,fill) {
    const g=ctx.createRadialGradient(x,y,0,x,y,radius)
    g.addColorStop(0,fill);g.addColorStop(1,'rgba(0,0,0,0)')
    ctx.fillStyle=g
    ctx.fillRect(x-radius,y-radius,radius*2,radius*2)
  }
  for(const [x,y,a,v] of cities) {
    const power=a*Math.exp(-v/115)*(1-ease((y-386)/142))*(1-.89*bell((x-sunX)/142))
    if(power<.04)continue
    halo(x,y,.5+rand()*.83,`rgba(255,182,89,${power})`)
    if(a>.72)halo(x,y,2.1,`rgba(255,142,58,${power*.23})`)
  }
  for(let i=0;i<3800;i++) {
    const x=rand()*1600, y=rand()*450
    const band=bell((y-320+x*.35)/77)
    if(y>=edge(x)-12 || rand()>.32+.59*band) continue
    const shine=rand()**7, a=(.14+shine*.62)*(.61+rand()*.42)
    const r=.18+rand()*.38+shine*.58
    halo(x,y,r*1.45,`rgba(214,231,255,${a})`)
    if (shine>.69)halo(x,y,r*4.5,`rgba(139,178,255,${a*.13})`)
  }
  return canvas.toDataURL('image/webp',.94).split(',')[1]
}
const scale = Number(process.argv[2] || 2.4)
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL})
try {
  const page=await browser.newPage()
  const bytes=Buffer.from(await page.evaluate(render,scale),'base64')
  await writeFile(scale===1?'.cache/ui-review/horizon.webp':'public/horizon.webp',bytes)
  console.log(1600*scale,560*scale,bytes.length)
  await page.setContent(`<body style="margin:0"><img width="1600" style="display:block" src="data:image/webp;base64,${bytes.toString('base64')}">`)
  await page.setViewportSize({width:1600,height:560})
  await page.screenshot({path:'.cache/ui-review/horizon.png'})
} finally { await browser.close() }
