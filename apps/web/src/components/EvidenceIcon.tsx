const paths = {
  document: 'M6 3h8l5 5v13H6z M14 3v5h5 M9 11h7m-7 3h7m-7 3h4',
  search: 'M11 21H5V3h9l4 4v2 M14 3v5h4 M8 9h3m-3 3h2 M20 19l2 2 M20.5 15.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  compare: 'M4 14h4v7H4z M10 9h4v12h-4z M16 3h4v18h-4z',
  layers: 'm2 8 10-5 10 5-10 5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  arrow: 'M3 12h17m-6-6 6 6-6 6',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M8 12l3 3 5-6',
  warning: 'm10.4 4.6-7.5 13A1.6 1.6 0 0 0 4.3 20h15.4a1.6 1.6 0 0 0 1.4-2.4l-7.5-13a1.8 1.8 0 0 0-3.2 0Z M12 9v4m0 3v.2',
  unknown: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M8 12h8',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z M12 11v5m0-8v.2',
  calendar: 'M4 6h16v15H4z M4 10h16 M8 3v5m8-5v5',
  list: 'M8 6H5v15h14V6h-3 M9 4h6v4H9z M8 12h8m-8 3h8m-8 3h5',
} as const

export function EvidenceIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none"
      stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
