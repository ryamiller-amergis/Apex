/**
 * Mount the Incident Triage Ask AI MCP server as a thread-bound Streamable HTTP endpoint.
 *
 * URL pattern:  POST /mcp/incident-triage/:threadId
 * Health probe: GET  /mcp/incident-triage/:threadId/health
 */
import { Application, Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createIncidentTriageMcpServer } from './server';

export function mountIncidentTriageMcp(app: Application, basePath = '/mcp/incident-triage'): void {
  app.post(`${basePath}/:threadId`, async (req: Request, res: Response) => {
    const { threadId } = req.params;
    if (!threadId) {
      res.status(400).json({ error: 'threadId is required' });
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless per-request
    });

    const server = createIncidentTriageMcpServer(threadId);

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err: any) {
      console.error('[mcp/incident-triage] Request error:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'MCP server error' });
      }
    }
  });

  app.get(`${basePath}/:threadId/health`, (_req: Request, res: Response) => {
    res.json({ ok: true, server: 'incident-triage', version: '1.0.0' });
  });

  console.log(`[mcp/incident-triage] Mounted at POST ${basePath}/:threadId`);
}
