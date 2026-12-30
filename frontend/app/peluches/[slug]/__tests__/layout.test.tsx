import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { render } from '@testing-library/react'

import PeluchLayout, { generateMetadata } from '../layout'
import { answer, openStore } from '../../../../lib/server/__tests__/store'

jest.mock('next/script', () => ({
  __esModule: true,
  default: ({ id, children }: { id: string; children: string }) => <script id={id} type="application/ld+json">{children}</script>,
}))

const PUBLISHED = 'https://mimittos.com'
const params = Promise.resolve({ slug: 'osito-coral' })
const osito = {
  slug: 'osito-coral', title: 'Osito Coral', category_name: 'Osos',
  lead_description: 'El osito más querido', min_price: 90000, discounted_min_price: 85500,
  available_colors: [{ preview_url: '/media/rosa.jpg' }], gallery_urls: ['/media/galeria.jpg'],
}

const originalFetch = global.fetch
let log: jest.SpyInstance

describe('what a search engine reads in the page of a product', () => {
  beforeEach(() => {
    log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.replaceProperty(process, 'env', { ...process.env, CATALOG_API_ORIGIN: PUBLISHED })
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  it('has the name of the product in the title', async () => {
    openStore(PUBLISHED, { '': answer(200, [osito]) })

    expect(await generateMetadata({ params })).toMatchObject({
      title: 'Osito Coral — Peluche artesanal personalizable',
      description: 'El osito más querido',
    })
  })

  it('is free to appear under its own address', async () => {
    openStore(PUBLISHED, { '': answer(200, [osito]) })

    const metadata = await generateMetadata({ params })

    expect(metadata.alternates).toEqual({ canonical: '/peluches/osito-coral' })
    expect(metadata).not.toHaveProperty('robots')
  })

  it('stays out of the results when the product does not exist', async () => {
    openStore(PUBLISHED, { '': answer(200, []) })

    expect(await generateMetadata({ params })).toEqual({
      title: 'Peluche no encontrado',
      alternates: { canonical: '/peluches/osito-coral' },
      robots: { index: false, follow: true },
    })
  })

  it.each<[string, () => void]>([
    ['refuses more requests', () => { openStore(PUBLISHED, { '': answer(429) }) }],
    ['fails', () => { openStore(PUBLISHED, { '': answer(500) }) }],
    ['cannot be reached', () => { openStore('http://localhost:8000', {}) }],
    ['takes too long', () => {
      jest.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort())
      openStore(PUBLISHED, { '': answer(200, [osito]) })
    }],
  ])('keeps its place in the results when the store %s', async (_trouble, breakStore) => {
    breakStore()

    expect(await generateMetadata({ params })).toEqual({ alternates: { canonical: '/peluches/osito-coral' } })
    expect(log).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the photo of the first color', osito, '/media/rosa.jpg'],
    ['the photo of the gallery', { ...osito, available_colors: [] }, '/media/galeria.jpg'],
    ['the logo', { ...osito, available_colors: [], gallery_urls: [] }, '/mimittos/logo-dark-big.png'],
  ])('describes the product with its price next to %s', async (_photo, peluch, path) => {
    openStore(PUBLISHED, { '': answer(200, [peluch]) })

    render(await PeluchLayout({ children: null, params }))

    expect(JSON.parse(document.getElementById('product-jsonld')?.textContent ?? '{}')).toMatchObject({
      name: 'Osito Coral',
      image: `${PUBLISHED}${path}`,
      offers: { price: '85500', priceCurrency: 'COP' },
    })
  })
})
