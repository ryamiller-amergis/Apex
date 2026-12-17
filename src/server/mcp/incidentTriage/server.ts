/**
 * Incident Triage Ask AI MCP server.
 *
 * Exposes `propose_servicenow_update` and `propose_ado_ticket`. Each tool stores a proposal for the
 * user to confirm in the chat. Neither writes to ServiceNow or Azure DevOps.
 *
 * The server is bound to one chat thread at mount time, so the model cannot target another thread.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { proposeAdoTicket, proposeServiceNowUpdate } from '../../services/incidentTriageProposalService';
import { MAX_NOTE_LENGTH } from '../../services/incidentTriageWorkbench';
import { MAX_DESCRIPTION_LENGTH, MAX_TITLE_LENGTH } from '../../services/incidentTriageAdo';

export function createIncidentTriageMcpServer(boundThreadId: string): McpServer {
  const server = new McpServer({
    name: 'incident-triage',
    version: '1.0.0',
  });

  server.tool(
    'propose_servicenow_update',
    'Propose a change to this ServiceNow incident for the user to review. ' +
    'This tool does NOT change ServiceNow. The user sees the proposal in the chat and confirms it. ' +
    'Use it only when the user asks for a change or when you recommend one. ' +
    'Never propose customer-visible comments.',
    {
      fields: z
        .record(z.string(), z.string())
        .optional()
        .describe('ServiceNow field names mapped to new values, for example {"short_description": "..."}. Use the internal value for choice fields.'),
      workNote: z
        .string()
        .max(MAX_NOTE_LENGTH)
        .optional()
        .describe('Internal work note to add. Only support staff can read it.'),
      reason: z
        .string()
        .optional()
        .describe('One sentence for the user: why this change.'),
    },
    async ({ fields, workNote, reason }) => {
      try {
        const receipt = await proposeServiceNowUpdate({
          threadId: boundThreadId,
          fields,
          workNote,
          reason,
        });
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, result: receipt }) }] };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }] };
      }
    },
  );

  server.tool(
    'propose_ado_ticket',
    'Propose an Azure DevOps Production Issue for this incident. ' +
    'This tool does NOT create the ticket. The user sees the draft in the chat and confirms it. ' +
    'Use it only when the user asks for a ticket or when you recommend one.',
    {
      title: z
        .string()
        .max(MAX_TITLE_LENGTH)
        .describe('Short ticket title.'),
      description: z
        .string()
        .max(MAX_DESCRIPTION_LENGTH)
        .describe('Ticket body: what happened, the impact, and the next step. Plain text.'),
      assignedTo: z
        .string()
        .optional()
        .describe('Person to assign, by display name or email. Leave out to use the project default.'),
      reason: z
        .string()
        .optional()
        .describe('One sentence for the user: why this ticket.'),
    },
    async ({ title, description, assignedTo, reason }) => {
      try {
        const receipt = await proposeAdoTicket({
          threadId: boundThreadId,
          title,
          description,
          assignedTo,
          reason,
        });
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ok: true, result: receipt }) }] };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }] };
      }
    },
  );

  return server;
}
