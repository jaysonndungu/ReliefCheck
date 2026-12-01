import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router'
import { AboutPage } from './pages/AboutPage'
import { ComparePage } from './pages/ComparePage'
import { Layout } from './components/Layout'
import { PlaceholderPage } from './pages/PlaceholderPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { ChatPage } from './pages/ChatPage'
import { SourcePage } from './pages/SourcePage'
import { AdminPerformancePage } from './pages/AdminPerformancePage'
import { AdminLogsPage } from './pages/AdminLogsPage'
import { AdminRecoveryPage } from './pages/AdminRecoveryPage'
import { StaffLoginPage } from './pages/StaffLoginPage'
import { AdminIngestionPage } from './pages/AdminIngestionPage'
import { StaffSessionProvider } from './features/admin/StaffSession'
import './styles.css'

function App() {
  return (
    <StaffSessionProvider><BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<ChatPage />} />
          <Route path="sources/:sourceVersionId" element={<SourcePage />} />
          <Route
            path="appeal"
            element={
              <PlaceholderPage
                title="Check an Appeal"
                summary="Compare a donation link or appeal message with reviewed channels and published warnings."
              />
            }
          />
          <Route path="compare" element={<ComparePage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="admin/performance" element={<AdminPerformancePage />} />
          <Route path="admin/ingestion" element={<AdminIngestionPage />} />
          <Route path="admin/logs" element={<AdminLogsPage />} />
          <Route path="admin/recovery" element={<AdminRecoveryPage />} />
          <Route path="staff/login" element={<StaffLoginPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </BrowserRouter></StaffSessionProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
