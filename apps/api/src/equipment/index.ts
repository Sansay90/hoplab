// Публичный вход раздела: плагин маршрутов и то, что нужно разделам партий и пивоварни (шаги 5 и 6 плана).
export { equipmentRoutes } from './routes'
export {
  attachDevice, controlledDevice, equipmentOfDevice, equipmentOfUser, lockEquipmentOwner, mainEquipment, ownEquipment,
} from './service'
export type { Equipment } from './service'
