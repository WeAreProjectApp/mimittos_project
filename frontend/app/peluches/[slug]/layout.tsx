import type { Metadata } from 'next'
import Script from 'next/script'

import { findPeluch, SITE_URL } from '@/lib/server/catalog'
import type { Peluch } from '@/lib/types'

function coverOf(p: Peluch): string {
  return p.available_colors?.[0]?.preview_url || p.gallery_urls?.[0] || '/mimittos/logo-dark-big.png'
}

function trim(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max - 1).trimEnd() + '…'
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const lookup = await findPeluch(slug)
  // In every case: without its own address, the page inherits the one of the home page as its official version.
  const alternates = { canonical: `/peluches/${slug}` }

  if (lookup.status === 'missing') {
    return { title: 'Peluche no encontrado', alternates, robots: { index: false, follow: true } }
  }
  if (lookup.status === 'unavailable') return { alternates }

  const p = lookup.peluch
  const title = `${p.title} — Peluche artesanal personalizable`
  const rawDesc =
    (typeof p.lead_description === 'string' && p.lead_description) ||
    `Conoce el peluche ${p.title} de MIMITTOS: hecho a mano en Colombia, personalizable en tamaño, color, huella y audio.`
  const description = trim(rawDesc.replace(/\s+/g, ' ').trim(), 160)

  const cover = coverOf(p)

  return {
    title,
    description,
    alternates,
    openGraph: {
      title: `${p.title} · MIMITTOS`,
      description,
      url: `${SITE_URL}/peluches/${p.slug}`,
      type: 'website',
      images: [{ url: cover, width: 1200, height: 1200, alt: p.title }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${p.title} · MIMITTOS`,
      description,
      images: [cover],
    },
  }
}

export default async function PeluchLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ slug: string }>
}) {
  const { slug } = await params
  const lookup = await findPeluch(slug)

  let productJsonLd: Record<string, unknown> | null = null
  let breadcrumbJsonLd: Record<string, unknown> | null = null

  if (lookup.status === 'found') {
    const p = lookup.peluch
    const price = p.discounted_min_price ?? p.min_price ?? null

    productJsonLd = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.title,
      description: (typeof p.lead_description === 'string' && p.lead_description) || `Peluche artesanal MIMITTOS: ${p.title}`,
      image: new URL(coverOf(p), SITE_URL).href,
      brand: { '@type': 'Brand', name: 'MIMITTOS' },
      category: p.category_name || 'Peluches artesanales',
      url: `${SITE_URL}/peluches/${p.slug}`,
      ...(price != null && {
        offers: {
          '@type': 'Offer',
          price: String(Math.round(price)),
          priceCurrency: 'COP',
          availability: 'https://schema.org/InStock',
          url: `${SITE_URL}/peluches/${p.slug}`,
          priceValidUntil: new Date(new Date().getFullYear() + 1, 11, 31).toISOString().slice(0, 10),
        },
      }),
    }

    breadcrumbJsonLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Inicio', item: SITE_URL },
        { '@type': 'ListItem', position: 2, name: 'Catálogo', item: `${SITE_URL}/catalog` },
        { '@type': 'ListItem', position: 3, name: p.title, item: `${SITE_URL}/peluches/${p.slug}` },
      ],
    }
  }

  return (
    <>
      {children}
      {productJsonLd && (
        <Script id="product-jsonld" type="application/ld+json" strategy="afterInteractive">
          {JSON.stringify(productJsonLd)}
        </Script>
      )}
      {breadcrumbJsonLd && (
        <Script id="breadcrumb-jsonld" type="application/ld+json" strategy="afterInteractive">
          {JSON.stringify(breadcrumbJsonLd)}
        </Script>
      )}
    </>
  )
}
