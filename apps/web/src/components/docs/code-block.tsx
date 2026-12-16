import { codeToHtml } from 'shiki';
import { CopyCode } from './copy-code';
export async function CodeBlock({
  code = '',
  language = 'text',
  filename,
  highlight = '',
  illustrative = false,
  sample,
}: {
  code?: string;
  language?: string;
  filename?: string;
  highlight?: string;
  illustrative?: boolean;
  sample?: string;
}) {
  const supported = [
    'javascript',
    'js',
    'typescript',
    'ts',
    'tsx',
    'jsx',
    'sql',
    'bash',
    'sh',
    'shell',
    'json',
    'yaml',
    'prisma',
    'python',
    'java',
    'text',
    'ini',
    'toml',
    'diff',
    'http',
    'css',
    'html',
  ];
  const lang = language === 'dotenv' ? 'ini' : supported.includes(language) ? language : 'text';
  const lines = new Set<number>();
  for (const part of highlight.split(',')) {
    const [start, end] = part.split('-').map(Number);
    if (start) for (let n = start; n <= (end || start); n++) lines.add(n);
  }
  const html = await codeToHtml(code.trimEnd(), {
    lang,
    themes: { light: 'github-light', dark: 'github-dark' },
    transformers: [
      {
        line(node, n) {
          if (lines.has(n)) this.addClassToHast(node, 'highlighted');
        },
      },
    ],
  });
  return (
    <figure className="docs-code" aria-label={filename ?? `${language} code sample`}>
      <figcaption>
        <span>
          {filename ?? language}
          <span className="docs-code-kind">
            {illustrative ? 'Illustrative' : sample ? 'Verified sample' : ''}
          </span>
        </span>
        <CopyCode code={code.trimEnd()} />
      </figcaption>
      <div className="docs-code-scroll" tabIndex={0} dangerouslySetInnerHTML={{ __html: html }} />
    </figure>
  );
}
