export type SiteBrand = { title: string; logo: string | null; favicon: string | null }
export const defaultBrand: SiteBrand = { title: '星舟导航', logo: null, favicon: null }
export const imageTypes = ['image/png', 'image/jpeg', 'image/webp']

export function updateIcon(brand: SiteBrand) {
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link')
  icon.rel = 'icon'
  icon.removeAttribute('type')
  icon.href = brand.favicon || brand.logo || '/favicon.svg'
  if (!icon.isConnected) document.head.append(icon)
}

// Both the site identity form and the assistant preview the exact bytes that will be sent.
export async function readImage(file: File, maxKiB: number, maxSide = 0) {
  if (!imageTypes.includes(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片')
  if (file.size > maxKiB * 1024)
    throw new Error(`单张图片不能超过 ${maxKiB >= 1024 ? `${maxKiB / 1024} MiB` : `${maxKiB} KiB`}`)
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择'))
    reader.readAsDataURL(file)
  })
  const img = new Image()
  img.src = url
  try {
    await img.decode()
  } catch {
    throw new Error('图片无法打开，请换一张图片')
  }
  if (maxSide && Math.max(img.naturalWidth, img.naturalHeight) > maxSide)
    throw new Error(`此模型要求图片长边不超过 ${maxSide} 像素`)
  return url
}
