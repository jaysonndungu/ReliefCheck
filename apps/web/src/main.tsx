import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { App } from './App'
import { StaffSessionProvider } from './features/admin/StaffSession'
import './styles.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StaffSessionProvider>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StaffSessionProvider>
  </StrictMode>,
)
