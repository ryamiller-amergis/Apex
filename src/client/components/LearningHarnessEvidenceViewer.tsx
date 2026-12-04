import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  MapPin,
  Search,
  Server,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  HarnessCitation,
  HarnessSourceFileMeta,
} from '../../shared/types/learningHarness';
import { citationFile, groundCitation, quoteRange } from '../../shared/learningHarnessEvidence';
import {
  harnessSourceFileUrl,
  useHarnessKnowledgeFile,
  useHarnessSourceFileHtml,
  useHarnessSourcePages,
} from '../hooks/useLearningHarness';
import {
  LearningHarnessPdfCanvas,
  type PdfCitationOverlay,
} from './LearningHarnessPdfCanvas';
import styles from './LearningHarnessPage.module.css';

export interface DocumentHotspot {
  id: string;
  fileName: string;
  pageNum: number;
  label: string;
  fieldKey?: string;
  quote?: string;
  severity: 'critical' | 'attention' | 'confirmed';
}

export interface ReferencedRepoEntry {
  repoPath: string;
  label: string;
  citationCount: number;
}

export interface ReferencedMcpEntry {
  key: string;
  serverName: string;
  toolName?: string;
  recordLabel?: string;
  quote?: string;
  fieldKey?: string;
}

interface Props {
  project: string;
  playbookRunId: string | null;
  sourceFiles: HarnessSourceFileMeta[];
  hotspots: DocumentHotspot[];
  repoReferences: ReferencedRepoEntry[];
  mcpReferences: ReferencedMcpEntry[];
  activeCitation: HarnessCitation | null;
  selectedFieldLabel?: string | null;
  onSelectField?: (fieldKey: string) => void;
  onApplySelectedTextToField?: (text: string, citation: HarnessCitation) => void;
}

type EvidenceMode = 'document' | 'repo' | 'mcp';
type DocRenderFormat = 'visual' | 'text';
type MinimapFilter = 'all' | 'critical' | 'attention';

function renderHighlightedText(text: string, quote?: string | null) {
  const range = quoteRange(text, quote ?? undefined);
  if (!range) return text;
  const [idx, end] = range;
  return (
    <>
      {text.slice(0, idx)}
      <mark className={styles.highlightMark}>{text.slice(idx, end)}</mark>
      {text.slice(end)}
    </>
  );
}

export const LearningHarnessEvidenceViewer: React.FC<Props> = ({
  project,
  playbookRunId,
  sourceFiles,
  hotspots,
  repoReferences,
  mcpReferences,
  activeCitation,
  selectedFieldLabel,
  onSelectField,
  onApplySelectedTextToField,
}) => {
  const [evidenceMode, setEvidenceMode] = useState<EvidenceMode>(
    activeCitation?.sourceType === 'repo-file'
      ? 'repo'
      : activeCitation?.sourceType === 'mcp-reference'
      ? 'mcp'
      : sourceFiles.length > 0 || playbookRunId
      ? 'document'
      : repoReferences.length > 0
      ? 'repo'
      : mcpReferences.length > 0
      ? 'mcp'
      : 'document',
  );
  const [selectedFile, setSelectedFile] = useState<string | undefined>(
    activeCitation?.sourceType === 'uploaded-document'
      ? activeCitation.fileName
      : sourceFiles[0]?.fileName,
  );
  const [pageNumber, setPageNumber] = useState<number>(activeCitation?.pageNum ?? 1);
  const [pageJumpInput, setPageJumpInput] = useState<string>(String(activeCitation?.pageNum ?? 1));
  const [pdfPageCount, setPdfPageCount] = useState<number | null>(null);
  const [docFormat, setDocFormat] = useState<DocRenderFormat>('visual');
  const [minimapFilter, setMinimapFilter] = useState<MinimapFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [selectedRepoPath, setSelectedRepoPath] = useState<string | null>(
    activeCitation?.sourceType === 'repo-file'
      ? activeCitation.repoPath ?? null
      : repoReferences[0]?.repoPath ?? null,
  );
  const [capturedSelection, setCapturedSelection] = useState<HarnessCitation | null>(null);

  const sourcePagesQuery = useHarnessSourcePages(project, playbookRunId, {
    file: selectedFile,
    page: submittedSearch ? undefined : pageNumber,
    search: submittedSearch || undefined,
  });
  const files = sourcePagesQuery.data?.files.length ? sourcePagesQuery.data.files : sourceFiles;
  const uploaded = activeCitation?.sourceType === 'uploaded-document' ? activeCitation : null;
  const citedFile = uploaded ? citationFile(uploaded, files)?.fileName : undefined;

  React.useEffect(() => {
    setCapturedSelection(null);
    if (!activeCitation) return;
    if (activeCitation.sourceType === 'repo-file') {
      setEvidenceMode('repo');
      if (activeCitation.repoPath) setSelectedRepoPath(activeCitation.repoPath);
    } else if (activeCitation.sourceType === 'mcp-reference') {
      setEvidenceMode('mcp');
    } else {
      setEvidenceMode('document');
      setSelectedFile(citedFile);
      setPageNumber(activeCitation.pageNum ?? 1);
      setPageJumpInput(String(activeCitation.pageNum ?? 1));
      setSubmittedSearch('');
    }
  }, [activeCitation, citedFile]);

  const activeFileMeta = useMemo(() => {
    if (!files.length) return null;
    return files.find((f) => f.fileName === selectedFile) ?? (!uploaded && !selectedFile ? files[0] : null);
  }, [files, selectedFile, uploaded]);

  const isPdf = Boolean(
    activeFileMeta &&
      (/\.pdf$/i.test(activeFileMeta.fileName) || activeFileMeta.mimeType === 'application/pdf'),
  );
  const isDocx = Boolean(activeFileMeta && /\.docx$/i.test(activeFileMeta.fileName));

  const docxHtmlQuery = useHarnessSourceFileHtml(
    project,
    playbookRunId,
    activeFileMeta ? activeFileMeta.fileIndex : null,
    Boolean(evidenceMode === 'document' && isDocx && docFormat === 'visual'),
  );

  const repoFileQuery = useHarnessKnowledgeFile(
    project,
    evidenceMode === 'repo' ? selectedRepoPath : null,
  );

  const totalPages = pdfPageCount ?? (activeFileMeta?.totalPages || 1);
  const pages = sourcePagesQuery.data?.pages ?? [];
  const activePage = pages.find((p) => p.file === activeFileMeta?.fileName && p.pageNum === pageNumber);
  const viewingCitation = Boolean(evidenceMode === 'document' && citedFile && citedFile === activeFileMeta?.fileName &&
    uploaded?.pageNum === pageNumber && !submittedSearch);
  const activeQuote = viewingCitation ? uploaded?.verbatimQuote : undefined;
  const quality = uploaded && viewingCitation ? groundCitation(uploaded, files, pages).matchQuality : undefined;
  React.useEffect(() => { setPdfPageCount(null); }, [activeFileMeta?.fileIndex]);
  React.useEffect(() => { setCapturedSelection(null); }, [selectedFieldLabel, evidenceMode, selectedFile, selectedRepoPath, pageNumber, submittedSearch]);

  // Group hotspots by page for the active file so the minimap gives instant full-doc X-ray vision
  const fileHotspots = useMemo(() => {
    const fileName = activeFileMeta?.fileName;
    const relevant = fileName
      ? hotspots.filter((h) => h.fileName === fileName || (!h.fileName && files.length === 1))
      : [];
    return relevant.filter((h) => {
      if (minimapFilter === 'all') return true;
      return h.severity === minimapFilter;
    });
  }, [hotspots, activeFileMeta?.fileName, files.length, minimapFilter]);

  const uniquePageMarkers = useMemo(() => {
    const byPage = new Map<
      number,
      { pageNum: number; severity: DocumentHotspot['severity']; items: DocumentHotspot[] }
    >();
    const rank = { critical: 3, attention: 2, confirmed: 1 };
    for (const h of fileHotspots) {
      const existing = byPage.get(h.pageNum);
      if (!existing) {
        byPage.set(h.pageNum, { pageNum: h.pageNum, severity: h.severity, items: [h] });
      } else {
        existing.items.push(h);
        if (rank[h.severity] > rank[existing.severity]) {
          existing.severity = h.severity;
        }
      }
    }
    return [...byPage.values()].sort((a, b) => a.pageNum - b.pageNum);
  }, [fileHotspots]);

  const pagePdfOverlays = useMemo<PdfCitationOverlay[]>(() => {
    return fileHotspots
      .filter((h) => h.pageNum === pageNumber && h.quote)
      .map((h) => ({
        id: h.id,
        fieldKey: h.fieldKey,
        label: h.label,
        quote: h.quote!,
        pageNum: h.pageNum,
        status: h.severity,
      }));
  }, [fileHotspots, pageNumber]);

  const goToPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPages || 9999, nextPage));
    setPageNumber(clamped);
    setPageJumpInput(String(clamped));
    setSubmittedSearch('');
  };

  const captureText = (text: string, citation: HarnessCitation) => {
    setCapturedSelection({ ...citation, verbatimQuote: text });
  };
  const uploadedLocation = (page?: number): HarnessCitation => ({
    sourceType: 'uploaded-document', fileIndex: activeFileMeta?.fileIndex, fileName: activeFileMeta?.fileName,
    pageNum: page,
  });
  const handleTextCaptureFromDom = (event: React.MouseEvent, citation: HarnessCitation) => {
    if (typeof window === 'undefined') return;
    const selection = window.getSelection();
    const text = selection?.toString().trim();
    if (text && text.length >= 2 && selection && event.currentTarget.contains(selection.anchorNode) &&
      event.currentTarget.contains(selection.focusNode)) {
      captureText(text, citation);
    }
  };

  const applyCapturedSelection = () => {
    if (!capturedSelection?.verbatimQuote || !onApplySelectedTextToField) return;
    onApplySelectedTextToField(capturedSelection.verbatimQuote, capturedSelection);
    setCapturedSelection(null);
  };

  return (
    <div className={styles.evidencePaneFull} data-testid="review-evidence-pane">
      {/* 1. Multi-Source Reference Switcher Strip */}
      <div className={styles.referenceSwitcherBar} data-testid="evidence-reference-switcher">
        <div className={styles.pillRow}>
          {files.map((f) => {
            const citeCount = hotspots.filter((h) => h.fileName === f.fileName).length;
            const active = evidenceMode === 'document' && activeFileMeta?.fileName === f.fileName;
            return (
              <button
                key={f.fileName}
                type="button"
                className={`${styles.sourceTab} ${active ? styles.sourceTabActive : ''}`}
                onClick={() => {
                  setEvidenceMode('document');
                  setSelectedFile(f.fileName);
                  setPageNumber(1);
                  setPageJumpInput('1');
                  setSubmittedSearch('');
                }}
                data-testid={`evidence-source-file-${f.fileIndex}`}
              >
                <FileText size={13} />
                <span>{f.fileName}</span>
                <span className={styles.tabBadge}>
                  {f.totalPages}p{citeCount > 0 ? ` · ${citeCount}` : ''}
                </span>
              </button>
            );
          })}

          {repoReferences.length > 0 && (
            <button
              type="button"
              className={`${styles.sourceTab} ${evidenceMode === 'repo' ? styles.sourceTabActive : ''}`}
              onClick={() => {
                setEvidenceMode('repo');
                if (!selectedRepoPath && repoReferences[0]) {
                  setSelectedRepoPath(repoReferences[0].repoPath);
                }
              }}
              data-testid="evidence-source-repo-tab"
            >
              <BookOpen size={13} />
              <span>Repo Rules &amp; Docs</span>
              <span className={styles.tabBadge}>{repoReferences.length}</span>
            </button>
          )}

          {mcpReferences.length > 0 && (
            <button
              type="button"
              className={`${styles.sourceTab} ${evidenceMode === 'mcp' ? styles.sourceTabActive : ''}`}
              onClick={() => setEvidenceMode('mcp')}
              data-testid="evidence-source-mcp-tab"
            >
              <Server size={13} />
              <span>MCP References</span>
              <span className={styles.tabBadge}>{mcpReferences.length}</span>
            </button>
          )}
        </div>

        {evidenceMode === 'document' && playbookRunId && activeFileMeta && (
          <div className={styles.actionGroup}>
            {(isPdf || isDocx) && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setDocFormat((prev) => (prev === 'visual' ? 'text' : 'visual'))}
                data-testid="evidence-toggle-format-btn"
              >
                {docFormat === 'visual' ? (
                  <>
                    <FileCode2 size={13} /> Text
                  </>
                ) : (
                  <>
                    <Eye size={13} /> Visual
                  </>
                )}
              </button>
            )}
            <a
              href={harnessSourceFileUrl(project, playbookRunId, activeFileMeta.fileIndex)}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.downloadLink}
              data-testid="review-open-original-file-link"
            >
              {/* data-testid-exempt — icon inside data-testid anchor */}
              Open original <ExternalLink size={12} />
            </a>
          </div>
        )}
      </div>

      {/* 2. Floating Click-to-Snip Bar when reviewer highlights source text */}
      {capturedSelection && onApplySelectedTextToField && (
        <div className={styles.selectionCaptureBar} data-testid="evidence-selection-capture-bar">
          <div className={styles.selectionPreview}>
            <Sparkles size={13} />
            <span>
              Selected: “{capturedSelection.verbatimQuote?.slice(0, 90)}
              {(capturedSelection.verbatimQuote?.length ?? 0) > 90 ? '…' : ''}”
            </span>
          </div>
          <div className={styles.actionGroup}>
            <button
              type="button"
              className={styles.primaryBtn}
              onClick={applyCapturedSelection}
              data-testid="evidence-apply-selection-btn"
            >
              Fill {selectedFieldLabel ? `“${selectedFieldLabel}”` : 'active field'}
            </button>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={() => setCapturedSelection(null)}
              aria-label="Dismiss selection"
              data-testid="evidence-dismiss-selection-btn"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 3. Active Citation Callout */}
      {uploaded && evidenceMode === 'document' && !citedFile && (
        <div className={styles.quoteBox}>The cited document could not be identified.</div>
      )}
      {uploaded && evidenceMode === 'document' && citedFile && !uploaded.pageNum && (
        <div className={styles.quoteBox}>No source page was cited.</div>
      )}
      {viewingCitation && quality === 'page-only' && (
        <div className={styles.quoteBox}>Page reference only · No excerpt was supplied.</div>
      )}
      {(activeQuote || (activeCitation?.sourceType === 'repo-file' && evidenceMode === 'repo' && activeCitation.repoPath === selectedRepoPath && activeCitation.verbatimQuote)
        || (activeCitation?.sourceType === 'mcp-reference' && evidenceMode === 'mcp' && activeCitation.verbatimQuote)) && (
        <div className={styles.quoteBox} data-testid="review-active-quote">
          <strong>{uploaded ? (quality === 'exact' ? 'Exact text match:' : 'Possible match · unverified excerpt:') : 'Cited excerpt:'}</strong> “{activeCitation?.verbatimQuote}”
        </div>
      )}

      {/* 4A. REPOSITORY FILE INSPECTOR */}
      {evidenceMode === 'repo' && (
        <div className={styles.section} data-testid="review-repo-file-preview">
          <div className={styles.chipRow}>
            {repoReferences.map((ref) => (
              <button
                key={ref.repoPath}
                type="button"
                className={`${styles.reasonChip} ${selectedRepoPath === ref.repoPath ? styles.reasonChipActive : ''}`}
                onClick={() => setSelectedRepoPath(ref.repoPath)}
                data-testid={`evidence-repo-file-${ref.repoPath}`}
              >
                <BookOpen size={11} /> {ref.repoPath}
              </button>
            ))}
          </div>

          <div
            className={styles.markdownDocSurface}
            onMouseUp={(e) => selectedRepoPath && handleTextCaptureFromDom(e, { sourceType: 'repo-file', repoPath: selectedRepoPath })}
          >
            {repoFileQuery.isLoading ? (
              <div className={styles.emptyState}>Loading repository file...</div>
            ) : repoFileQuery.data?.binary ? (
              <div className={styles.emptyState}>Binary asset: {repoFileQuery.data.path}</div>
            ) : selectedRepoPath && /\.(md|mdc)$/i.test(selectedRepoPath) ? (
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {repoFileQuery.data?.content || 'Empty file.'}
              </ReactMarkdown>
            ) : (
              <pre className={styles.sourcePageText}>
                {repoFileQuery.data?.content || 'Select a repository file above to inspect.'}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* 4B. MCP REFERENCE INSPECTOR */}
      {evidenceMode === 'mcp' && (
        <div className={styles.section} data-testid="review-mcp-preview">
          {mcpReferences.length === 0 ? (
            <div className={styles.emptyState}>No MCP server lookups were cited in this review.</div>
          ) : (
            mcpReferences.map((ref) => (
              <div
                key={ref.key}
                className={styles.fieldCard}
                onClick={() => ref.fieldKey && onSelectField?.(ref.fieldKey)}
                data-testid={`evidence-mcp-card-${ref.key}`}
              >
                <div className={styles.pillRow}>
                  <span className={`${styles.pill} ${styles.pillSuccess}`}>
                    <Server size={12} /> {ref.serverName}
                  </span>
                  {ref.toolName && <span className={styles.pill}>Tool: {ref.toolName}</span>}
                  {ref.recordLabel && <span className={styles.pill}>{ref.recordLabel}</span>}
                </div>
                <div className={styles.sourcePageText} onMouseUp={(e) => handleTextCaptureFromDom(e, {
                  sourceType: 'mcp-reference', mcpServerName: ref.serverName, toolName: ref.toolName, recordLabel: ref.recordLabel,
                })}>
                  {ref.quote || 'No excerpt supplied.'}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 4C. UPLOADED DOCUMENT FULL-PICTURE VIEWER */}
      {evidenceMode === 'document' && (
        <>
          {!playbookRunId && files.length === 0 ? (
            <div className={styles.emptyState}>
              No uploaded documents on this session. Switch to Repo Rules or MCP References above.
            </div>
          ) : (
            <>
              {/* Full-Document Citation Minimap / Hotspot Rail */}
              {hotspots.length > 0 && (
                <div className={styles.minimapBar} data-testid="evidence-citation-minimap">
                  <div className={styles.minimapHeader}>
                    <span className={styles.fieldGroupLabel}>
                      <MapPin size={13} /> Document Map ({uniquePageMarkers.length} cited page
                      {uniquePageMarkers.length === 1 ? '' : 's'} across {totalPages}p)
                    </span>
                    <div className={styles.chipRow}>
                      {(['all', 'critical', 'attention'] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          className={`${styles.reasonChip} ${minimapFilter === f ? styles.reasonChipActive : ''}`}
                          onClick={() => setMinimapFilter(f)}
                          data-testid={`minimap-filter-${f}`}
                        >
                          {f === 'all' ? 'All cites' : f === 'critical' ? 'Red flags' : 'Needs verify'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className={styles.minimapRail}>
                    {uniquePageMarkers.map((marker) => {
                      const isCurrent = marker.pageNum === pageNumber;
                      const dotClass =
                        marker.severity === 'critical'
                          ? styles.dotCritical
                          : marker.severity === 'confirmed'
                          ? styles.dotConfirmed
                          : styles.dotAttention;
                      return (
                        <button
                          key={marker.pageNum}
                          type="button"
                          className={`${styles.minimapPill} ${isCurrent ? styles.minimapPillActive : ''}`}
                          title={marker.items.map((i) => i.label).join(', ')}
                          onClick={() => {
                            goToPage(marker.pageNum);
                            if (marker.items[0]?.fieldKey) {
                              onSelectField?.(marker.items[0].fieldKey);
                            }
                          }}
                          data-testid={`minimap-page-${marker.pageNum}`}
                        >
                          <span className={`${styles.statusDot} ${dotClass}`} />
                          p.{marker.pageNum}
                          {marker.items.length > 1 && (
                            <span className={styles.fieldGroupHint}>×{marker.items.length}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Search + Page Jump Controls */}
              <div className={styles.docControlsBar}>
                <div className={styles.actionGroup}>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={pageNumber <= 1}
                    onClick={() => goToPage(pageNumber - 1)}
                    data-testid="review-prev-page-btn"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <form
                    className={styles.pageJumpForm}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const parsed = Number.parseInt(pageJumpInput, 10);
                      if (Number.isFinite(parsed)) goToPage(parsed);
                    }}
                    data-testid="review-page-jump-form"
                  >
                    <span className={styles.fieldGroupHint}>Page</span>
                    <input
                      className={styles.pageJumpInput}
                      value={pageJumpInput}
                      onChange={(e) => setPageJumpInput(e.target.value)}
                      aria-label="Jump to page number"
                      data-testid="review-page-jump-input"
                    />
                    <span className={styles.fieldGroupHint} data-testid="review-page-indicator">
                      / {totalPages}
                    </span>
                  </form>
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    disabled={pageNumber >= totalPages}
                    onClick={() => goToPage(pageNumber + 1)}
                    data-testid="review-next-page-btn"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>

                <div className={styles.searchBoxGroup}>
                  <input
                    className={styles.input}
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        setSubmittedSearch(searchInput);
                      }
                    }}
                    placeholder={`Search all ${totalPages} pages...`}
                    data-testid="review-source-search-input"
                  />
                  <button
                    type="button"
                    className={styles.secondaryBtn}
                    onClick={() => setSubmittedSearch(searchInput)}
                    data-testid="review-source-search-btn"
                  >
                    <Search size={13} />
                  </button>
                </div>
              </div>

              {/* Search Results Overlay OR Visual PDF / Formatted DOCX / Extracted Text */}
              {submittedSearch ? (
                <div className={styles.section}>
                  <div className={styles.sectionHeader}>
                    <span className={styles.fieldGroupHint}>
                      {sourcePagesQuery.data?.pages.length ?? 0} matching page(s) for “{submittedSearch}”
                    </span>
                    <button
                      type="button"
                      className={styles.secondaryBtn}
                      onClick={() => {
                        setSubmittedSearch('');
                        setSearchInput('');
                      }}
                      data-testid="review-clear-search-btn"
                    >
                      Back to Page {pageNumber}
                    </button>
                  </div>
                  {(sourcePagesQuery.data?.pages ?? []).map((p) => (
                    <div key={`${p.file}-${p.pageNum}`} className={styles.fieldCard}>
                      <div className={styles.fieldTop}>
                        <strong>
                          {p.file} · Page {p.pageNum}
                        </strong>
                        <button
                          type="button"
                          className={styles.citationBtn}
                          onClick={() => {
                            setSelectedFile(p.file);
                            goToPage(p.pageNum);
                          }}
                          data-testid={`review-jump-page-${p.pageNum}`}
                        >
                          Open visual page
                        </button>
                      </div>
                      <div
                        className={styles.sourcePageText}
                        onMouseUp={(e) => handleTextCaptureFromDom(e, { sourceType: 'uploaded-document', fileName: p.file, pageNum: p.pageNum })}
                      >
                        {renderHighlightedText(p.text.slice(0, 900), submittedSearch)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : isPdf && docFormat === 'visual' && playbookRunId && activeFileMeta ? (
                <LearningHarnessPdfCanvas
                  key={activeFileMeta.fileIndex}
                  fileUrl={harnessSourceFileUrl(project, playbookRunId, activeFileMeta.fileIndex)}
                  pageNum={pageNumber}
                  activeQuote={activeQuote}
                  pageCitations={pagePdfOverlays}
                  onNumPagesLoaded={setPdfPageCount}
                  onSelectField={onSelectField}
                  onTextSelected={(text) => captureText(text, uploadedLocation(pageNumber))}
                  onFallbackToText={() => setDocFormat('text')}
                />
              ) : isDocx && docFormat === 'visual' ? (
                <div
                  className={styles.markdownDocSurface}
                  onMouseUp={(e) => handleTextCaptureFromDom(e, uploadedLocation())}
                  data-testid="review-docx-html-preview"
                >
                  {docxHtmlQuery.isLoading ? (
                    <div className={styles.emptyState}>Rendering formatted Word document...</div>
                  ) : docxHtmlQuery.data?.html ? (
                    <div
                      className={styles.docxHtmlContent}
                      dangerouslySetInnerHTML={{ __html: docxHtmlQuery.data.html }}
                    />
                  ) : (
                    <div className={styles.emptyState}>
                      Could not render formatted Word preview — switch to Text view above.
                    </div>
                  )}
                </div>
              ) : sourcePagesQuery.isLoading ? (
                <div className={styles.emptyState}>Loading extracted source pages...</div>
              ) : activePage ? (
                <div
                  className={styles.sourcePageText}
                  onMouseUp={(e) => handleTextCaptureFromDom(e, uploadedLocation(pageNumber))}
                  data-testid="review-source-page-text"
                >
                  {renderHighlightedText(activePage.text, activeQuote)}
                </div>
              ) : (
                <div className={styles.emptyState}>
                  No ingested document pages found for this run yet.
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};
