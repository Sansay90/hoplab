// Права на рецепты (service/app/access.py): гость, автор, чужой пользователь, администратор.
import { describe, expect, it } from 'vitest'
import { PRIVATE, PUBLIC, canEdit, canManageEquipment, canModerate, canPublish, canView, effectiveRole, isAdmin } from '../src/access'
import type { Actor, RecipeAccess } from '../src/access'
import { parseId } from '../src/ids'

const user = (id: string, role = 'user', verified = true): Actor => ({ id, role, emailVerifiedAt: verified ? new Date() : null })
const author = user('a')
const stranger = user('b')
const admin = user('root', 'admin')
const pub: RecipeAccess = { userId: 'a', visibility: PUBLIC }
const priv: RecipeAccess = { userId: 'a', visibility: PRIVATE }

describe('права', () => {
  it('администратор — роль admin и подтверждённая почта', () => {
    expect(isAdmin(admin)).toBe(true)
    expect([isAdmin(author), isAdmin(null)]).toEqual([false, false])
    const unverified = user('x', 'admin', false)
    expect(isAdmin(unverified)).toBe(false)
    expect(canModerate(unverified, pub)).toBe(false)
    expect([effectiveRole(admin), effectiveRole(unverified), effectiveRole(author)]).toEqual(['admin', 'user', 'user'])
  })

  it('смотреть: опубликованное — все, личное — только автор, даже администратор не видит чужое личное', () => {
    expect([canView(null, pub), canView(stranger, pub), canView(admin, pub)]).toEqual([true, true, true])
    expect([canView(author, priv), canView(null, priv), canView(stranger, priv), canView(admin, priv)]).toEqual([true, false, false, false])
  })

  it('править — только автор, и администратор чужое не правит', () => {
    expect([canEdit(author, pub), canEdit(stranger, pub), canEdit(admin, pub), canEdit(null, pub)]).toEqual([true, false, false, false])
  })

  it('модерация — администратор и чужой опубликованный', () => {
    expect(canModerate(admin, pub)).toBe(true)
    expect(canModerate(admin, priv)).toBe(false)
    expect(canModerate(admin, { userId: 'root', visibility: 'public' })).toBe(false)
    expect([canModerate(author, pub), canModerate(null, pub)]).toEqual([false, false])
  })

  it('оборудование — только владелец, и администратор чужое не трогает', () => {
    const mine = { userId: 'a' }
    expect([canManageEquipment(author, mine), canManageEquipment(stranger, mine), canManageEquipment(admin, mine), canManageEquipment(null, mine)])
      .toEqual([true, false, false, false])
  })

  it('публиковать — с подтверждённой почтой', () => {
    expect([canPublish(author), canPublish(user('c', 'user', false)), canPublish(null)]).toEqual([true, false, false])
  })
})

describe('id из адреса', () => {
  it('UUID приводится к каноническому виду, мусор — null', () => {
    expect(parseId('ABCDEF01-2345-6789-abcd-ef0123456789')).toBe('abcdef01-2345-6789-abcd-ef0123456789')
    expect(parseId('abcdef0123456789abcdef0123456789')).toBe('abcdef01-2345-6789-abcd-ef0123456789')
    expect(parseId('not-an-id')).toBeNull()
    expect(parseId('')).toBeNull()
  })
})
