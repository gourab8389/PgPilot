import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { docs, getDoc, renderDoc, updatedAt } from '@/lib/docs/content';
import { mdxComponents } from '@/components/docs/doc-components';
import { OnThisPage } from '@/components/docs/docs-nav';
import { env } from '@/env';
export const dynamic = 'force-static';
export function generateStaticParams() {
  return docs.pages.map((p) => ({ slug: p.slug ? p.slug.split('/') : [] }));
}
type Props = { params: Promise<{ slug?: string[] }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = (await params).slug?.join('/') ?? '',
    page = getDoc(slug);
  if (!page) return { title: 'Page not found', robots: { index: false } };
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: env.appUrl + page.url },
    openGraph: {
      title: page.title,
      description: page.description,
      type: 'article',
      url: env.appUrl + page.url,
      images: [{ url: `${env.appUrl}/docs-og/${slug || 'index'}.png`, width: 1200, height: 630 }],
    },
    twitter: {
      card: 'summary_large_image',
      title: page.title,
      description: page.description,
      images: [`${env.appUrl}/docs-og/${slug || 'index'}.png`],
    },
  };
}
export default async function DocPage({ params }: Props) {
  const slug = (await params).slug?.join('/') ?? '',
    page = getDoc(slug);
  if (!page) notFound();
  const rendered = await renderDoc(slug, mdxComponents);
  if (!rendered) notFound();
  const i = docs.pages.findIndex((p) => p.slug === slug),
    previous = docs.pages[i - 1],
    next = docs.pages[i + 1];
  return (
    <div className="docs-page">
      <article className="docs-article">
        <div className="docs-eyebrow">
          {page.section}
          <span>0.1 beta</span>
        </div>
        <h1>{page.title}</h1>
        <p className="docs-lede">{page.description}</p>
        <div className="docs-prose">{rendered.content}</div>
        <div className="docs-page-meta">
          <a href={`https://github.com/gourab8389/PgPilot/edit/main/${page.file}`}>
            Edit this page
          </a>
          <span>
            Last updated <time dateTime={updatedAt(page.file)}>{updatedAt(page.file)}</time>
          </span>
        </div>
        <nav className="docs-pagination" aria-label="Previous and next pages">
          {previous ? (
            <Link href={previous.url} prefetch={false}>
              <small>Previous</small>
              <strong>{previous.title}</strong>
            </Link>
          ) : (
            <span />
          )}
          {next && (
            <Link href={next.url} prefetch={false}>
              <small>Next</small>
              <strong>{next.title}</strong>
            </Link>
          )}
        </nav>
        {!slug && (
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{
              __html: JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'TechArticle',
                headline: 'PG Pilot documentation',
                description: page.description,
                url: env.appUrl + '/docs',
                publisher: { '@type': 'Organization', name: 'PG Pilot' },
              }).replace(/</g, '\u003c'),
            }}
          />
        )}
      </article>
      <aside className="docs-toc" aria-label="Page contents">
        <OnThisPage items={page.headings} />
      </aside>
    </div>
  );
}
