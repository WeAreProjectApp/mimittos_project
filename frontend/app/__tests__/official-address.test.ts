import { describe, expect, it } from '@jest/globals'

import { metadata as about } from '../about/layout'
import { generateMetadata as blogEntry } from '../blogs/[blogId]/layout'
import { metadata as blogs } from '../blogs/layout'
import { metadata as catalog } from '../catalog/layout'
import { metadata as contact } from '../contact/layout'
import { metadata as terms } from '../terms/page'

// Without its own official address, a page inherits the one of the home page, and the search engines leave it out.
describe('the official address of a page', () => {
  it.each([
    ['/about', about],
    ['/blogs', blogs],
    ['/catalog', catalog],
    ['/contact', contact],
    ['/terms', terms],
  ])('is %s', (path, metadata) => {
    expect(metadata.alternates?.canonical).toBe(path)
  })

  it('is its own for an entry of the blog', async () => {
    const metadata = await blogEntry({ params: Promise.resolve({ blogId: '7' }) })

    expect(metadata.alternates?.canonical).toBe('/blogs/7')
  })
})
