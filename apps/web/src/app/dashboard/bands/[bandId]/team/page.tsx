import {notFound} from 'next/navigation'

import {BandWorkspaceHeader} from '@/components/dashboard/BandWorkspaceHeader'
import {BandTeamPanel} from '@/components/dashboard/BandTeamPanel'
import {DashboardFlashToast} from '@/components/dashboard/DashboardFlashToast'
import {requireUser} from '@/lib/auth/session'
import {getDashboardFlash} from '@/lib/dashboard/messages'
import {getBandEditorPayload} from '@/server/bands/editor-payload'

type PageProps = {
  params: Promise<{
    bandId: string
  }>
  searchParams: Promise<{
    message?: string
  }>
}

export default async function BandTeamPage({params, searchParams}: PageProps) {
  const {bandId} = await params
  const {message} = await searchParams
  const user = await requireUser()
  const payload = await getBandEditorPayload(user.id, bandId)

  if (!payload || !payload.canManage) {
    notFound()
  }

  return (
    <>
      <DashboardFlashToast flash={getDashboardFlash(message)} />
      <BandWorkspaceHeader
        bandId={payload.band.id}
        bandName={payload.band.name}
        bandStatus={payload.band.status}
        publicBandHref={payload.publicBandHref}
        canManage={payload.canManage}
        activeSection="team"
        eyebrow="Administracion · Equipo"
        description="Invitaciones, roles y acceso privado para quienes gestionan la banda."
      />

      <BandTeamPanel
        bandId={payload.band.id}
        currentUserId={user.id}
        managerRole={payload.role as NonNullable<typeof payload.role>}
        members={payload.teamMembers}
        invites={payload.pendingInvites}
        returnTo={`/dashboard/bands/${payload.band.id}/team`}
      />
    </>
  )
}
