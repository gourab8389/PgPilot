# Public documentation site

Status: implemented locally, no deployment. Content is trusted, versioned MDX under root docs-content; no CMS or user-supplied/remote MDX.

## Pipeline

Choose next-mdx-remote 6.0.0 RSC compileMDX rather than file-per-route @next/mdx. One optional catch-all route enumerates content with generateStaticParams and force-static, keeps frontmatter/navigation/verification in one filesystem pipeline, and supports the existing Next.js App Router. This follows the [Next.js MDX guide](https://nextjs.org/docs/app/guides/mdx). JavaScript expressions are enabled only for checked-in JSX component props; blockDangerousJS remains enabled. Code fences are strings, never executed by page rendering.

Shiki 4.6.0 highlights on the server with github-light/github-dark themes; no highlighter ships to the browser. Copy controls sit outside horizontally scrollable code; filenames and line ranges are supported. See [Shiki dual themes](https://shiki.style/guide/dual-themes). MiniSearch 7.2.0 builds a versioned full-text index during generation; the client caches it for offline search and supports keyboard results. See [MiniSearch documentation](https://lucaong.github.io/minisearch/).

The root layout no longer reads request cookies, allowing public static generation. The pre-paint script validates the accent cookie/localStorage and applies it before hydration. Theme and accent controls reuse existing providers. Query caching, session-expiry handling, tooltips and toasts are scoped to the account/dashboard layouts so public docs do not load those dependencies. The search artifact and its small library are cached on a connected visit, while index deserialization waits for search intent. The auth proxy continues matching only dashboard/login/signup/forgot-password; docs never enter that matcher.

## Generated reference and checks

The build reads shared types/constants and parses controller decorators, Swagger summaries, DTO constraints and permission metadata through TypeScript AST. It includes platform and clearly marked internal agent endpoints; gateway route metadata lives in apps/gateway/src/route-catalog.ts because its wildcard dispatcher has no Nest Swagger decorators. Custom runtime checks/project-specific SQL schemas cannot be fully inferred; the API reference states these limits.

Permissions, limits and errors render from generated JSON, not hand-copied MDX tables. Source hashes make code changes invalidate snapshots. docs:generate updates snapshots/search; docs:check regenerates in memory and fails on drift, bad links/anchors, incomplete frontmatter, unfinished prose, untagged code or real-looking refs/tokens. Code sample verification extracts the actual tagged fences and runs them against a disposable project. App scaffolding and operator-dependent fragments are explicitly illustrative and inventoried.

Navigation has a small client-only artifact; large API/reference data stays server-side. Open Graph PNGs are generated during build, cached by content hash, and excluded from git. Sitemap, robots, canonical URLs, page metadata and home JSON-LD are static. Last-updated dates come from git; CI checks out full history. docs-redirects.json is the reviewed redirect map. The package Turbo build includes root MDX and reference-source inputs and restores generated OG assets with cached builds. CI runs docs:check explicitly before the build.

## UX

Established PG Pilot tokens, six accents, readable article widths, left sections, right scroll-spy contents, previous/next and repo edit links. Mobile uses an accessible navigation drawer (including its Dashboard link on narrow screens); Ctrl/Cmd+K opens search. Unknown docs paths return 404 with search and suggested starting points. Print CSS hides navigation and exposes code/tab content. The single version selector identifies 0.1 beta without inventing historical versions. No Ask AI feature, CLI product or deployment is added.

## Dependencies

Runtime: next-mdx-remote 6.0.0, shiki 4.6.0, minisearch 7.2.0, gray-matter 4.0.3, remark-gfm 4.0.1. Build/test: @mdx-js/mdx 3.1.1, lighthouse 13.6.0, chrome-launcher 1.2.3. ORM verification adds typeorm 0.3.28 and reflect-metadata 0.2.2 to the existing private smoke package; Python/JDBC test tools are pinned separately. Existing Next.js 16.4.2 and React 19.3.1 remain unchanged.

## Measurement profile

The required three-page Lighthouse gate uses the official desktop preset, with unmodified preset throttling. Mobile layout, controls and dark/light rendering are tested separately; default mobile Lighthouse diagnostic results are also retained and reported without claiming they meet the desktop performance threshold.
