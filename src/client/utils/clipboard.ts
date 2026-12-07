/** Copies text without relying on clipboard permission being granted. */
export function copyToClipboard(value: string): void {
  navigator.clipboard?.writeText(value).catch(() => {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'absolute';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  });
}
