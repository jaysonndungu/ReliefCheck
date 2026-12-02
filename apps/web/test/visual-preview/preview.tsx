import { createRoot } from 'react-dom/client'
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router'
import { Layout } from '../../src/components/Layout'
import { StaffSessionProvider } from '../../src/features/admin/StaffSession'
import { AboutPage } from '../../src/pages/AboutPage'
import { AppealPage } from '../../src/pages/AppealPage'
import { ChatPage } from '../../src/pages/ChatPage'
import { ComparePage } from '../../src/pages/ComparePage'
import { SourcePage } from '../../src/pages/SourcePage'
import { channels, disasters, previewFetch } from './fixtures'
import '../../src/styles.css'
import './preview.css'

function PreviewLayout() {
  const navigate = useNavigate()
  return (
    <div className="preview-layout" onClick={(event) => {
      if (!(event.target instanceof Element) || event.defaultPrevented ||
          event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = event.target.closest('a')
      const path = link?.getAttribute('href')
      if (path?.startsWith('/sources/') || path === '/' || path === '/appeal' || path === '/compare') {
        event.preventDefault()
        void navigate(path)
      }
    }}>
      <Layout />
    </div>
  )
}

if (import.meta.env.DEV) {
  window.fetch = previewFetch
  const start = new URLSearchParams(location.search).get('page') ?? 'appeal'
  const firstPath = start === 'chat' ? '/' : start === 'compare' ? '/compare' : '/appeal'

  createRoot(document.getElementById('root')!).render(
    <StaffSessionProvider>
      <p className="preview-flag">Local preview · Synthetic evidence</p>
      <MemoryRouter initialEntries={[firstPath]}>
        <Routes>
          <Route element={<PreviewLayout />}>
            <Route index element={<ChatPage />} />
            <Route path="appeal" element={<AppealPage />} />
            <Route path="compare" element={<ComparePage preview={{ channels, disasters }} />} />
            <Route path="about" element={<AboutPage />} />
            <Route path="sources/:sourceVersionId" element={<SourcePage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </StaffSessionProvider>,
  )
}
