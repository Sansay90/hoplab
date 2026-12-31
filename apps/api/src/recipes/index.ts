// Публичный вход раздела: плагин маршрутов и то, что нужно другим разделам (обсуждение, уведомления, партии).
export { recipeRoutes } from './routes'
// dropNulls — документ рецепта для базы без пустых полей: так же партии хранят рецепт партии
export { dropNulls, getVisibleRecipe, recipeForAgent, recipeForBrew } from './service'
export type { RecipeRecord } from './service'
