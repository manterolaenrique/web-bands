type BandDocumentReference = {
  id: string
  sanity_document_id: string | null
}

export function getBandDocumentId(bandId: string) {
  return `banda-${bandId}`
}

export function isLegacyBandDocumentId(documentId: string | null | undefined) {
  return Boolean(documentId?.startsWith('banda.'))
}

/**
 * SEC-3c: el documento de Sanity de una banda SIEMPRE se deriva de su id. Nunca se usa la columna
 * `sanity_document_id` como destino de escritura: un editor podía cambiarla por PostgREST y hacer
 * que el servidor escribiera, con el token, sobre el documento de otra banda.
 */
export function resolveBandDocumentId(band: BandDocumentReference) {
  return getBandDocumentId(band.id)
}

export function shouldUpdateBandDocumentId(band: BandDocumentReference, documentId: string) {
  return band.sanity_document_id !== documentId
}
