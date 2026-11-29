import type pg from 'pg'

export type RecoveryAction = 'state' | 'releases' | 'job' | 'clear' | 'reload' | 'advance' | 'cancel' | 'publish' | 'rollback'
export interface RecoveryRepository {
  execute(action: RecoveryAction, actor: string, data: Record<string, unknown>): Promise<unknown>
}

export function createPgRecovery(pool: pg.Pool): RecoveryRepository {
  async function command(action: string, actor: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { rows } = await pool.query<{ result: Record<string, unknown> }>(
      'SELECT relief.recovery_command($1, $2::uuid, $3::jsonb) AS result', [action, actor, JSON.stringify(data)],
    )
    return rows[0]!.result
  }
  return {
    async execute(action, actor, data) {
      if (action !== 'advance') return command(action, actor, data)
      // Claim commits before bounded work. No process-local queue or lease state.
      const claim = await command('claim', actor, data)
      if (typeof claim.epoch === 'number') return claim // completed request replay
      if (!claim.leaseToken) {
        const state = await command('state', actor, {})
        return { epoch: state.epoch, activeReleaseId: state.activeReleaseId, job: claim.job }
      }
      return command('advance', actor, { ...data, leaseToken: claim.leaseToken })
    },
  }
}
