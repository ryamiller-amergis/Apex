import { fireEvent, render, screen } from '@testing-library/react';
import { LearningHarnessEvidenceViewer } from '../LearningHarnessEvidenceViewer';
import type { HarnessCitation } from '../../../shared/types/learningHarness';

jest.mock('react-markdown', () => () => null);
jest.mock('remark-gfm', () => () => null);
jest.mock('../LearningHarnessPdfCanvas', () => ({ LearningHarnessPdfCanvas: () => null }));
const mockFiles = ['one.txt', 'two.txt'].map((fileName, fileIndex) => ({
  fileName, fileIndex, totalPages: 2, mimeType: 'text/plain',
}));
jest.mock('../../hooks/useLearningHarness', () => ({
  useHarnessSourcePages: () => ({ data: { files: mockFiles, pages: [
    { file: 'one.txt', pageNum: 1, text: 'Wrong document' },
    { file: 'two.txt', pageNum: 1, text: 'Verified\n excerpt here' },
    { file: 'two.txt', pageNum: 2, text: 'Wrong document' },
  ] } }),
  useHarnessSourceFileHtml: () => ({}), useHarnessKnowledgeFile: () => ({}), harnessSourceFileUrl: () => '/original',
}));

function viewer(activeCitation: HarnessCitation | null) {
  return <LearningHarnessEvidenceViewer project="test" playbookRunId="run" sourceFiles={mockFiles}
    hotspots={[]} repoReferences={[]} mcpReferences={[]} activeCitation={activeCitation} />;
}

it('verifies a legacy quote on its cited file and page and clears it on uncited selection', () => {
  const cit: HarnessCitation = { sourceType: 'uploaded-document', fileIndex: 1, pageNum: 1, verbatimQuote: 'Verified excerpt' };
  const view = render(viewer(cit));
  expect(screen.getByTestId('review-active-quote')).toHaveTextContent('Exact text match');
  expect(screen.getByTestId('review-source-page-text').querySelector('mark')).toHaveTextContent('Verified excerpt');
  fireEvent.click(screen.getByTestId('review-next-page-btn'));
  expect(screen.queryByTestId('review-active-quote')).toBeNull();
  view.rerender(viewer({ ...cit, verbatimQuote: 'Wrong document' }));
  expect(screen.getByTestId('review-active-quote')).toHaveTextContent('unverified');
  expect(screen.getByTestId('review-source-page-text').querySelector('mark')).toBeNull();
  view.rerender(viewer(null));
  expect(screen.queryByTestId('review-active-quote')).toBeNull();
});

it('does not open an arbitrary file when page numbers are ambiguous', () => {
  render(viewer({ sourceType: 'uploaded-document', pageNum: 1, verbatimQuote: 'Wrong document' }));
  expect(screen.getByText('The cited document could not be identified.')).toBeVisible();
  expect(screen.queryByTestId('review-source-page-text')).toBeNull();
  expect(screen.queryByTestId('review-open-original-file-link')).toBeNull();
});
