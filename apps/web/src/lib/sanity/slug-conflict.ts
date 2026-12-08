import {getSanityWriteClient} from './client'

// SEC-2: ningún otro documento de banda (publicado o borrador) puede tener el mismo slug.
// Se excluyen solo los documentos PROPIOS por _id (actual y heredado, con y sin borrador).
// No se excluye por el campo bandId: un documento ajeno que lo declare no debe quedar oculto.
const bandSlugConflictQuery = `count(*[
  _type == "banda" &&
  slug.current == $slug &&
  !(_id in [$documentId, $draftId, $legacyId, $legacyDraftId])
])`

export async function hasBandSlugConflict(slug: string, bandId: string, documentId: string) {
  const client = getSanityWriteClient().withConfig({perspective: 'raw'})
  const count = await client.fetch<number>(bandSlugConflictQuery, {
    slug,
    documentId,
    draftId: `drafts.${documentId}`,
    legacyId: `banda.${bandId}`,
    legacyDraftId: `drafts.banda.${bandId}`,
  })

  return count > 0
}
