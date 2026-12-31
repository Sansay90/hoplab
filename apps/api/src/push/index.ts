// Публичный вход раздела: плагин маршрутов, отправитель (в Deps — pusher) и то, что нужно другим разделам.
// Любому разделу, который хочет разбудить устройства пользователя, достаточно deps.pusher.notify(userId, note):
// заголовок, текст, метка, адрес, urgent (висит, пока не нажмут) и action (кнопка — POST на сервис).
export { pushRoutes } from './routes'
export { createPusher, newPrivateKey } from './sender'
export type { PushLog, PushNote, Pusher, Transport } from './sender'
