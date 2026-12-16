/* eslint-disable @typescript-eslint/no-explicit-any -- MDX HAST nodes include plugin-defined properties. */
import 'server-only';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import matter from 'gray-matter';
import { compileMDX } from 'next-mdx-remote/rsc';
import remarkGfm from 'remark-gfm';
import data from './generated.json';
export const docs = data;
export const docsRoot = resolve(process.cwd(), '../../docs-content');
export function getDoc(slug: string) {
  return data.pages.find((p) => p.slug === slug);
}
export function updatedAt(file: string) {
  try {
    return (
      execFileSync('git', ['log', '-1', '--format=%cs', '--', file], {
        cwd: resolve(process.cwd(), '../..'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || execFileSync('git', ['log', '-1', '--format=%cs'], { encoding: 'utf8' }).trim()
    );
  } catch {
    return 'Date unavailable';
  }
}
export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
// Local git-versioned MDX is trusted source; no remote/user MDX is evaluated.
function rehypeDocs() {
  return (tree: unknown) => {
    const counts = new Map<string, number>();
    const text = (node: any): string => node.value ?? (node.children ?? []).map(text).join('');
    const visit = (node: any) => {
      if (node.type === 'element' && /^h[23]$/.test(node.tagName)) {
        const base = slugify(text(node)),
          n = counts.get(base) ?? 0;
        counts.set(base, n + 1);
        node.properties = { ...node.properties, id: base + (n ? `-${n}` : '') };
      }
      if (node.tagName === 'pre' && node.children?.[0]?.tagName === 'code') {
        const code = node.children[0];
        const meta = code.data?.meta ?? '';
        node.properties = {
          ...node.properties,
          code: text(code),
          language: String(code.properties?.className?.[0] ?? 'language-text').replace(
            'language-',
            '',
          ),
          filename: /filename=(?:"([^"]+)"|([^\s]+))/.exec(meta)?.slice(1).find(Boolean) ?? null,
          highlight: /\{([\d,-]+)\}/.exec(meta)?.[1] ?? '',
          sample: /verify=([\w-]+)/.exec(meta)?.[1] ?? null,
          illustrative: /\billustrative\b/.test(meta),
        };
        node.children = [];
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree);
  };
}
export async function renderDoc(slug: string, components: Record<string, any>) {
  const page = getDoc(slug);
  if (!page) return null;
  const { content } = matter(
    readFileSync(resolve(docsRoot, slug ? slug + '.mdx' : 'index.mdx'), 'utf8'),
  );
  return compileMDX({
    source: content,
    components,
    options: {
      blockJS: false,
      blockDangerousJS: true,
      mdxOptions: { remarkPlugins: [remarkGfm], rehypePlugins: [rehypeDocs] },
    },
  });
}
