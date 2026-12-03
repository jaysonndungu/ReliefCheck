import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet } from 'react-router'
import { ApiStatusBanner } from '../features/health/ApiStatusBanner'
import { useApiStatus } from '../features/health/useApiStatus'
import reliefCheckMark from '../assets/reliefcheck-mark.svg'
import { useStaffSession } from '../features/admin/StaffSession'

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/appeal', label: 'Check an Appeal', end: false },
  { to: '/compare', label: 'Compare Channels', end: false },
  { to: '/about', label: 'About the Evidence', end: false },
] as const

export function Layout() {
  const { staff } = useStaffSession()
  const { status, retry } = useApiStatus()
  const [menuOpen, setMenuOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!menuOpen) return

    function closeOutside(event: MouseEvent) {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) {
        setMenuOpen(false)
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMenuOpen(false)
      menuButton.current?.focus()
    }

    document.addEventListener('click', closeOutside, true)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('click', closeOutside, true)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [menuOpen])

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="container header-inner">
          <NavLink to="/" className="brand" end>
            <img src={reliefCheckMark} alt="" width="42" height="42" />
            ReliefCheck
          </NavLink>
          <div className="header-menu" ref={menu}>
            <button
              className="menu-toggle"
              type="button"
              ref={menuButton}
              aria-expanded={menuOpen}
              aria-controls="primary-navigation"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none"
                stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M3 5h18M3 12h18M3 19h18" />
              </svg>
              Menu
            </button>
            <nav id="primary-navigation" className="menu-dropdown" aria-label="Primary" hidden={!menuOpen}>
              <ul className="nav-list">
                {NAV_ITEMS.map((item) => (
                  <li key={item.to}>
                    <NavLink to={item.to} end={item.end} className="nav-link" onClick={() => setMenuOpen(false)}>
                      {item.label}
                    </NavLink>
                  </li>
                ))}
                {staff && (
                  <>
                  <li>
                    <NavLink to="/admin/dataset" className="nav-link" onClick={() => setMenuOpen(false)}>Dataset</NavLink>
                  </li>
                  {staff.role === 'admin' && <>
                    <li>
                      <NavLink to="/admin/performance" className="nav-link" onClick={() => setMenuOpen(false)}>Analytics</NavLink>
                    </li>
                    <li>
                      <NavLink to="/admin/logs" className="nav-link" onClick={() => setMenuOpen(false)}>Usage logs</NavLink>
                    </li>
                    <li>
                      <NavLink to="/admin/recovery" className="nav-link" onClick={() => setMenuOpen(false)}>Admin</NavLink>
                    </li>
                  </>}
                  </>
                )}
              </ul>
            </nav>
          </div>
        </div>
      </header>
      <div className="container service-status">
        <ApiStatusBanner status={status} onRetry={() => void retry()} />
      </div>
      <main id="main" className="container main" tabIndex={-1}>
        <Outlet />
      </main>
      <footer className="site-footer">
        <div className="container">
          ReliefCheck shows documented evidence, not certification. It cannot guarantee that a charity,
          page or payment is safe.
          {' '}{staff
            ? <NavLink to={staff.role === 'admin' ? '/admin/recovery' : '/admin/dataset'}>Staff workspace</NavLink>
            : <NavLink to="/staff/login">Staff sign in</NavLink>}
        </div>
      </footer>
    </>
  )
}
