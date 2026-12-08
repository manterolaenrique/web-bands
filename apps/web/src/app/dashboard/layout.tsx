import type {ReactNode} from 'react'

import {DashboardShell} from '@/components/dashboard/DashboardShell'
import {getCurrentUserSummary} from '@/lib/auth/user-summary'
import {isSupabaseConfigured} from '@/lib/env'
import {requireUser} from '@/lib/auth/session'

// CI-1: todo el dashboard requiere sesión, así que se renderiza por petición. Sin esto, Next intenta
// prerenderizar /dashboard/account y falla porque DashboardNavigationProvider usa useSearchParams
// sin un límite de Suspense (build de CI en rojo desde junio de 2026).
export const dynamic = 'force-dynamic'

export default async function DashboardLayout({children}: {children: ReactNode}) {
  let currentUser = null

  if (isSupabaseConfigured()) {
    await requireUser()
    currentUser = await getCurrentUserSummary().catch(() => null)
  }

  return <DashboardShell currentUser={currentUser}>{children}</DashboardShell>
}
