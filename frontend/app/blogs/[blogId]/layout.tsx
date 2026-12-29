import type { Metadata } from 'next'

export async function generateMetadata({ params }: { params: Promise<{ blogId: string }> }): Promise<Metadata> {
  const { blogId } = await params
  return { alternates: { canonical: `/blogs/${blogId}` } }
}

export default function BlogEntryLayout({ children }: { children: React.ReactNode }) {
  return children
}
