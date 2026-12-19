import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { DecisionPreview } from '../../../shared/types/intakeDecisionPreview';
import { db } from '../../db/drizzle';
import { productRequestCanvases as canvases } from '../../db/schema';
import type { canvasOutput } from './canvasContract';

export interface CanvasScope {
  userId: string;
  requestId: string;
  evaluationId: string | null;
  revision: number;
}

export interface PrivateCanvas {
  brief: DecisionPreview;
  inputs: typeof canvasOutput._output;
  assumptions: string;
  publicQuery: string;
  web: DecisionPreview['sources'];
}

/** Only expose the rendered scenario, not raw model inputs or unused web results. */
export function canvasView({ brief, assumptions, publicQuery }: PrivateCanvas) {
  const id = createHash('sha256').update(JSON.stringify(brief)).digest('hex');
  return { ...brief, assumptions, publicQuery, id };
}

export async function readCanvas(
  scope: CanvasScope
): Promise<PrivateCanvas | null> {
  const row = await db.query.productRequestCanvases.findFirst({
    columns: { canvas: true },
    where: and(
      eq(canvases.requestId, scope.requestId),
      eq(canvases.userId, scope.userId),
      eq(canvases.evaluationKey, scope.evaluationId?.toLowerCase() ?? ''),
      eq(canvases.revision, scope.revision)
    ),
  });
  return row?.canvas ?? null;
}

export async function cacheCanvas(
  scope: CanvasScope,
  canvas: PrivateCanvas,
  initial: boolean
) {
  const { requestId, userId, evaluationId, revision } = scope;
  const insert = db.insert(canvases).values({ requestId, userId, evaluationId, revision, canvas });
  if (initial) {
    // A slow first render must never overwrite a later chat result.
    const [saved] = await insert.onConflictDoNothing().returning({ requestId: canvases.requestId });
    return saved ? canvas : readCanvas(scope);
  }
  await insert.onConflictDoUpdate({
    target: [canvases.requestId, canvases.userId, canvases.evaluationKey, canvases.revision],
    set: { canvas: sql`excluded.canvas` },
  });
  return canvas;
}
