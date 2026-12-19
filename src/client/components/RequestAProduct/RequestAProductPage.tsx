import React, { useEffect, useState } from 'react';
import {
  useCreateProductRequestDraft,
  useProductRequestList,
} from '../../hooks/useProductRequests';
import { RequestForm } from './RequestForm';
import { RequestStatusView } from './RequestStatusView';
import { STATUS_LABELS } from './labels';
import styles from './RequestAProduct.module.css';

interface RequestAProductPageProps {
  /** A submitted request to open, for example from a notification link. */
  openRequestId?: string | null;
  /** Called when the requester opens or closes a submitted request, so the URL can follow. */
  onOpenRequest?: (id: string | null) => void;
  /** A draft to open in the form. */
  openDraftId?: string | null;
  /** Called when the requester opens or closes a draft, so the URL can follow. */
  onOpenDraft?: (id: string | null) => void;
  /** Shown only to Platform Admins. */
  onOpenAdminQueue?: () => void;
}

/**
 * Request a Product entry page (INT-01). Needs no project selection.
 * Shows the requester's own requests and status only.
 */
export const RequestAProductPage: React.FC<RequestAProductPageProps> = ({
  openRequestId = null,
  onOpenRequest,
  openDraftId = null,
  onOpenDraft,
  onOpenAdminQueue,
}) => {
  const [activeId, setActiveId] = useState<string | null>(openDraftId);
  const [viewId, setViewId] = useState<string | null>(openRequestId);
  const list = useProductRequestList();
  const createDraft = useCreateProductRequestDraft();

  useEffect(() => {
    setViewId(openRequestId);
  }, [openRequestId]);

  useEffect(() => {
    setActiveId(openDraftId);
  }, [openDraftId]);

  const openView = (id: string | null) => {
    setViewId(id);
    onOpenRequest?.(id);
  };

  const openDraft = (id: string | null) => {
    setActiveId(id);
    onOpenDraft?.(id);
  };

  // mutateAsync still resolves if the app shell remounts this page while the draft is created;
  // a per-call onSuccess would be dropped, and the new draft would never open.
  const startNewRequest = async () => {
    try {
      const draft = await createDraft.mutateAsync();
      openDraft(draft.id);
    } catch {
      // createDraft.isError shows the alert below.
    }
  };

  if (activeId) {
    return (
      <main className={styles.page} data-testid="request-a-product-page">
        <RequestForm requestId={activeId} onBack={() => openDraft(null)} data-testid="product-request-form" />
      </main>
    );
  }

  if (viewId) {
    return (
      <main className={styles.page} data-testid="request-a-product-page">
        <RequestStatusView requestId={viewId} onBack={() => openView(null)} />
      </main>
    );
  }

  return (
    <main className={styles.page} data-testid="request-a-product-page">
      <header className={styles.pageHeader}>
        <h1 className={styles.title}>Request a product</h1>
        <p className={styles.hint}>
          Tell us what you want to build. You do not need to select a project. The Apex team will review your request.
        </p>
        <div className={styles.actions}>
          {onOpenAdminQueue && (
            <button type="button" className={styles.ghostButton} onClick={onOpenAdminQueue} data-testid="open-product-request-queue">
              Review submitted requests
            </button>
          )}
          <button
            type="button"
            className={styles.primaryButton}
            onClick={startNewRequest}
            disabled={createDraft.isPending}
            data-testid="start-product-request"
          >
            Start a new request
          </button>
        </div>
        {createDraft.isError && (
          <p role="alert" className={styles.error}>The request could not be started. Try again.</p>
        )}
      </header>

      <section aria-labelledby="my-product-requests-heading" className={styles.panel}>
        <h2 id="my-product-requests-heading" className={styles.heading}>My requests</h2>
        {list.isPending && <p role="status" className={styles.hint}>Loading…</p>}
        {list.isError && <p role="alert" className={styles.error}>Your requests could not be loaded.</p>}
        {list.data && list.data.length === 0 && <p className={styles.hint}>You have no requests yet.</p>}
        {list.data && list.data.length > 0 && (
          <ul className={styles.requestList} data-testid="my-product-requests">
            {list.data.map((item) => (
              <li key={item.id} className={styles.requestItem} data-testid="my-product-request-item">
                <span className={styles.requestTitle}>{item.title || 'Untitled draft'}</span>
                <span className={styles.statusBadge} data-testid="my-product-request-status">
                  {STATUS_LABELS[item.status]}
                </span>
                {item.status === 'draft' ? (
                  <button
                    type="button"
                    className={styles.ghostButton}
                    onClick={() => openDraft(item.id)}
                    data-testid="continue-product-request-draft"
                  >
                    Continue draft
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.ghostButton}
                    onClick={() => openView(item.id)}
                    aria-label={`View ${item.title || 'request'}`}
                    data-testid="view-product-request"
                  >
                    View
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
};

export default RequestAProductPage;
