import { useMemo, type ComponentProps } from 'react';
import { detokenizeText, EMPTY_SECRETS } from '../lib/secret-box';
import type { ProjectSecret } from '../types/workspace';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

const SAFE_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

export function isSafeMarkdownHref(href: string | undefined): boolean {
  if (!href) return false;
  if (href.startsWith('#')) return true;
  try {
    const parsed = new URL(href);
    return SAFE_LINK_SCHEMES.has(parsed.protocol);
  } catch {
    return false;
  }
}

export const SAFE_MARKDOWN_DISALLOWED_ELEMENTS = ['img'] as const;

export function safeMarkdownUrlTransform(url: string): string {
  return isSafeMarkdownHref(url) ? url : '';
}

type SafeMarkdownProps = Omit<ComponentProps<typeof ReactMarkdown>, 'disallowedElements' | 'urlTransform'> & {
  secrets?: ProjectSecret[];
};

type MarkdownNode = { type: string; value?: string; children?: MarkdownNode[] };

function revealSecretText(secrets: ProjectSecret[]) {
  return () => {
    function visit(node: MarkdownNode) {
      if (node.value && (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code')) {
        node.value = detokenizeText(node.value, secrets);
      }
      node.children?.forEach(visit);
    }
    return visit;
  };
}

export function SafeMarkdown({ components, remarkPlugins, secrets = EMPTY_SECRETS, ...rest }: SafeMarkdownProps) {
  // Resolve tokens in text nodes after parsing. Secret values cannot become
  // Markdown syntax, links, or HTML attributes.
  const plugins = useMemo(() => [
    ...(remarkPlugins ?? [remarkGfm]),
    ...(secrets.length ? [revealSecretText(secrets)] : []),
  ], [remarkPlugins, secrets]);
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      disallowedElements={[...SAFE_MARKDOWN_DISALLOWED_ELEMENTS]}
      urlTransform={safeMarkdownUrlTransform}
      components={{
        a: ({ href, children, ...linkProps }) => {
          if (!isSafeMarkdownHref(href)) {
            return <span className="text-[var(--text-muted)]">{children}</span>;
          }
          return (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent-ink)] hover:underline"
              {...linkProps}
            >
              {children}
            </a>
          );
        },
        ...components,
      }}
      {...rest}
    />
  );
}
