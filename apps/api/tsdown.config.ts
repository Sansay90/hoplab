// Прод-сборка: один бандл, @hoplab/core внутрь (в node_modules он лежит исходниками), остальное — внешние зависимости.
import { defineConfig } from 'tsdown'

export default defineConfig({
  // сервис и команды: перенос данных (node dist/cli/import-legacy.mjs), ключ Web Push (node dist/cli/vapid.mjs), OpenAPI,
  // агенты (node dist/cli/agents.mjs), данные до входа владельцу (node dist/cli/owner.mjs); общий код — в общих файлах dist
  entry: {
    'main': 'src/main.ts', 'cli/import-legacy': 'src/cli/import-legacy.ts', 'cli/vapid': 'src/cli/vapid.ts',
    'cli/openapi': 'src/cli/openapi.ts', 'cli/agents': 'src/cli/agents.ts',
    'cli/owner': 'src/cli/owner.ts',
  },
  format: 'esm',
  platform: 'node',
  target: 'node24',
  clean: true,
  deps: { alwaysBundle: ['@hoplab/core'] },
})
