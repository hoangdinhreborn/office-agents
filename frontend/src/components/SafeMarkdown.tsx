import type { ComponentProps } from 'react';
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

type SafeMarkdownProps = Omit<ComponentProps<typeof ReactMarkdown>, 'disallowedElements' | 'urlTransform'>;

export function SafeMarkdown({ components, remarkPlugins, ...rest }: SafeMarkdownProps) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins ?? [remarkGfm]}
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
