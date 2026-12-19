import React from 'react';
import type { ScreenshotView } from '../../hooks/useProductRequestAdmin';
import styles from './ScreenshotStrip.module.css';

interface ScreenshotStripProps {
  requestId: string;
  screenshots: ScreenshotView[];
}

/** Admin-only list of Ask Apex screenshots. Descriptions are model text, not requester input. */
export const ScreenshotStrip: React.FC<ScreenshotStripProps> = ({ requestId, screenshots }) => {
  if (screenshots.length === 0) return null;
  return (
    <details className={styles.strip} data-testid="ai-screenshots">
      <summary>Screenshots for Ask Apex ({screenshots.length})</summary>
      <ul className={styles.list}>
        {screenshots.map((shot) => (
          <li key={shot.id} className={styles.item}>
            <img
              className={styles.thumb}
              src={`/api/product-requests/admin/${requestId}/screenshots/${shot.id}`}
              alt={shot.fileName}
              loading="lazy"
            />
            <div>
              <strong>{shot.fileName}</strong>
              <p>{shot.description}</p>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
};
