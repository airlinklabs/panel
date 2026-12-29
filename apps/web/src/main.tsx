import './styles.css'
import { Tooltip } from '@base-ui/react/tooltip'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { share } from './app/plugins.tsx'
import { router } from './app/router.tsx'
import { Boot } from './app/session.tsx'
import { client } from './lib/api.ts'
import { useLocale } from './lib/i18n.ts'
import { apply } from './lib/prefs.ts'
import { Messages } from './ui/core.tsx'

apply()
share()
if (__DEMO__) await (await import('./demo/index.ts')).start()
// A page from before an update asks for files that no longer exist.
addEventListener('vite:preloadError', () => {
  const last = Number(sessionStorage.getItem('airlink.reload'))
  if (Date.now() - last > 20_000) {
    sessionStorage.setItem('airlink.reload', String(Date.now()))
    location.reload()
  }
})
function App() {
  const l = useLocale()
  return (
    <div key={l}>
      <RouterProvider router={router} />
      <Messages />
    </div>
  )
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Tooltip.Provider delay={400}>
        <Boot>
          <App />
        </Boot>
      </Tooltip.Provider>
    </QueryClientProvider>
  </StrictMode>,
)
