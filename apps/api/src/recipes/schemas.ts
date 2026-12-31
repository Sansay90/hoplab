// Схемы API рецептов, фото, избранного и голосов (service/app/recipes/schemas.py) → OpenAPI. Сам рецепт — recipeSchema
// из core. Плотность — SG, цвет — EBC, время — unix-секунды.
import { recipeSchema, styleRefSchema, targetsSchema } from '@hoplab/core'
import { z } from 'zod'
import type { votesSchema } from '../schemas'
import { authorSchema, text } from '../schemas'

const visibilitySchema = z.enum(['private', 'public'])

export const recipeSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  style: styleRefSchema.nullish(),
  targets: targetsSchema,
  volume: z.number().nullish().describe('л сусла после кипячения'),
  steps: z.int().describe('шагов программы пивоварни'),
  minutes: z.int().describe('длительность программы без учёта нагрева'),
  brews: z.int().describe('сколько раз варили'),
  lastBrewedAt: z.number().nullish(),
  updatedAt: z.number(),
  about: z.string().describe('первый абзац описания (notes) — для карточки'),
  photos: z.array(z.string()).describe('id фото пива, старые первыми — миниатюры на карточке'),
  author: authorSchema.describe('автор: ник и аватар, без почты'),
  mine: z.boolean().describe('рецепт того, кто спрашивает'),
  visibility: visibilitySchema,
  publishedAt: z.number().nullish(),
  favorite: z.boolean().describe('в избранном у того, кто спрашивает'),
  likes: z.int().describe('«нравится»'),
  dislikes: z.int().describe('«не нравится»'),
  comments: z.int().describe('комментариев, без удалённых'),
  brewsTotal: z.int().describe('сколько раз варили все пивовары (через пивоварню)'),
}).meta({ id: 'RecipeSummary' })

/** Что о рецепте знать интерфейсу: автор, видимость и что можно тому, кто спрашивает (access.ts). */
const recipeMetaSchema = z.object({
  author: authorSchema,
  mine: z.boolean(),
  visibility: visibilitySchema,
  publishedAt: z.number().nullish(),
  favorite: z.boolean().describe('в избранном у того, кто спрашивает'),
  likes: z.int(),
  dislikes: z.int(),
  vote: z.int().describe('голос того, кто спрашивает: 1, −1 или 0'),
  comments: z.int(),
  brewsTotal: z.int().describe('сколько раз варили все пивовары'),
  canEdit: z.boolean().describe('править, удалять, публиковать, добавлять фото — рецепт свой'),
  canModerate: z.boolean().describe('снять с публикации, удалить, убрать фото — администратор, рецепт чужой'),
}).meta({ id: 'RecipeMeta' })

export const recipeDetailSchema = recipeSchema.extend({ meta: recipeMetaSchema }).meta({ id: 'RecipeDetail' })

export const savedRecipeSchema = z.object({ id: z.string() }).meta({ id: 'SavedRecipe' })
export const visibilityBodySchema = z.object({ visibility: visibilitySchema }).meta({ id: 'VisibilityIn' })

/** Фото пива по рецепту; сама картинка — GET /api/photos/{id}. */
export const photoSchema = z.object({
  id: z.string(),
  credit: z.string().nullish().describe('автор и лицензия, если фото чужое'),
  createdAt: z.number(),
}).meta({ id: 'Photo' })

export const ridParams = z.object({ rid: z.string() })
export const pidParams = z.object({ pid: z.string() })
/** Флаг в адресе: true / 1 / yes / on и false / 0 / no / off, как у FastAPI; в OpenAPI — boolean, по умолчанию false. */
const flag = () => z.stringbool().default(false).meta({ 'type': 'boolean', 'x-default': false })

export const listQuery = z.object({
  mine: flag(),
  favorites: flag(),
  author: text(40).nullish(),
})
export const photoUploadQuery = z.object({ credit: text(300).nullish() })
export const photoFileQuery = z.object({
  thumb: flag().describe('превью до 480 px вместо полного снимка'),
})

export type RecipeSummary = z.infer<typeof recipeSummarySchema>
export type RecipeMeta = z.infer<typeof recipeMetaSchema>
export type Photo = z.infer<typeof photoSchema>
export type Votes = z.infer<typeof votesSchema>
export type Visibility = z.infer<typeof visibilitySchema>
