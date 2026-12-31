// Ограничения пивоварни, под которые проверяется программа рецепта при сохранении. Пока хаб не подключён (шаг 6 плана),
// сохранённых у устройства пользователя нет — берутся ограничения Easy Brew по умолчанию (service/app/brewery/hub.py,
// DEFAULT_LIMITS). Когда хаб появится, `saveRecipe` получит от него ограничения устройства пользователя.
import type { Limits } from '@hoplab/core'

export const DEFAULT_LIMITS: Limits = {
  maxSteps: 9, maxAdditions: 9, minTemp: 20, maxTemp: 100, boilTemp: 100.1, minWatts: 100, maxWatts: null, wattsStep: 100,
}
