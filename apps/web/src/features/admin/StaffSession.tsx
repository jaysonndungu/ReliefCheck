import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { ADMIN_ME_PATH, API_PREFIX, adminMeSchema, type AdminMe } from '@reliefcheck/contracts'
import { handleResponse } from '../../lib/api'

export type StaffSession = {
  staff: AdminMe | null; token: string | null; configured: boolean
  signIn(email: string, password: string): Promise<void>
  signOut(): Promise<void>
}
export const StaffSessionContext = createContext<StaffSession | null>(null)
let browserClient: SupabaseClient | null = null
let browserClientConfiguration = ''
export function useStaffSession(): StaffSession {
  const value = useContext(StaffSessionContext)
  if (!value) throw new Error('Staff session provider is missing')
  return value
}

export function StaffSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<{ staff: AdminMe; token: string } | null>(null)
  const generation = useRef(0)
  const [client] = useState<SupabaseClient | null>(() => {
    const url = import.meta.env.VITE_SUPABASE_URL
    const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    if (!url || !key || !key.startsWith('sb_publishable_')) return null
    try {
      if (new URL(url).protocol !== 'https:') return null
      const configuration = `${url}:${key}`
      if (!browserClient || browserClientConfiguration !== configuration) {
        browserClient = createClient(url, key, { auth: { persistSession: false, detectSessionInUrl: false, autoRefreshToken: true } })
        browserClientConfiguration = configuration
      }
      return browserClient
    } catch { return null }
  })

  async function verify(token: string) {
    const version = ++generation.current
    const response = await fetch(`${API_PREFIX}${ADMIN_ME_PATH}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, cache: 'no-store',
    })
    const staff = adminMeSchema.parse(await handleResponse(response))
    if (version === generation.current) setSession({ token, staff })
  }
  useEffect(() => {
    if (!client) return
    const { data } = client.auth.onAuthStateChange((event, refreshed) => {
      if (event === 'SIGNED_OUT') { generation.current++; setSession(null) }
      if (event === 'TOKEN_REFRESHED' && refreshed) {
        // Leave the Auth callback before making asynchronous calls.
        queueMicrotask(() => { void verify(refreshed.access_token).catch(() => setSession(null)) })
      }
    })
    return () => data.subscription.unsubscribe()
  }, [client])

  const value: StaffSession = {
    staff: session?.staff ?? null, token: session?.token ?? null, configured: client !== null,
    async signIn(email, password) {
      if (!client) throw new Error('Staff authentication is not configured.')
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      if (error || !data.session) throw new Error('Sign-in failed. Check your staff email and password.')
      try { await verify(data.session.access_token) }
      catch { await client.auth.signOut({ scope: 'local' }); throw new Error('This account could not be verified as enabled staff. Try again or contact an administrator.') }
    },
    async signOut() {
      generation.current++; setSession(null)
      await client?.auth.signOut({ scope: 'local' })
    },
  }
  return <StaffSessionContext.Provider value={value}>{children}</StaffSessionContext.Provider>
}
