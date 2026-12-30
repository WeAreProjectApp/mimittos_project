import type { MetadataRoute } from 'next'

import { hasBlogs, listPeluches, SITE_URL } from '@/lib/server/catalog'

// Written on every request, from the saved list of products. Written once while the site is built, a store that did
// not answer in that moment would leave the products out of it.
export const dynamic = 'force-dynamic'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date()

  const staticEntries: MetadataRoute.Sitemap = [
    { url: `${SITE_URL}/`, lastModified: now, changeFrequency: 'weekly', priority: 1.0 },
    { url: `${SITE_URL}/catalog`, lastModified: now, changeFrequency: 'daily', priority: 0.9 },
    { url: `${SITE_URL}/about`, lastModified: now, changeFrequency: 'monthly', priority: 0.7 },
    { url: `${SITE_URL}/contact`, lastModified: now, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${SITE_URL}/blogs`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: `${SITE_URL}/terms`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
  ]

  const [peluches, withBlog] = await Promise.all([listPeluches(), hasBlogs()])
  const pages = withBlog ? staticEntries : staticEntries.filter(({ url }) => url !== `${SITE_URL}/blogs`)
  const peluchEntries: MetadataRoute.Sitemap = (peluches ?? []).map((p) => ({
    url: `${SITE_URL}/peluches/${p.slug}`,
    lastModified: now,
    changeFrequency: 'weekly',
    priority: 0.8,
  }))

  return [...pages, ...peluchEntries]
}
