export default defineAppConfig({
  ui: {
    colors: {
      primary: 'amber',
      neutral: 'malt',    // своя тёплая шкала — assets/css/main.css
    },
    // пока не все страницы на Legato: кнопки меню в шапках Nuxt UI — на той же ширине, что у WlSidebar (AppShell):
    // до 900 px — «открыть меню», шире — «свернуть меню»
    dashboardSidebarToggle: { base: 'nav:hidden' },
    dashboardSidebarCollapse: { base: 'hidden nav:flex' },
  },
})
