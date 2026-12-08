import {createClient} from '@sanity/client'

import {getSanityWriteToken, readServerSecret, sanityEnv} from '@/lib/env'

export const publicSanityClient = createClient({
  projectId: sanityEnv.projectId,
  dataset: sanityEnv.dataset,
  apiVersion: sanityEnv.apiVersion,
  useCdn: true,
})

function resolveSanityServerToken() {
  return readServerSecret(process.env.SANITY_API_READ_TOKEN) ?? readServerSecret(process.env.SANITY_API_WRITE_TOKEN)
}

export function getServerSanityClient() {
  const token = resolveSanityServerToken()

  return publicSanityClient.withConfig({
    token,
    useCdn: false,
    perspective: token ? 'published' : undefined,
  })
}

export function getSanityWriteClient() {
  const token = getSanityWriteToken()

  if (!token) {
    throw new Error('Missing SANITY_API_WRITE_TOKEN.')
  }

  return publicSanityClient.withConfig({
    token,
    useCdn: false,
  })
}
