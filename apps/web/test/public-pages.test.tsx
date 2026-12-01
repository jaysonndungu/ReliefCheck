import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AboutPage } from '../src/pages/AboutPage'
import { ComparePage } from '../src/pages/ComparePage'
import { PlaceholderPage } from '../src/pages/PlaceholderPage'
import { channels, disasters } from './visual-preview/fixtures'

afterEach(cleanup)

it('explains the three appeal outcomes and their scope', () => {
  render(<AboutPage />)
  for (const name of ['Documented official channel', 'Published warning found', 'Insufficient evidence']) {
    expect(screen.getByRole('heading', { name })).toBeTruthy()
  }
  expect(screen.getByText(/recorded hostname or exact URL/)).toBeTruthy()
})

it('shows only the availability state on the public comparison page', () => {
  render(<ComparePage />)
  expect(screen.getByRole('heading', { name: 'Comparison is unavailable' })).toBeTruthy()
  expect(screen.queryByRole('table')).toBeNull()
})

it('filters and clears illustrative channel data in preview', async () => {
  render(<ComparePage preview={{ channels, disasters }} />)
  const user = userEvent.setup()
  const table = within(screen.getByRole('table'))
  expect(table.getByRole('columnheader', { name: 'Sample Channel A' })).toBeTruthy()
  expect(table.getByRole('rowheader', { name: 'Limitations' })).toBeTruthy()
  await user.selectOptions(screen.getByRole('combobox', { name: 'Supported needs' }), 'Food')
  expect(screen.getByText(/fewer than two sample channels/i)).toBeTruthy()
  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(screen.getByRole('columnheader', { name: 'Sample Channel B' })).toBeTruthy()
})

it('provides an evidence explanation link on the public appeal placeholder', () => {
  render(<PlaceholderPage title="Check an Appeal" summary="Review an appeal against published evidence." />)
  expect(screen.getByRole('link', { name: 'About the evidence' }).getAttribute('href')).toBe('/about')
  expect(screen.queryByRole('textbox')).toBeNull()
})
