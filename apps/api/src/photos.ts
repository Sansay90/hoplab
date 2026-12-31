// Картинки: тип по сигнатуре файла (заголовку Content-Type не верим), защита от «бомб» и превью для списков
// (service/app/recipes/photos.py). Аватар (auth/avatar.ts) берёт отсюда разбор файла, свою обрезку делает сам.
import sharp from 'sharp'
import { Unsupported } from './errors'

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type ImageType = typeof IMAGE_TYPES[number]

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024
export const PHOTOS_PER_RECIPE = 12
export const THUMB_SIDE = 480
/** PNG и WebP больше — не берём: разворачиваются в память целиком. */
const MAX_PIXELS = 40_000_000
/** JPEG декодируется сразу уменьшенным; предел — как «бомба» у Pillow (вдвое больше его порога). */
const MAX_JPEG_PIXELS = 178_956_970

const startsWith = (data: Buffer, bytes: number[], from = 0) => bytes.every((byte, i) => data[from + i] === byte)

/** Тип картинки по сигнатуре файла; не картинка — null. */
export function imageType(data: Buffer): ImageType | null {
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

/** Картинка для обработки: тип по сигнатуре и sharp с пределом пикселей. Unsupported — не JPEG, PNG или WebP. */
export function openImage(data: Buffer) {
  const kind = imageType(data)
  if (kind === null) throw new Unsupported()
  return { kind, image: sharp(data, { limitInputPixels: kind === 'image/jpeg' ? MAX_JPEG_PIXELS : MAX_PIXELS }) }
}

/** (тип, превью) для новой фотографии; превью — JPEG до 480 px по большей стороне, по EXIF, не увеличивается.
 *  Заодно проверка, что картинка открывается: иначе Unsupported. */
export async function preparePhoto(data: Buffer) {
  const { kind, image } = openImage(data)
  try {
    const thumb = await image
      .rotate()
      .resize(THUMB_SIDE, THUMB_SIDE, { fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .toColourspace('srgb')
      .jpeg({ quality: 80, mozjpeg: true })
      .toBuffer()
    return { kind, thumb }
  } catch {
    throw new Unsupported()
  }
}
