import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { Layout } from '../src/components/Layout'
import { StaffSessionContext, type StaffSession } from '../src/features/admin/StaffSession'

function CurrentPath() {
  return <p>{useLocation().pathname}</p>
}

function mountNavigation(staff: StaffSession['staff'] = null) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'ok' })))
  const session: StaffSession = {
    staff, token: null, configured: Boolean(staff), signIn: vi.fn(), signOut: vi.fn(),
  }
  render(
    <StaffSessionContext.Provider value={session}>
      <MemoryRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="*" element={<CurrentPath />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </StaffSessionContext.Provider>,
  )
  return { user: userEvent.setup(), menu: screen.getByRole('button', { name: 'Menu' }) }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('starts closed, exposes ordered links and the current route, and closes on selection', async () => {
  const { user, menu } = mountNavigation()
  expect(menu.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('navigation', { name: 'Primary' })).toBeNull()

  await user.click(menu)
  expect(menu.getAttribute('aria-expanded')).toBe('true')
  const navigation = screen.getByRole('navigation', { name: 'Primary' })
  expect(menu.getAttribute('aria-controls')).toBe(navigation.id)
  const links = within(navigation).getAllByRole('link')
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Home', '/'],
    ['Check an Appeal', '/appeal'],
    ['Compare Channels', '/compare'],
    ['About the Evidence', '/about'],
  ])
  expect(links[0]?.getAttribute('aria-current')).toBe('page')

  await user.click(within(navigation).getByRole('link', { name: 'Compare Channels' }))
  expect(screen.getByText('/compare')).toBeTruthy()
  expect(menu.getAttribute('aria-expanded')).toBe('false')

  await user.click(menu)
  expect(screen.getByRole('link', { name: 'Compare Channels' }).getAttribute('aria-current')).toBe('page')
  expect(screen.getByRole('link', { name: 'Home' }).hasAttribute('aria-current')).toBe(false)
})

it('supports Tab and Escape, returns focus to Menu, and dismisses on outside click', async () => {
  const { user, menu } = mountNavigation()
  menu.focus()
  await user.keyboard('{Enter}')
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Home' }))
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Check an Appeal' }))
  await user.keyboard('{Escape}')
  expect(menu.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(menu)

  await user.click(menu)
  await user.click(screen.getByRole('main'))
  expect(menu.getAttribute('aria-expanded')).toBe('false')
})

it('retains the Admin destination for a staff session', async () => {
  const { user, menu } = mountNavigation({
    userId: '11111111-1111-4111-8111-111111111111', role: 'admin', capabilities: ['kb_recovery'],
  })
  expect(screen.queryByRole('link', {name:'Staff sign in'})).toBeNull()
  expect(screen.getByRole('link', {name:'Staff workspace'}).getAttribute('href')).toBe('/admin/recovery')
  await user.click(menu)
  const links = within(screen.getByRole('navigation', { name: 'Primary' })).getAllByRole('link')
  expect(links.some(link=>link.textContent==='Dataset'&&link.getAttribute('href')==='/admin/dataset')).toBe(true)
  expect(links.at(-1)?.textContent).toBe('Admin')
  expect(links.at(-1)?.getAttribute('href')).toBe('/admin/recovery')
  expect(within(screen.getByRole('navigation', {name:'Primary'})).getByRole('link',{name:'Usage logs'}).getAttribute('href')).toBe('/admin/logs')
  await user.click(screen.getByRole('link',{name:'Analytics'}))
  expect(screen.getByText('/admin/performance')).toBeTruthy()
  expect(menu.getAttribute('aria-expanded')).toBe('false')
})

it('keeps administrator destinations out of the developer menu', async () => {
  const {user,menu}=mountNavigation({userId:'11111111-1111-4111-8111-111111111111',role:'developer',capabilities:[]})
  await user.click(menu)
  expect(screen.getByRole('link',{name:'Dataset'})).toBeTruthy()
  for(const name of ['Analytics','Usage logs','Admin']) expect(screen.queryByRole('link',{name})).toBeNull()
})
