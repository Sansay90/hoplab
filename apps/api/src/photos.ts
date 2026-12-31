// Картинки: тип по сигнатуре файла (заголовку Content-Type не верим), защита от «бомб» и превью для списков
// (service/app/recipes/photos.py). Аватар (auth/avatar.ts) берёт отсюда разбор файла, свою обрезку делает сам.
import sharp from 'sharp'
import type { Metadata } from 'sharp'
import { TooMany, Unsupported } from './errors'

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type ImageType = typeof IMAGE_TYPES[number]

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024
export const PHOTOS_PER_RECIPE = 12
export const THUMB_SIDE = 480

// Память. Контейнер api — 256 МБ; Node с пулом базы занимает ~100 МБ, ещё ~30 МБ — тело запроса (до 10 МБ), исходник,
// превью и ответ. Под разбор картинки остаётся не больше 80 МБ, и за раз разбирается одна картинка (ImageGate).
/** Сколько байт может занять разобранная картинка (в памяти целиком). */
const DECODE_BUDGET = 80 * 1024 * 1024
/** Обычный (не прогрессивный) JPEG декодируется сразу уменьшенным в 2–8 раз и построчно: память не зависит от размера,
 *  зависит только время (сотни Мпкс — секунды процессора). Предел — снимок 108 Мпкс с камеры телефона. */
const MAX_JPEG_PIXELS = 120_000_000

const startsWith = (data: Buffer, bytes: number[], from = 0) => bytes.every((byte, i) => data[from + i] === byte)

/** Тип картинки по сигнатуре файла; не картинка — null. */
export function imageType(data: Buffer): ImageType | null {
  if (startsWith(data, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

/** Что разбор картинки займёт в памяти, байт. PNG и WebP разворачиваются целиком: 4 канала (с запасом на прозрачность),
 *  16 бит на канал — вдвое больше. Прогрессивный JPEG держит все коэффициенты (по 2 байта на отсчёт; 4:4:4 — три
 *  плоскости, иначе полторы); обычный — почти ничего. */
export function decodeCost(kind: ImageType, meta: Partial<Pick<Metadata, 'width' | 'height' | 'depth' | 'isProgressive' | 'chromaSubsampling'>>) {
  const pixels = (meta.width ?? 0) * (meta.height ?? 0)
  if (kind === 'image/jpeg') {
    if (!meta.isProgressive) return 0
    return pixels * (meta.chromaSubsampling === '4:4:4' ? 3 : 1.5) * 2
  }
  return pixels * 4 * (meta.depth === 'ushort' || meta.depth === 'short' || meta.depth === 'float' || meta.depth === 'double' ? 2 : 1)
}

/** Картинка для обработки: тип по сигнатуре, размеры из заголовка (картинка при этом не разбирается) и sharp с
 *  пределом пикселей. Unsupported — не JPEG, PNG или WebP, не открывается или разворачивается в слишком большую память. */
export async function openImage(data: Buffer) {
  const kind = imageType(data)
  if (kind === null) throw new Unsupported()
  const meta = await sharp(data).metadata().catch(() => { throw new Unsupported() })
  const pixels = (meta.width ?? 0) * (meta.height ?? 0)
  if (pixels === 0 || decodeCost(kind, meta) > DECODE_BUDGET) throw new Unsupported()
  if (kind === 'image/jpeg' && pixels > MAX_JPEG_PIXELS) throw new Unsupported()
  // sequentialRead — построчно, без полной копии; shrink-on-load у JPEG включает resize() сам
  return { kind, image: sharp(data, { limitInputPixels: Math.max(pixels, 1), sequentialRead: true }) }
}

/** (тип, превью) для новой фотографии; превью — JPEG до 480 px по большей стороне, по EXIF, не увеличивается.
 *  Заодно проверка, что картинка открывается: иначе Unsupported. */
export async function preparePhoto(data: Buffer) {
  const { kind, image } = await openImage(data)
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

/** Очередь разбора картинок: фото и аватары — не больше `parallel` одновременно (память), остальные ждут;
 *  ждущих не больше `waiting` — дальше отказ, чтобы тела запросов не копились в памяти без счёта. */
export interface ImageGate {
  run: <T>(task: () => Promise<T>) => Promise<T>
}

export function createImageGate(parallel = 1, waiting = 8): ImageGate {
  let active = 0
  const queue: (() => void)[] = []
  const release = () => {
    const next = queue.shift()
    if (next) next() // место остаётся за следующим: active не меняется
    else active -= 1
  }
  return {
    async run(task) {
      if (active >= parallel) {
        if (queue.length >= waiting) throw new TooMany('сервер занят обработкой фото — повторите через минуту')
        await new Promise<void>(resolve => queue.push(resolve))
      } else {
        active += 1
      }
      try {
        return await task()
      } finally {
        release()
      }
    },
  }
}

/** Настройки sharp на весь процесс — один раз при создании приложения: без кеша операций (по умолчанию он держит до
 *  50 МБ) и с одним потоком libvips (больше потоков — больше буферов в полёте). */
export function configureImages() {
  sharp.cache(false)
  sharp.concurrency(1)
}
