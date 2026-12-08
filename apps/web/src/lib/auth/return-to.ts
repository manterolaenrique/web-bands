const DEFAULT_RETURN_TO = '/dashboard'

// Origen ficticio: solo sirve para que new URL() resuelva el valor como ruta relativa
// y poder comprobar que no escapa a otro origen.
const RETURN_TO_BASE_ORIGIN = 'https://return-to.invalid'

// Caracteres de control (incluye \t, \r, \n y DEL): el parser de URL los elimina en
// silencio y permiten disfrazar "//host" como "/\t/host".
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/

function isProtocolRelative(path: string) {
  // "//host" y "/\host" (los navegadores tratan "\" como "/") son URLs de otro origen.
  return path.length > 1 && path[0] === '/' && (path[1] === '/' || path[1] === '\\')
}

function toSafeInternalPath(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const trimmed = value.trim()

  if (!trimmed.startsWith('/') || isProtocolRelative(trimmed) || CONTROL_CHARACTERS.test(trimmed)) {
    return null
  }

  let url: URL
  try {
    url = new URL(trimmed, RETURN_TO_BASE_ORIGIN)
  } catch {
    return null
  }

  if (url.origin !== RETURN_TO_BASE_ORIGIN) {
    return null
  }

  const normalized = `${url.pathname}${url.search}${url.hash}`

  // La normalizacion ("/..//host" -> "//host") no debe producir una URL de otro origen.
  if (isProtocolRelative(normalized) || normalized.includes('\\')) {
    return null
  }

  return normalized
}

/**
 * Devuelve una ruta interna (mismo origen) segura para redirigir, o el fallback.
 * Es la unica validacion de returnTo/next de la app: usarla en todos los redirects
 * que dependan de datos del cliente.
 */
export function resolveSafeReturnTo(value: unknown, fallback = DEFAULT_RETURN_TO) {
  return toSafeInternalPath(value) ?? toSafeInternalPath(fallback) ?? DEFAULT_RETURN_TO
}

export function appendQueryParams(
  pathname: string,
  params: Record<string, string | null | undefined>
) {
  // R-9: el fragmento (#seccion) va despues de la query; si no se separa, ?message= queda dentro del hash.
  const hashIndex = pathname.indexOf('#')
  const hash = hashIndex === -1 ? '' : pathname.slice(hashIndex)
  const withoutHash = hashIndex === -1 ? pathname : pathname.slice(0, hashIndex)
  const [base, rawQuery] = withoutHash.split('?')
  const searchParams = new URLSearchParams(rawQuery || '')

  for (const [key, value] of Object.entries(params)) {
    if (!value) {
      searchParams.delete(key)
      continue
    }

    searchParams.set(key, value)
  }

  const query = searchParams.toString()
  return `${query ? `${base}?${query}` : base}${hash}`
}

