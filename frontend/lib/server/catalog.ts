import { cache } from 'react'

import type { Peluch } from '@/lib/types'

export const SITE_URL = 'https://mimittos.com'

const KEEP_SECONDS = 600
const MAX_WAIT_MS = 3000

export type PeluchLookup =
  | { status: 'found'; peluch: Peluch }
  | { status: 'missing' }
  | { status: 'unavailable' }

/**
 * Where the server asks for the catalog: the published site asks itself, a development server asks its own backend.
 * CATALOG_API_ORIGIN has no NEXT_PUBLIC_ on purpose. Next writes those variables into the site while it is built, so
 * the address of the machine that builds would stay in it.
 */
function catalogOrigin(): string {
  const usual = process.env.NODE_ENV === 'production'
    ? SITE_URL
    : process.env.NEXT_PUBLIC_BACKEND_ORIGIN || 'http://localhost:8000'
  return (process.env.CATALOG_API_ORIGIN || usual).replace(/\/$/, '')
}

function ask(url: string): Promise<Response> {
  return fetch(url, { next: { revalidate: KEEP_SECONDS }, signal: AbortSignal.timeout(MAX_WAIT_MS) })
}

function reportFailure(url: string, error: unknown): void {
  const { message, cause } = error as Error & { cause?: { code?: string } }
  console.error(`[catalog] ${url}: ${message}${cause?.code ? ` (${cause.code})` : ''}`)
}

/**
 * Every product on sale, or null when the store does not answer. All the pages and the site map share one saved
 * answer, so a crawler that visits every product costs the store a single request.
 */
export const listPeluches = cache(async (): Promise<Peluch[] | null> => {
  const url = `${catalogOrigin()}/api/peluches/`
  try {
    const response = await ask(url)
    const peluches = response.ok ? await response.json() : null
    if (!Array.isArray(peluches)) throw new Error(`status ${response.status} without a list of products`)
    return peluches
  } catch (error) {
    reportFailure(url, error)
    return null
  }
})

/**
 * The product of a page. Only a 404 means that it does not exist: any other failure is 'unavailable', so a slow or
 * busy moment of the store never takes a page out of the search engines.
 */
export const findPeluch = cache(async (slug: string): Promise<PeluchLookup> => {
  const peluches = await listPeluches()
  if (!peluches) return { status: 'unavailable' }

  const listed = peluches.find((peluch) => peluch.slug === slug)
  if (listed) return { status: 'found', peluch: listed }

  // The product can be newer than the saved list. Its own address comes last because reading it counts as a visit.
  const url = `${catalogOrigin()}/api/peluches/${encodeURIComponent(slug)}/`
  try {
    const response = await ask(url)
    if (response.status === 404) return { status: 'missing' }
    if (!response.ok) throw new Error(`status ${response.status}`)
    const peluch = await response.json()
    return peluch.slug === slug ? { status: 'found', peluch } : { status: 'missing' }
  } catch (error) {
    reportFailure(url, error)
    return { status: 'unavailable' }
  }
})
