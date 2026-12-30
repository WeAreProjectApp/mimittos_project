import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { hasBlogs } from '@/lib/server/catalog'

export const metadata: Metadata = {
  title: 'Blog',
  alternates: { canonical: '/blogs' },
}

// Decided on every visit. Decided once while the site is built, the blog would stay as it was in that moment.
export const dynamic = 'force-dynamic'

export default async function BlogsLayout({ children }: { children: React.ReactNode }) {
  // With nothing to read yet, the visitor goes on to the catalog.
  if (!(await hasBlogs())) redirect('/catalog')
  return children
}
