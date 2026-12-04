import type { HarnessCitation, HarnessSourceFileMeta, HarnessSourcePageEntry } from './types/learningHarness';

/** Match the entire quote, ignoring only letter case and differences in whitespace. */
export function quoteRange(text: string, quote?: string): [number, number] | null {
  const words = quote?.trim().split(/\s+/);
  if (!words?.[0]) return null;
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const match = new RegExp(pattern, 'iu').exec(text);
  return match ? [match.index, match.index + match[0].length] : null;
}

export function citationFile(citation: HarnessCitation, files: HarnessSourceFileMeta[]) {
  const matches = files.filter((f) =>
    (!citation.fileName || citation.fileName === f.fileName) &&
    (citation.fileIndex == null || citation.fileIndex === f.fileIndex));
  return matches.length === 1 ? matches[0] : undefined;
}

export function groundCitation(
  citation: HarnessCitation, files: HarnessSourceFileMeta[], pages: HarnessSourcePageEntry[],
): HarnessCitation {
  if (citation.sourceType !== 'uploaded-document') return citation;
  const file = citationFile(citation, files);
  const candidates = file && citation.pageNum
    ? pages.filter((p) => p.file === file.fileName && p.pageNum === citation.pageNum)
    : [];
  const quote = citation.verbatimQuote?.trim();
  return {
    ...citation,
    ...(file && { fileIndex: file.fileIndex, fileName: file.fileName }),
    matchQuality: !quote ? 'page-only'
      : candidates.length === 1 && quoteRange(candidates[0].text, quote) ? 'exact' : 'possible',
  };
}
