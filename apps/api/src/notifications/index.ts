// Публичный вход раздела: плагин маршрутов и функции для других разделов.
//   createNotices(db, items)   — записать уведомления (db — пул или транзакция), вернуть записанное;
//   announceNotices(deps, ..)  — после commit: вкладкам notice, устройствам push (если человек его не выключил);
//   notify(deps, items)        — оба шага сразу, когда транзакции нет;
//   forgetNotices(db, cid)     — убрать уведомления о комментарии.
// Обсуждение (шаг 4) использует их для комментариев и ответов, напоминания о брожении (шаг 5) — для kind: 'brew'.
export { notificationRoutes } from './routes'
export { announceNotices, commentPath, createNotices, excerpt, forgetNotices, notify } from './service'
export type { Kind } from './queries'
export type { CreatedNotice, NewNotice } from './service'
