import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import BlogsLayout from '../layout'
import { answer, openStore } from '../../../lib/server/__tests__/store'

const PUBLISHED = 'https://mimittos.com'
const originalFetch = global.fetch

describe('the blog', () => {
  beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.replaceProperty(process, 'env', { ...process.env, CATALOG_API_ORIGIN: PUBLISHED })
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  it('sends the visitor to the catalog while it has no entries', async () => {
    openStore(PUBLISHED, {}, answer(200, []))

    await expect(BlogsLayout({ children: 'entries' })).rejects.toMatchObject({ digest: expect.stringContaining(';/catalog;') })
  })

  it.each([
    ['it has entries', answer(200, [{ id: 1 }])],
    ['the store does not answer', answer(500)],
  ])('opens when %s', async (_when, blogs) => {
    openStore(PUBLISHED, {}, blogs)

    expect(await BlogsLayout({ children: 'entries' })).toBe('entries')
  })
})
