// Аватар: квадрат 256 px по центру, JPEG (service/app/auth/profile.py). Разбор файла и предел пикселей — src/photos.ts.
import { Unsupported } from '../errors'
import { openImage } from '../photos'

export const AVATAR_SIDE = 256
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024

/** Аватар из присланной картинки. Unsupported — не картинка или не открывается. */
export async function prepareAvatar(data: Buffer) {
  const { image } = await openImage(data)
  try {
    return await image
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
