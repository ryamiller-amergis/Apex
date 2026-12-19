import React, { useMemo, useState } from 'react';
import { DataGridFilterPills, DataGridToolbar } from '../DataGridToolbar';
import gridStyles from '../DataGrid.module.css';
import { useProductRequestQueue, type QueueItem } from '../../hooks/useProductRequestAdmin';
import { ADMIN_STATUS_LABELS, EVALUATION_STATUS_LABELS, formatDate } from './labels';

type QueueFilter = 'open' | 'accepted' | 'closed' | 'all';

const FILTERS = [
  { label: 'Needs action', value: 'open' },
  { label: 'Accepted', value: 'accepted' },
  { label: 'Declined', value: 'closed' },
  { label: 'All', value: 'all' },
] as const;

function matchesFilter(item: QueueItem, filter: QueueFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'accepted') return item.status === 'accepted';
  if (filter === 'closed') return item.status === 'declined';
  return item.status !== 'accepted' && item.status !== 'declined';
}

/** Platform Admin queue of submitted requests. Unsubmitted drafts never appear here (INT-01). */
export const ProductRequestQueuePage: React.FC<{ onOpen: (id: string) => void; onBack: () => void }> = ({ onOpen, onBack }) => {
  const queue = useProductRequestQueue();
  const [filter, setFilter] = useState<QueueFilter>('open');
  const [search, setSearch] = useState('');

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (queue.data ?? [])
      .filter((item) => matchesFilter(item, filter))
      .filter((item) => !needle || [item.title, item.requesterName, item.department].some((v) => v.toLowerCase().includes(needle)));
  }, [queue.data, filter, search]);

  return (
    <section className={gridStyles.section} data-testid="product-request-queue">
      <div className={gridStyles.header}>
        <div>
          <h1 className={gridStyles.title}>Product requests</h1>
          <p className={gridStyles.hint}>Submitted requests waiting for evaluation, a proposal, or a project.</p>
        </div>
        <div className={gridStyles.headerActions}>
          <button type="button" className={`${gridStyles.button} ${gridStyles.buttonGhost}`} onClick={onBack} data-testid="queue-back">
            My requests
          </button>
        </div>
      </div>

      <DataGridToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search title, requester, or department"
        searchTestId="product-request-queue-search"
      >
        <DataGridFilterPills
          options={FILTERS}
          value={filter}
          onChange={setFilter}
          testIdPrefix="product-request-queue-filter"
          data-testid="product-request-queue-filters"
          aria-label="Filter requests"
        />
      </DataGridToolbar>

      {queue.isPending && <p role="status" className={gridStyles.loading}>Loading requests…</p>}
      {queue.isError && <p role="alert" className={gridStyles.error}>The queue could not be loaded.</p>}
      {queue.data && rows.length === 0 && (
        <p className={gridStyles.empty}>{queue.data.length === 0 ? 'No requests have been submitted yet.' : 'No requests match this filter or search.'}</p>
      )}
      {rows.length > 0 && (
        <div className={gridStyles.tableWrap}>
          <table className={gridStyles.table} data-testid="product-request-queue-table">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Requester</th>
                <th scope="col">Department</th>
                <th scope="col">Status</th>
                <th scope="col">Evaluation</th>
                <th scope="col">Submitted</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} data-testid="product-request-queue-row">
                  <td>{item.title}</td>
                  <td>{item.requesterName}</td>
                  <td>{item.department}</td>
                  <td data-testid="product-request-queue-status">{ADMIN_STATUS_LABELS[item.status]}</td>
                  <td>{item.evaluationStatus ? EVALUATION_STATUS_LABELS[item.evaluationStatus] ?? item.evaluationStatus : '—'}</td>
                  <td>{formatDate(item.submittedAt)}</td>
                  <td>
                    <div className={gridStyles.rowActions}>
                      <button
                        type="button"
                        className={`${gridStyles.button} ${gridStyles.buttonGhost}`}
                        onClick={() => onOpen(item.id)}
                        aria-label={`Review ${item.title}`}
                        data-testid="product-request-queue-open"
                      >
                        Review
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
