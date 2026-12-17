/**
 * Session-free internal ingest for the background AI runner (FEAT-004).
 *
 * Mount without ensureAuthenticated. Runner identity is enforced here and
 * project/run scope plus dispatch fencing are enforced by aiRunIngestService.
 */
import { Router } from 'express';
import { and, eq } from 'drizzle-orm';
import { requireAiRunnerAuth } from '../middleware/aiRunnerAuth';
import { db } from '../db/drizzle';
import { agentRuns, aiRunAttempts } from '../db/schema';
import {
  AiRunIngestError,
  getBootstrap,
  ingest,
} from '../services/aiRunIngestService';
import {
  InteractiveToolProxyTokenError,
  verifyInteractiveToolProxyToken,
} from '../services/interactiveToolProxyToken';
import {
  InteractiveToolProxyError,
  invokeInteractiveToolProxy,
  postLocalMcp,
} from '../services/interactiveToolProxyService';
import {
  isDurableInteractiveTurnSpecification,
  type FrozenInteractiveMcpDescriptor,
} from '../../shared/types/durableInteractiveTurn';
import { handleBrainstormArtifactMcp } from '../services/brainstormArtifactMcp';
import { withDurableChatAdoWriteGrant } from '../services/chatAdoWriteAuth';

const router = Router();

function handleServiceError(
  error: unknown,
  res: import('express').Response,
): boolean {
  if (!(error instanceof AiRunIngestError)) return false;

  const status =
    error.code === 'AI_RUN_DISPATCH_MISMATCH'
    || error.code === 'AI_RUN_ILLEGAL_TRANSITION'
      ? 409
      : error.code === 'AI_RUN_NOT_FOUND'
        ? 404
        : 422;
  res.status(status).json({ error: error.message, code: error.code });
  return true;
}

function extractBearerToken(header: unknown): string {
  if (typeof header !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() ?? '';
}

function localMcpUrl(
  descriptor: Extract<FrozenInteractiveMcpDescriptor, { kind: 'internal-proxy' }>,
): string {
  const port = process.env.PORT?.trim() || '3001';
  const base = `http://127.0.0.1:${port}`;
  switch (descriptor.serverName) {
    case 'ado-skills': {
      const profilePath = descriptor.profileId
        ? `/grounding/${descriptor.profileId}`
        : '';
      const browse =
        descriptor.enableRepoBrowse === false ? '?enableRepoBrowse=false' : '';
      return `${base}/mcp/ado-skills${profilePath}${browse}`;
    }
    case 'calendar-assistant': {
      if (!descriptor.calendarSessionId) {
        throw new InteractiveToolProxyError(
          'calendar-assistant proxy requires calendarSessionId',
          400,
        );
      }
      return `${base}/mcp/calendar-assistant/${descriptor.calendarSessionId}`;
    }
    case 'incident-triage': {
      if (!descriptor.incidentTriageThreadId) {
        throw new InteractiveToolProxyError(
          'incident-triage proxy requires incidentTriageThreadId',
          400,
        );
      }
      return `${base}/mcp/incident-triage/${descriptor.incidentTriageThreadId}`;
    }
    case 'maxview':
      return `${base}/mcp/maxview`;
    case 'mcp-server':
      return `${base}/mcp/mcp-servers/${encodeURIComponent(descriptor.connectionId)}?userId=${encodeURIComponent(descriptor.boundUserId)}`;
    case 'brainstorm-artifact':
      throw new InteractiveToolProxyError(
        'brainstorm-artifact is answered in-process',
        400,
      );
    default: {
      const unhandled: never = descriptor;
      throw new InteractiveToolProxyError(
        `Unsupported internal MCP server: ${String(unhandled)}`,
        400,
      );
    }
  }
}

router.get(
  '/:runId/bootstrap',
  requireAiRunnerAuth,
  async (req, res, next) => {
    try {
      const dispatchMessageId =
        typeof req.query.dispatchMessageId === 'string'
          ? req.query.dispatchMessageId
          : '';
      const result = await getBootstrap(req.params.runId, dispatchMessageId);
      res.status(200).json(result);
    } catch (error) {
      if (!handleServiceError(error, res)) next(error);
    }
  },
);

router.post(
  '/:projectId/:runId/ingest',
  requireAiRunnerAuth,
  async (req, res, next) => {
    try {
      const { projectId, runId } = req.params;
      const result = await ingest(projectId, runId, req.body);
      res.status(202).json({
        ok: true,
        cancelRequested: result.cancelRequested,
        run: result.run,
        ...(result.pendingControl && result.pendingControl.length > 0
          ? { pendingControl: result.pendingControl }
          : {}),
      });
    } catch (error) {
      if (!handleServiceError(error, res)) next(error);
    }
  },
);

/**
 * Signed interactive MCP proxy. Verifies token, expiry, path claims, active
 * attempt, and dispatch fence before invoking domain handlers. The HMAC token
 * is the auth (Cursor does not hold the runner callback token).
 */
router.post(
  '/:runId/tools/:serverName',
  async (req, res, next) => {
    try {
      const { runId, serverName } = req.params;
      const proxyTokenHeader = req.headers['x-interactive-tool-proxy-token'];
      const authHeader = req.headers.authorization;
      const resolvedToken =
        (typeof req.query.token === 'string' && req.query.token.trim()) ||
        (typeof proxyTokenHeader === 'string' && proxyTokenHeader.trim()) ||
        extractBearerToken(authHeader);
      const secret = process.env.SESSION_SECRET?.trim();
      if (!secret) {
        res.status(503).json({
          error: 'SESSION_SECRET is required',
          code: 'INTERACTIVE_V2_TOOL_PROXY_UNAVAILABLE',
        });
        return;
      }

      let claims;
      try {
        claims = verifyInteractiveToolProxyToken(
          resolvedToken,
          secret,
          new Date(),
        );
      } catch (error) {
        const message =
          error instanceof InteractiveToolProxyTokenError
            ? error.message
            : 'Invalid interactive tool proxy token';
        res.status(401).json({
          error: message,
          code: 'INTERACTIVE_V2_TOOL_PROXY_UNAUTHORIZED',
        });
        return;
      }

      if (claims.runId !== runId || claims.serverName !== serverName) {
        res.status(409).json({
          error: 'Tool proxy token claims do not match the path',
          code: 'AI_RUN_DISPATCH_MISMATCH',
        });
        return;
      }

      const [run] = await db
        .select()
        .from(agentRuns)
        .where(eq(agentRuns.id, runId))
        .limit(1);
      if (!run || run.transportVersion !== 'dapr-actor-v2') {
        res.status(404).json({
          error: 'AI run not found',
          code: 'AI_RUN_NOT_FOUND',
        });
        return;
      }

      const [attempt] = await db
        .select()
        .from(aiRunAttempts)
        .where(
          and(
            eq(aiRunAttempts.id, claims.attemptId),
            eq(aiRunAttempts.runId, runId),
            eq(aiRunAttempts.dispatchMessageId, claims.dispatchMessageId),
          ),
        )
        .limit(1);
      if (!attempt || run.dispatchMessageId !== claims.dispatchMessageId) {
        res.status(409).json({
          error: 'Tool proxy fence does not match the active attempt',
          code: 'AI_RUN_DISPATCH_MISMATCH',
        });
        return;
      }
      if (
        attempt.status !== 'queued' &&
        attempt.status !== 'dispatched' &&
        attempt.status !== 'running'
      ) {
        res.status(409).json({
          error: 'Tool proxy requires an active attempt',
          code: 'AI_RUN_DISPATCH_MISMATCH',
        });
        return;
      }
      if (!isDurableInteractiveTurnSpecification(attempt.specSnapshot)) {
        res.status(422).json({
          error: 'Interactive attempt is missing a frozen specification',
          code: 'AI_RUN_VALIDATION',
        });
        return;
      }

      const specification = attempt.specSnapshot;
      const result = await invokeInteractiveToolProxy({
        claims,
        specification,
        body: req.body,
        invokeInternal: (_name, descriptor, body, context) => {
          if (descriptor.serverName === 'brainstorm-artifact') {
            return handleBrainstormArtifactMcp({ runId, specification, body });
          }
          const call = () =>
            postLocalMcp(localMcpUrl(descriptor), body, {
              signal: context.signal,
            });
          const grant = context.grant;
          if (
            descriptor.serverName !== 'ado-skills' ||
            !grant?.allowedOperations.includes('ado:write')
          ) {
            return call();
          }
          return withDurableChatAdoWriteGrant(
            {
              threadId: specification.threadId,
              userId: grant.userId,
              project: grant.projectId,
              token: context.delegatedAdoToken,
            },
            call,
          );
        },
      });
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof InteractiveToolProxyError) {
        res.status(error.status).json({
          error: error.message,
          code: 'INTERACTIVE_V2_TOOL_PROXY_ERROR',
        });
        return;
      }
      if (!handleServiceError(error, res)) next(error);
    }
  },
);

export default router;
