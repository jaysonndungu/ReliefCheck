import { Route, Routes } from 'react-router'
import { Layout } from './components/Layout'
import { AboutPage } from './pages/AboutPage'
import { AdminDatasetPage } from './pages/AdminDatasetPage'
import { AdminLogsPage } from './pages/AdminLogsPage'
import { AdminPerformancePage } from './pages/AdminPerformancePage'
import { AdminRecoveryPage } from './pages/AdminRecoveryPage'
import { AppealPage } from './pages/AppealPage'
import { ChatPage } from './pages/ChatPage'
import { ComparePage } from './pages/ComparePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { SourcePage } from './pages/SourcePage'
import { StaffLoginPage } from './pages/StaffLoginPage'

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<ChatPage />} />
        <Route path="sources/:sourceVersionId" element={<SourcePage />} />
        <Route path="appeal" element={<AppealPage />} />
        <Route path="compare" element={<ComparePage />} />
        <Route path="about" element={<AboutPage />} />
        <Route path="admin/performance" element={<AdminPerformancePage />} />
        <Route path="admin/dataset" element={<AdminDatasetPage />} />
        <Route path="admin/ingestion" element={<AdminDatasetPage />} />
        <Route path="admin/logs" element={<AdminLogsPage />} />
        <Route path="admin/recovery" element={<AdminRecoveryPage />} />
        <Route path="staff/login" element={<StaffLoginPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  )
}
