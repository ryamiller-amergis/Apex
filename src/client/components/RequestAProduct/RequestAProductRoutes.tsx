import React from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ProductRequestQueuePage } from './ProductRequestQueuePage';
import { ProposalReviewPage } from './ProposalReviewPage';
import { RequestAProductPage } from './RequestAProductPage';
import styles from './RequestAProduct.module.css';

const BASE = '/request-a-product';
const ADMIN = `${BASE}/admin`;

interface RequestAProductRoutesProps {
  isSuperAdmin: boolean;
  backPath: string;
  backLabel: string;
  header: React.ReactNode;
}

export function RequestAProductRoutes({ isSuperAdmin, backPath, backLabel, header }: RequestAProductRoutesProps) {
  return (
    <div className={styles.standalone} data-testid="product-request-standalone">
      {header}
      <div className={styles.standaloneBreadcrumb}>
        <Link className={styles.backLink} to={backPath} data-testid="product-request-back-link">{backLabel}</Link>
      </div>
      <ProductRequestContent isSuperAdmin={isSuperAdmin} />
    </div>
  );
}

/**
 * Routes under /request-a-product. Admin pages need a Platform Admin; the server enforces the
 * same check on every admin API call, so hiding them here is only for navigation.
 */
function ProductRequestContent({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const adminPath = location.pathname === ADMIN || location.pathname.startsWith(`${ADMIN}/`);

  if (adminPath) {
    if (!isSuperAdmin) {
      return (
        <main className={styles.page} data-testid="product-request-admin-denied">
          <p role="alert" className={styles.error}>Only Platform Admins can review product requests.</p>
        </main>
      );
    }
    const requestId = location.pathname.slice(ADMIN.length + 1).split('/')[0] || null;
    return (
      <main className={styles.page} data-testid="product-request-admin">
        {requestId ? (
          <ProposalReviewPage key={requestId} requestId={requestId} onBack={() => navigate(ADMIN)} />
        ) : (
          <ProductRequestQueuePage onOpen={(id) => navigate(`${ADMIN}/${id}`)} onBack={() => navigate(BASE)} />
        )}
      </main>
    );
  }

  const params = new URLSearchParams(location.search);
  return (
    <RequestAProductPage
      openRequestId={params.get('request')}
      onOpenRequest={(id) => navigate(id ? `${BASE}?request=${encodeURIComponent(id)}` : BASE)}
      openDraftId={params.get('draft')}
      onOpenDraft={(id) => navigate(id ? `${BASE}?draft=${encodeURIComponent(id)}` : BASE)}
      onOpenAdminQueue={isSuperAdmin ? () => navigate(ADMIN) : undefined}
    />
  );
}

export default RequestAProductRoutes;
