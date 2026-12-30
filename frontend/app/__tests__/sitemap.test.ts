import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import sitemap from '../sitemap'
import { answer, openStore } from '../../lib/server/__tests__/store'

const PUBLISHED = 'https://mimittos.com'
const fixedPages = ['/', '/catalog', '/about', '/contact', '/blogs', '/terms'].map((path) => `${PUBLISHED}${path}`)

const originalFetch = global.fetch
let log: jest.SpyInstance

async function listedPages() {
  return (await sitemap()).map(({ url }) => url)
}

describe('the site map', () => {
  beforeEach(() => {
    log = jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.replaceProperty(process, 'env', { ...process.env, CATALOG_API_ORIGIN: PUBLISHED })
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  it('lists every product after the fixed pages', async () => {
    openStore(PUBLISHED, { '': answer(200, [{ slug: 'osito-coral' }, { slug: 'conejo-nube' }]) })

    expect(await listedPages()).toEqual([
      ...fixedPages,
      `${PUBLISHED}/peluches/osito-coral`,
      `${PUBLISHED}/peluches/conejo-nube`,
    ])
  })

  it('leaves the blog out while it has no entries', async () => {
    openStore(PUBLISHED, { '': answer(200, []) }, answer(200, []))

    expect(await listedPages()).toEqual(fixedPages.filter((page) => page !== `${PUBLISHED}/blogs`))
  })

  it('keeps the fixed pages when the store does not answer', async () => {
    openStore(PUBLISHED, { '': answer(500) })

    expect(await listedPages()).toEqual(fixedPages)
    expect(log).toHaveBeenCalledTimes(1)
  })
})
