import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// Offline paketli fontlar (iç ağda CDN gerektirmez)
import '@fontsource/ibm-plex-sans/400.css'
import '@fontsource/ibm-plex-sans/500.css'
import '@fontsource/ibm-plex-sans/600.css'
import '@fontsource/ibm-plex-sans/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import App from './App.tsx'
import { initI18n } from './i18n'

// Dil: Türkçe varsayılan; İngilizce seçiliyse sözlük yüklenip sayfa çevirisi başlar (bkz. src/i18n).
initI18n().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
