// Идентификаторы из адресов и тел запросов.

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

/** id из адреса → UUID в каноническом виде; мусор — null (такого нет), а не ошибка 500. */
export function parseId(value: string): string | null {
  const plain = value.trim()
  if (!UUID.test(plain)) return null
  const hex = plain.replaceAll('-', '').toLowerCase()
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
