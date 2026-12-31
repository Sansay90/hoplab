// Публичный вход раздела партий: плагин маршрутов журнала варок, партии для хаба и функции для планировщика.
//
// Хаб — deviceBrews (BrewJournal из brewery/journal.ts): main.ts подставляет его в createHub({ db, brews }); загрузка
// программы партии в пивоварню — batchForUpload (маршрут /brews/{bid}/upload — шаг 6). Планировщик (src/scheduler.ts)
// — напоминания о брожении (remindFerment), таймеры варочного дня с закрытием брошенных дней (remindBrewDay,
// nextBrewDayAt) и прореживание старых показаний (thinReadings); что и когда сработает у таймеров — brewDayTimers,
// claimBrewDayReminder, closeStaleDays.
export { brewDayTimers, claimBrewDayReminder, closeStaleDays, nextBrewDayAt } from './brewday'
export { deviceBrews } from './device'
export { batchForStart, batchForUpload, logbookRoutes as brewRoutes } from './logbook'
export { READINGS_KEEP_DAYS, thinReadings } from './readings'
export { remindBrewDay, remindFerment } from './reminders'
