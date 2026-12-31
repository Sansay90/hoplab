// Адрес подписки: сервер ходит по нему сам, поэтому годятся только push-сервисы браузеров по https и стандартному
// порту. Правило одно — и при регистрации подписки, и перед каждой отправкой (в базе есть строки, перенесённые из
// старого сервиса).
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com']
const PUSH_HOST_SUFFIXES = ['.notify.windows.com', '.push.apple.com']

export function allowedEndpoint(url: string) {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  const host = parsed.hostname.toLowerCase()
  return parsed.protocol === 'https:' && parsed.port === '' && parsed.username === '' && parsed.password === ''
    && (PUSH_HOSTS.includes(host) || PUSH_HOST_SUFFIXES.some(suffix => host.endsWith(suffix)))
}
