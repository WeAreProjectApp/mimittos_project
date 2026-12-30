import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        // The catalog and the page of each product are drawn with this data. Without it, a search engine draws a page
        // that says that the product was not found.
        allow: ['/', '/api/peluches/'],
        disallow: [
          '/api/',
          '/backoffice',
          '/admin-login',
          '/sign-in',
          '/sign-up',
          '/forgot-password',
          '/cart',
          '/checkout',
          '/payment',
          '/order-confirmed',
          '/orders',
          '/tracking',
        ],
      },
    ],
    sitemap: 'https://mimittos.com/sitemap.xml',
    host: 'https://mimittos.com',
  }
}
