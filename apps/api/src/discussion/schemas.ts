// Схемы API обсуждения рецептов (service/app/recipes/schemas.py: CommentIn, CommentEdit, CommentOut) → OpenAPI.
// Время — unix-секунды.
import { z } from 'zod'

const authorSchema = z.object({
  id: z.string().describe('по нему интерфейс рисует бокал, если аватара нет'),
  name: z.string().nullable().describe('ник; нет — «Неизвестный пивовар», страницы у такого нет'),
  avatar: z.string().nullable(),
})

export const commentBody = z.object({
  text: z.string().max(4000),
  parentId: z.string().nullish().describe('ответ на комментарий; ответ на ответ встаёт в ту же ветку'),
})
export const commentEditBody = z.object({ text: z.string().max(4000) })

/** Комментарий; удалённый с ответами — пустой (deleted), без автора. */
export const commentSchema = z.object({
  id: z.string(),
  parentId: z.string().nullable(),
  author: authorSchema.nullable(),
  text: z.string(),
  createdAt: z.number(),
  edited: z.boolean(),
  deleted: z.boolean(),
  likes: z.int(),
  dislikes: z.int(),
  vote: z.int().describe('голос того, кто спрашивает'),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
})

export const voteBody = z.object({ value: z.int().describe('1 — нравится, −1 — не нравится, 0 — снять голос') })
export const votesSchema = z.object({ likes: z.int(), dislikes: z.int(), vote: z.int() })
export const okSchema = z.object({ ok: z.boolean() })
export const ridParams = z.object({ rid: z.string() })
export const cidParams = z.object({ cid: z.string() })

export type Comment = z.infer<typeof commentSchema>
export type Votes = z.infer<typeof votesSchema>
