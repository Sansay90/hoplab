/** Каркас приложения (AppShell): боковое меню свёрнуто ли на компьютере и открыто ли на телефоне.
 *  Свёрнутость помнит cookie — её пишет только вошедший (гостю и поисковикам cookie не ставится), сервер читает её
 *  при отрисовке, поэтому меню не прыгает при оживлении страницы. Телефон — ширина до 900 px (так у WlSidebar:
 *  на ней меню выезжает поверх страницы); в Tailwind это вариант max-nav: / nav: (assets/css/main.css). */
export function useAppShell() {
  const auth = useAuthStore()
  const cookie = useCookie<'collapsed' | null>('hoplab-sidebar', { maxAge: 60 * 60 * 24 * 365, sameSite: 'lax' })
  const collapsed = useState('shell:collapsed', () => cookie.value === 'collapsed')
  const mobileOpen = useState('shell:mobile-open', () => false)

  function setCollapsed(value: boolean) {
    collapsed.value = value
    if (auth.user) cookie.value = value ? 'collapsed' : null
  }

  return {
    collapsed,
    mobileOpen,
    setCollapsed,
    toggleCollapsed: () => setCollapsed(!collapsed.value),
    toggleMobile: () => { mobileOpen.value = !mobileOpen.value },
    closeMobile: () => { mobileOpen.value = false },
  }
}
