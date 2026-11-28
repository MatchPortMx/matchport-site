import { getCollection } from 'astro:content'
import type { APIRoute } from 'astro'

/**
 * Prerendered sitemap — home + the legal pages (plan §6.2).
 *
 * Legal pages are listed ONLY while their frontmatter `status: approved`:
 * draft docs emit <meta name="robots" content="noindex">, and advertising a
 * noindex URL in the sitemap is contradictory — so the gate and the noindex
 * meta stay in sync (both key off the same frontmatter status).
 *
 * Paths carry trailing slashes to match the build's emitted URLs
 * (/aviso-de-privacidad/, /terminos/).
 */

export const prerender = true

const SITE = 'https://www.matchport.com.mx'

export const GET: APIRoute = async () => {
  const legalDocs = await getCollection('legal')
  const legalPaths = legalDocs
    .filter((doc) => doc.data.status === 'approved')
    .map((doc) => `/${doc.id}/`)
  const urls = ['/', ...legalPaths].map(
    (path) => `  <url><loc>${SITE}${path}</loc></url>`,
  )
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  })
}
