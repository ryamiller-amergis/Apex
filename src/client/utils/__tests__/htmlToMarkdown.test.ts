import { htmlToMarkdown, looksLikeHtml, readableMarkdown } from '../htmlToMarkdown';

describe('htmlToMarkdown', () => {
  it('turns paragraphs, emphasis, line breaks, and lists into Markdown', () => {
    expect(htmlToMarkdown(
      '<p>Hi team,</p><p>We confirmed a <strong>code defect</strong>.<br>Use the <em>active</em> rates.</p>'
      + '<ul><li>Web</li><li>Mobile</li></ul>',
    )).toBe('Hi team,\n\nWe confirmed a **code defect**.\nUse the *active* rates.\n\n- Web\n- Mobile');
  });

  it('keeps web links and drops other link targets', () => {
    expect(htmlToMarkdown('<a href="https://dev.azure.com/pr/1">this pull request</a>'))
      .toBe('[this pull request](https://dev.azure.com/pr/1)');
    expect(htmlToMarkdown('<a href="javascript:alert(1)">click</a>')).toBe('click');
  });

  it('drops scripts and styles', () => {
    expect(htmlToMarkdown('<p>Safe</p><script>alert(1)</script><style>p{}</style>')).toBe('Safe');
  });
});

describe('readableMarkdown', () => {
  it('leaves Markdown alone', () => {
    const markdown = '## Root cause\n\nThe dropdown ignores expiry dates.';
    expect(looksLikeHtml(markdown)).toBe(false);
    expect(readableMarkdown(markdown)).toBe(markdown);
  });

  it('converts HTML', () => {
    expect(readableMarkdown('<p>One</p><p>Two</p>')).toBe('One\n\nTwo');
  });
});
