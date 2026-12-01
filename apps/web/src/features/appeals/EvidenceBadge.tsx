import type { AppealResult } from '@reliefcheck/contracts'
import { EvidenceIcon } from '../../components/EvidenceIcon'

export const APPEAL_STATUS_LABELS = {
  documented_official_channel: 'Documented official channel',
  published_warning_found: 'Published warning found',
  insufficient_evidence: 'Insufficient evidence',
} satisfies Record<AppealResult['status'], string>

export const APPEAL_STATUS_ICONS = {
  documented_official_channel: 'check',
  published_warning_found: 'warning',
  insufficient_evidence: 'unknown',
} as const satisfies Record<AppealResult['status'], string>

export function EvidenceBadge({ status }: { status: AppealResult['status'] }) {
  return (
    <p className={`evidence-status status-${status}`}>
      <EvidenceIcon name={APPEAL_STATUS_ICONS[status]} />
      <span>{APPEAL_STATUS_LABELS[status]}</span>
    </p>
  )
}
