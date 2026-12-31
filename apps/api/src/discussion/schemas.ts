// Схемы API обсуждения рецептов (service/app/recipes/schemas.py: CommentIn, CommentEdit, CommentOut) → OpenAPI.
// Время — unix-секунды.
import { z } from 'zod'
import type { votesSchema } from '../schemas'
import { authorSchema, text } from '../schemas'

export const commentBody = z.object({
  text: text(4000),
  parentId: z.string().nullish().describe('ответ на комментарий; ответ на ответ встаёт в ту же ветку'),
}).meta({ id: 'CommentIn' })
export const commentEditBody = z.object({ text: text(4000) }).meta({ id: 'CommentEdit' })

/** Комментарий; удалённый с ответами — пустой (deleted), без автора. */
export const commentSchema = z.object({
  id: z.string(),
  parentId: z.string().nullish(),
  author: authorSchema.nullish(),
  text: z.string(),
  createdAt: z.number(),
  edited: z.boolean(),
  deleted: z.boolean(),
  likes: z.int(),
  dislikes: z.int(),
  vote: z.int().describe('голос того, кто спрашивает'),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
}).meta({ id: 'CommentOut' })

export const ridParams = z.object({ rid: z.string() })
export const cidParams = z.object({ cid: z.string() })

export type Comment = z.infer<typeof commentSchema>
export type Votes = z.infer<typeof votesSchema>
