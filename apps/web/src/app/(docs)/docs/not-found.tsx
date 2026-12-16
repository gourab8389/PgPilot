import Link from 'next/link';
export default function DocsNotFound() {
  return (
    <article className="docs-article">
      <p className="docs-eyebrow">Documentation</p>
      <h1>We could not find that page</h1>
      <p>The address may have moved. Search the docs or start with one of these guides.</p>
      <p>Use Search documentation in the header, or try these starting points.</p>
      <ul>
        <li>
          <Link href="/docs">Documentation home</Link>
        </li>
        <li>
          <Link href="/docs/getting-started/quickstart">Quickstart</Link>
        </li>
        <li>
          <Link href="/docs/reference/api">API reference</Link>
        </li>
      </ul>
    </article>
  );
}
