const HTML_TAG = /<\/?(p|br|div|span|strong|b|em|i|u|ul|ol|li|a|h[1-6]|code|pre|blockquote)\b[^>]*>/i;

/** True when the text carries HTML markup rather than plain text or Markdown. */
export function looksLikeHtml(text: string): boolean {
  return HTML_TAG.test(text);
}

function inline(node: Node): string {
  return Array.from(node.childNodes).map(convert).join('');
}

function convert(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\s+/g, ' ');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  const text = inline(element);
  switch (tag) {
    case 'br':
      return '\n';
    case 'p':
    case 'div':
      return `${text.trim()}\n\n`;
    case 'strong':
    case 'b':
      return text.trim() ? `**${text.trim()}**` : '';
    case 'em':
    case 'i':
      return text.trim() ? `*${text.trim()}*` : '';
    case 'code':
      return `\`${text}\``;
    case 'pre':
      return `\n\`\`\`\n${element.textContent ?? ''}\n\`\`\`\n\n`;
    case 'blockquote':
      return `${text.trim().split('\n').map((line) => `> ${line}`).join('\n')}\n\n`;
    case 'ul':
    case 'ol':
      return `${Array.from(element.children)
        .map((item, index) => `${tag === 'ol' ? `${index + 1}.` : '-'} ${inline(item).trim()}`)
        .join('\n')}\n\n`;
    case 'a': {
      const href = element.getAttribute('href') ?? '';
      return /^https?:\/\//i.test(href) ? `[${text.trim() || href}](${href})` : text;
    }
    case 'script':
    case 'style':
      return '';
    default:
      return /^h[1-6]$/.test(tag) ? `### ${text.trim()}\n\n` : text;
  }
}

/**
 * Markdown for display. The HTML is parsed into a detached document and never inserted, so its
 * scripts and handlers never run; the Markdown renderer then escapes whatever text remains.
 */
export function htmlToMarkdown(html: string): string {
  const document = new DOMParser().parseFromString(html, 'text/html');
  return convert(document.body).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Text an agent wrote, in Markdown whether it arrived as HTML or Markdown. */
export function readableMarkdown(text: string): string {
  return looksLikeHtml(text) ? htmlToMarkdown(text) : text;
}
