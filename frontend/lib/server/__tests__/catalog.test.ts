import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import { findPeluch, listPeluches } from '../catalog'
import { answer, openStore } from './store'

const PUBLISHED = 'https://mimittos.com'
const LOCAL = 'http://localhost:8000'
const osito = { slug: 'osito-coral', title: 'Osito Coral' }
const conejo = { slug: 'conejo-nube', title: 'Conejo Nube' }

const originalFetch = global.fetch
let log: jest.SpyInstance

function runWith(values: Partial<NodeJS.ProcessEnv>) {
  jest.replaceProperty(process, 'env', { ...process.env, ...values })
}

describe('the catalog that the server reads', () => {
  beforeEach(() => {
    log = jest.spyOn(console, 'error').mockImplementation(() => {})
    // The published site, built on a machine whose settings name an address where nobody answers.
    runWith({ NODE_ENV: 'production', NEXT_PUBLIC_BACKEND_ORIGIN: LOCAL, CATALOG_API_ORIGIN: '' })
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  it('comes from the published site whatever address the building machine names', async () => {
    openStore(PUBLISHED, { '': answer(200, [osito]) })

    expect(await findPeluch('osito-coral')).toEqual({ status: 'found', peluch: osito })
  })

  it.each<[string, Partial<NodeJS.ProcessEnv>, string]>([
    ['CATALOG_API_ORIGIN when it has a value', { CATALOG_API_ORIGIN: 'http://127.0.0.1:9000/' }, 'http://127.0.0.1:9000'],
    ['the backend of a development server', { NODE_ENV: 'development', NEXT_PUBLIC_BACKEND_ORIGIN: 'http://127.0.0.1:9100' }, 'http://127.0.0.1:9100'],
    ['port 8000 of a development server without settings', { NODE_ENV: 'development', NEXT_PUBLIC_BACKEND_ORIGIN: '' }, LOCAL],
  ])('comes from %s', async (_where, values, origin) => {
    runWith(values)
    openStore(origin, { '': answer(200, [osito]) })

    expect(await listPeluches()).toEqual([osito])
  })

  it('has a product newer than the saved list', async () => {
    openStore(PUBLISHED, { '': answer(200, [conejo]), 'osito-coral/': answer(200, osito) })

    expect(await findPeluch('osito-coral')).toEqual({ status: 'found', peluch: osito })
  })

  it('calls a product missing on a 404', async () => {
    openStore(PUBLISHED, { '': answer(200, [conejo]) })

    expect(await findPeluch('osito-coral')).toEqual({ status: 'missing' })
  })

  it('does not take the answer of another address for a product', async () => {
    openStore(PUBLISHED, { '': answer(200, [conejo]), 'featured/': answer(200, [osito]) })

    expect(await findPeluch('featured')).toEqual({ status: 'missing' })
  })

  it.each([
    ['refuses more requests', answer(429)],
    ['fails', answer(500)],
    ['is not at that address', answer(404)],
    ['answers something that is not a list', answer(200, { detail: 'mantenimiento' })],
  ])('does not call a product missing when the store %s', async (_trouble, list) => {
    openStore(PUBLISHED, { '': list })

    expect(await findPeluch('osito-coral')).toEqual({ status: 'unavailable' })
  })

  it.each([429, 500])('does not call a product missing when its own address answers %i', async (status) => {
    openStore(PUBLISHED, { '': answer(200, [conejo]), 'osito-coral/': answer(status) })

    expect(await findPeluch('osito-coral')).toEqual({ status: 'unavailable' })
  })

  it('stops waiting for the store after three seconds', async () => {
    const limit = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
    openStore(PUBLISHED, { '': answer(200, [osito]) })

    expect(await listPeluches()).toBeNull()
    expect(limit).toHaveBeenCalledWith(3000)
  })

  it('leaves one line with the address where nobody answered', async () => {
    runWith({ CATALOG_API_ORIGIN: LOCAL })
    openStore(PUBLISHED, {})

    await findPeluch('osito-coral')

    expect(log.mock.calls).toEqual([[`[catalog] ${LOCAL}/api/peluches/: fetch failed (ECONNREFUSED)`]])
  })

  it('is asked for once by the pages that open at the same time', async () => {
    const store = openStore(PUBLISHED, { '': answer(200, [osito, conejo]) })

    const pages = await Promise.all(['osito-coral', 'conejo-nube'].map((slug) => findPeluch(slug)))

    expect(pages).toEqual([{ status: 'found', peluch: osito }, { status: 'found', peluch: conejo }])
    expect(store).toHaveBeenCalledTimes(1)
  })

  it('is asked for again after a failure', async () => {
    openStore(PUBLISHED, { '': answer(500) })
    await listPeluches()
    openStore(PUBLISHED, { '': answer(200, [osito]) })

    expect(await listPeluches()).toEqual([osito])
  })

  it('is saved for ten minutes', async () => {
    const store = openStore(PUBLISHED, { '': answer(200, [osito]) })

    await listPeluches()

    expect(store).toHaveBeenCalledWith(`${PUBLISHED}/api/peluches/`, expect.objectContaining({ next: { revalidate: 600 } }))
  })
})
