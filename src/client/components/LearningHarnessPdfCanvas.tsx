import React, { useEffect, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2, AlertCircle } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createLocator, toViewportRects, type CssRect, type Locator } from 'pdf-cite-locate';
import styles from './LearningHarnessPage.module.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfCitationOverlay {
  id: string;
  fieldKey?: string;
  label: string;
  quote: string;
  pageNum: number;
  status: 'active' | 'confirmed' | 'attention' | 'critical';
}

interface PositionedHighlight {
  id: string;
  fieldKey?: string;
  label: string;
  status: PdfCitationOverlay['status'];
  rects: CssRect[];
}

interface PositionedTextRun {
  text: string;
  left: number;
  top: number;
  fontSize: number;
  width: number;
}

interface Props {
  fileUrl: string;
  pageNum: number;
  activeQuote?: string | null;
  pageCitations: PdfCitationOverlay[];
  onNumPagesLoaded?: (numPages: number) => void;
  onSelectField?: (fieldKey: string) => void;
  onTextSelected?: (selectedText: string) => void;
  onFallbackToText?: () => void;
}

export const LearningHarnessPdfCanvas: React.FC<Props> = ({
  fileUrl,
  pageNum,
  activeQuote,
  pageCitations,
  onNumPagesLoaded,
  onSelectField,
  onTextSelected,
  onFallbackToText,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeHighlightRef = useRef<HTMLDivElement | null>(null);

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [locator, setLocator] = useState<Locator | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(true);
  const [renderingPage, setRenderingPage] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scale, setScale] = useState<number>(1.15);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [highlights, setHighlights] = useState<PositionedHighlight[]>([]);
  const [textRuns, setTextRuns] = useState<PositionedTextRun[]>([]);
  const [matchStatus, setMatchStatus] = useState<'idle' | 'exact' | 'possible' | 'not-found'>('idle');

  // Load PDF document when URL changes
  useEffect(() => {
    let cancelled = false;
    setLoadingDoc(true);
    setLoadError(null);
    setPdfDoc(null);
    setLocator(null);

    const task = pdfjsLib.getDocument({
      url: fileUrl,
      withCredentials: true,
    });

    task.promise
      .then((doc) => {
        if (cancelled) {
          return;
        }
        setPdfDoc(doc);
        setLocator(
          createLocator(doc as unknown as Parameters<typeof createLocator>[0]),
        );
        onNumPagesLoaded?.(doc.numPages);
        setLoadingDoc(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to render PDF visually.');
        setLoadingDoc(false);
      });

    return () => {
      cancelled = true;
      void task.destroy();
    };
  }, [fileUrl, onNumPagesLoaded]);

  // Render active page + compute selectable text runs + pdf-cite-locate highlight boxes
  useEffect(() => {
    if (!pdfDoc) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > pdfDoc.numPages) {
      setLoadError(`Page ${pageNum} is not in this PDF.`);
      return;
    }

    setLoadError(null);
    setRenderingPage(true);
    setHighlights([]);
    setMatchStatus('idle');

    (async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) return;

        const viewport = page.getViewport({ scale });
        setViewportSize({ width: viewport.width, height: viewport.height });

        const canvas = canvasRef.current;
        if (canvas) {
          const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${viewport.width}px`;
          canvas.style.height = `${viewport.height}px`;

          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            renderTask = page.render({ canvasContext: ctx, viewport, canvas });
            await renderTask.promise;
          }
        }
        if (cancelled) return;

        // Build selectable transparent text layer items
        const textContent = await page.getTextContent();
        if (cancelled) return;
        const runs: PositionedTextRun[] = [];
        for (const rawItem of textContent.items) {
          if (!('str' in rawItem) || !rawItem.str.trim()) continue;
          const tx = pdfjsLib.Util.transform(viewport.transform, rawItem.transform);
          const fontSize = Math.max(8, Math.hypot(tx[2], tx[3]));
          const left = tx[4];
          const top = tx[5] - fontSize * 0.85;
          const width = Math.max(8, (rawItem.width || 0) * scale);
          runs.push({ text: rawItem.str, left, top, fontSize, width });
        }
        setTextRuns(runs);

        // Compute pdf-cite-locate bounding boxes for active quote + all citations on this page
        if (locator) {
          const overlaysToLocate: PdfCitationOverlay[] = [];
          const seenQuotes = new Set<string>();

          if (activeQuote?.trim()) {
            seenQuotes.add(activeQuote.trim().toLowerCase());
            overlaysToLocate.push({
              id: '__active_quote',
              label: 'Cited excerpt',
              quote: activeQuote.trim(),
              pageNum,
              status: 'active',
            });
          }

          for (const item of pageCitations) {
            if (item.pageNum !== pageNum) continue;
            const q = item.quote.trim();
            if (!q) continue;
            if (seenQuotes.has(q.toLowerCase())) continue;
            seenQuotes.add(q.toLowerCase());
            overlaysToLocate.push(item);
          }

          const located: PositionedHighlight[] = [];
          let activeMatch: 'exact' | 'possible' | 'not-found' = 'not-found';

          for (const overlay of overlaysToLocate) {
            try {
              const res = await locator.locate(overlay.quote, {
                pageHint: pageNum,
                pages: [pageNum],
                threshold: 0.78,
              });
              if (cancelled) return;
              if (res.found && res.page === pageNum && res.rects.length > 0) {
                const cssRects = toViewportRects(res.rects, viewport);
                if (cssRects.length > 0) {
                  located.push({
                    id: overlay.id,
                    fieldKey: overlay.fieldKey,
                    label: `${overlay.label} · ${res.method === 'exact' ? 'Exact' : 'Possible'} match`,
                    status: overlay.status,
                    rects: cssRects,
                  });
                  if (overlay.id === '__active_quote') activeMatch = res.method === 'exact' ? 'exact' : 'possible';
                }
              }
            } catch {
              // Individual quote locate failures should not break page rendering.
            }
          }

          if (!cancelled) {
            setHighlights(located);
            if (activeQuote?.trim()) {
              setMatchStatus(activeMatch);
            }
          }
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '';
          if (!msg.includes('Rendering cancelled')) {
            setLoadError(msg || 'Failed to render PDF page.');
          }
        }
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    })();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, locator, pageNum, scale, activeQuote, pageCitations]);

  function showHighlight() {
    const pane = containerRef.current;
    const box = activeHighlightRef.current;
    if (!pane || !box) return;
    const rect = box.getBoundingClientRect();
    const viewport = pane.getBoundingClientRect();
    pane.scrollTo({
      top: pane.scrollTop + rect.top - viewport.top - (pane.clientHeight - rect.height) / 2,
      left: pane.scrollLeft + rect.left - viewport.left - (pane.clientWidth - rect.width) / 2,
    });
  }

  const handleMouseUp = () => {
    if (!onTextSelected || typeof window === 'undefined') return;
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 2) {
      onTextSelected(sel);
    }
  };

  const handleFitWidth = () => {
    if (!containerRef.current || !viewportSize.width) {
      setScale(1.0);
      return;
    }
    const baseWidth = viewportSize.width / scale;
    const available = Math.max(320, containerRef.current.clientWidth - 28);
    setScale(Math.max(0.6, Math.min(2.0, Number((available / baseWidth).toFixed(2)))));
  };

  if (loadError) {
    return (
      <div className={styles.emptyState} data-testid="pdf-canvas-error">
        <AlertCircle size={18} />
        <span>Visual PDF preview unavailable ({loadError}).</span>
        {onFallbackToText && (
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={onFallbackToText}
            data-testid="pdf-canvas-fallback-text-btn"
          >
            Switch to Extracted Text View
          </button>
        )}
      </div>
    );
  }

  return (
    <div className={styles.pdfStageWrap} data-testid="learning-harness-pdf-canvas">
      <div className={styles.pdfZoomBar}>
        <div className={styles.actionGroup}>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
            aria-label="Zoom out"
            data-testid="pdf-zoom-out-btn"
          >
            <ZoomOut size={13} />
          </button>
          <span className={styles.pill} data-testid="pdf-zoom-level">
            {Math.round(scale * 100)}%
          </span>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
            aria-label="Zoom in"
            data-testid="pdf-zoom-in-btn"
          >
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={handleFitWidth}
            data-testid="pdf-zoom-fit-btn"
          >
            <Maximize2 size={13} /> Fit
          </button>
        </div>

        <div className={styles.pillRow}>
          {(matchStatus === 'exact' || matchStatus === 'possible') && (
            <button type="button" className={`${styles.pill} ${matchStatus === 'exact' ? styles.pillSuccess : styles.pillWarn}`}
              onClick={showHighlight} data-testid="pdf-citation-located-badge">
              {matchStatus === 'exact' ? 'Exact match' : 'Possible match'} · Show highlight
            </button>
          )}
          {matchStatus === 'not-found' && (
            <span className={`${styles.pill} ${styles.pillWarn}`} data-testid="pdf-citation-unmatched-badge">
              Quote not exact on this page — showing page {pageNum}
            </span>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        className={styles.pdfScrollViewport}
        onMouseUp={handleMouseUp}
        data-testid="pdf-scroll-viewport"
      >
        {loadingDoc ? (
          <div className={styles.emptyState}>Loading visual PDF document...</div>
        ) : (
          <div
            className={styles.pdfPageFrame}
            style={{
              width: viewportSize.width || '100%',
              height: viewportSize.height || 640,
            }}
          >
            <canvas ref={canvasRef} className={styles.pdfCanvas} />

            {/* Highlight Bounding-Box Layer (pdf-cite-locate) */}
            <div className={styles.pdfHighlightLayer} aria-label="Citation highlights">
              {highlights.map((hl) =>
                hl.rects.map((rect, idx) => {
                  const statusClass =
                    hl.status === 'active'
                      ? styles.pdfBoxActive
                      : hl.status === 'critical'
                      ? styles.pdfBoxCritical
                      : hl.status === 'confirmed'
                      ? styles.pdfBoxConfirmed
                      : styles.pdfBoxAttention;
                  return (
                    <div
                      key={`${hl.id}-${idx}`}
                      ref={hl.status === 'active' && idx === 0 ? activeHighlightRef : undefined}
                      className={`${styles.pdfHighlightBox} ${statusClass}`}
                      style={{
                        left: `${rect.left}px`,
                        top: `${rect.top}px`,
                        width: `${rect.width}px`,
                        height: `${rect.height}px`,
                        pointerEvents: hl.fieldKey ? 'auto' : 'none',
                      }}
                      title={hl.label}
                      onClick={() => {
                        if (hl.fieldKey) onSelectField?.(hl.fieldKey);
                      }}
                      data-testid={`pdf-highlight-${hl.id}-${idx}`}
                    />
                  );
                }),
              )}
            </div>

            {/* Selectable Transparent Text Layer for Click-to-Snip / Copy */}
            <div className={styles.pdfTextLayer} aria-label="Selectable PDF text">
              {textRuns.map((run, idx) => (
                <span
                  key={idx}
                  className={styles.pdfTextRun}
                  style={{
                    left: `${run.left}px`,
                    top: `${run.top}px`,
                    fontSize: `${run.fontSize}px`,
                    width: `${run.width}px`,
                  }}
                >
                  {run.text}
                </span>
              ))}
            </div>

            {renderingPage && (
              <div className={styles.pdfRenderingOverlay}>Rendering page {pageNum}...</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
