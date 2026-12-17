import { Application, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createAdoMcpServer } from './server';
import { mountCalendarAssistantMcp } from '../calendarAssistant/express';
import { mountIncidentTriageMcp } from '../incidentTriage/express';
import { mountMcpServers } from '../mcpServers/express';
import { failMcpHttpResponse, handleMcpPost } from '../mcpRequestLog';
import { McpTimeoutError, resolveMcpHttpTimeoutMs } from '../mcpTimeout';
import type {
  GroundingProfileId,
  RepoReader,
} from '../../../shared/types/repoReader';
import { groundingProfileResolver } from '../../services/groundingProfileResolver';

/**
 * Mount the ADO MCP server as a Streamable HTTP transport on the given Express app.
 *
 * Registration in Cursor Desktop (.cursor/mcp.json):
 * {
 *   "mcpServers": {
 *     "ado-skills": { "url": "http://localhost:3001/mcp/ado-skills" }
 *   }
 * }
 */
export function mountAdoMcp(app: Application, basePath = '/mcp/ado-skills'): void {
  /**
   * Streamable HTTP transport uses a single POST endpoint.
   * Each request gets its own transport+server pair (stateless per-request model).
   * This is the recommended pattern for HTTP deployments without session persistence.
   */
  const handleRequest = async (
    req: Request,
    res: Response,
    profileId?: GroundingProfileId,
  ): Promise<void> => {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless mode
      enableJsonResponse: true,
    });

    let repoReader: RepoReader | undefined;
    try {
      repoReader = profileId
        ? await groundingProfileResolver.resolveConnectionProfile(profileId)
        : undefined;
    } catch (error) {
      console.warn(
        '[mcp/ado] grounding profile unavailable:',
        error instanceof Error ? error.message : String(error),
      );
      res.status(404).json({ error: 'Grounding profile is unavailable' });
      return;
    }

    const server = createAdoMcpServer({
      enableCodeSearch: req.query.profile !== 'interview',
      enableRepoBrowse: req.query.enableRepoBrowse !== 'false',
      repoReader,
    });
    const timeoutMs = resolveMcpHttpTimeoutMs();

    try {
      await handleMcpPost('mcp/ado', req.body, async () => {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      }, { timeoutMs, res });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[mcp/ado] Request error:', message);
      if (err instanceof McpTimeoutError) {
        failMcpHttpResponse(res, req.body, message);
        await transport.close().catch(() => undefined);
        return;
      }
      if (!res.headersSent) {
        res.status(500).json({ error: 'MCP server error' });
      }
    }
  };

  app.post(basePath, async (req: Request, res: Response) => {
    await handleRequest(req, res);
  });

  app.post(`${basePath}/grounding/:profileId`, async (req: Request, res: Response) => {
    await handleRequest(req, res, req.params.profileId as GroundingProfileId);
  });

  // Health probe — useful for IDE and orchestrator registration checks
  app.get(`${basePath}/health`, (_req: Request, res: Response) => {
    res.json({ ok: true, server: 'ado-skills', version: '1.0.0' });
  });

  console.log(`[mcp/ado] Mounted at POST ${basePath} (httpTimeoutMs=${resolveMcpHttpTimeoutMs()})`);

  // Mount the session-bound calendar assistant MCP alongside ado-skills.
  // URL: POST /mcp/calendar-assistant/:sessionId
  mountCalendarAssistantMcp(app);
  // URL: POST /mcp/incident-triage/:threadId
  mountIncidentTriageMcp(app);
  // URL: POST /mcp/mcp-servers/:connectionId
  mountMcpServers(app);
}
