import { fireEvent, render, screen } from '@testing-library/react';
import { LearningHarnessPdfCanvas } from '../LearningHarnessPdfCanvas';

const mockLocate = jest.fn();
jest.mock('pdf-cite-locate', () => ({
  createLocator: () => ({ locate: mockLocate }),
  toViewportRects: () => [{ left: 10, top: 100, width: 10, height: 10 }],
}), { virtual: true });
jest.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => '', { virtual: true });
jest.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy: () => undefined,
    promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
      getViewport: () => ({ width: 100, height: 900 }),
      getTextContent: () => Promise.resolve({ items: [] }),
    }) }),
  }),
}), { virtual: true });

it.each([['fuzzy', 'Possible'], ['exact', 'Exact']])('reports %s locator results and only scrolls on request', async (method, label) => {
  const context = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const outerScroll = HTMLElement.prototype.scrollIntoView;
  const moveOuter = jest.fn();
  HTMLElement.prototype.scrollIntoView = moveOuter;
  try {
    mockLocate.mockResolvedValue({ found: true, page: 1, rects: [{}], method });
    render(<LearningHarnessPdfCanvas fileUrl="/one" pageNum={1} activeQuote="Handoff confirmed" pageCitations={[]} />);
    const pane = screen.getByTestId('pdf-scroll-viewport');
    pane.scrollTo = jest.fn();
    expect(await screen.findByTestId('pdf-citation-located-badge')).toHaveTextContent(`${label} match`);
    fireEvent.click(screen.getByTestId('pdf-zoom-in-btn'));
    const inspect = await screen.findByTestId('pdf-citation-located-badge');
    expect(pane.scrollTo).not.toHaveBeenCalled();
    expect(moveOuter).not.toHaveBeenCalled();
    fireEvent.click(inspect);
    expect(pane.scrollTo).toHaveBeenCalledTimes(1);
    expect(moveOuter).not.toHaveBeenCalled();
  } finally {
    context.mockRestore();
    HTMLElement.prototype.scrollIntoView = outerScroll;
  }
});
