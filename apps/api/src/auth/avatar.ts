// Аватар: квадрат 256 px по центру, JPEG (service/app/auth/profile.py, recipes/photos.py). Тип — по сигнатуре файла,
// заголовку Content-Type не верим.
import sharp from 'sharp'
import { Unsupported } from '../errors'

export const AVATAR_SIDE = 256
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024
/** PNG и WebP больше — не берём: разворачиваются в память целиком. */
const MAX_PIXELS = 40_000_000
/** JPEG декодируется сразу уменьшенным; предел — как «бомба» у Pillow (вдвое больше его порога). */
const MAX_JPEG_PIXELS = 178_956_970

/** Тип картинки по сигнатуре файла; не картинка — null. */
function photoType(data: Buffer) {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

/** Аватар из присланной картинки. Unsupported — не картинка или не открывается. */
export async function prepareAvatar(data: Buffer) {
  const kind = photoType(data)
  if (kind === null) throw new Unsupported()
  try {
    return await sharp(data, { limitInputPixels: kind === 'image/jpeg' ? MAX_JPEG_PIXELS : MAX_PIXELS })
      .rotate() // по EXIF
      .resize(AVATAR_SIDE, AVATAR_SIDE, { fit: 'cover', position: 'centre' })
      .removeAlpha()
      .toColourspace('srgb')
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer()
  } catch {
    throw new Unsupported()
  }
}
