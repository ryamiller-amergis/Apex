import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  IncidentAdoIssueRequest,
  IncidentAdoIssueResponse,
  IncidentAssistantProposal,
  IncidentAttachment,
  IncidentJournalEntry,
  IncidentLiveDetails,
  IncidentTriageAnalysis,
  IncidentTriageDetailResponse,
  IncidentTriageListResponse,
  IncidentTriageSettingsRequest,
  IncidentTriageSettingsView,
  IncidentUpdateServiceNowRequest,
} from '../../shared/types/incidentTriage';
import {
  IncidentTriageApiError,
  analyzeIncident,
  createIncidentAdoIssue,
  getIncident,
  getIncidentLiveServiceNow,
  confirmIncidentAssistantProposal,
  discardIncidentAssistantProposal,
  getSettings,
  listIncidentAssistantProposals,
  listIncidents,
  openIncidentAssistantThread,
  patchIncidentServiceNow,
  postIncidentNote,
  runSweep,
  sendIncidentTriageTestPost,
  updateSettings,
  uploadIncidentAttachments,
  type IncidentAssistantThreadResponse,
  type IncidentTriageFilters,
  type IncidentTriageSweepResult,
} from '../services/incidentTriageApi';

export const incidentTriageKeys = {
  all: (project: string) => ['incident-triage', project] as const,
  lists: (project: string) => ['incident-triage', project, 'incidents'] as const,
  list: (project: string, filters: IncidentTriageFilters) =>
    ['incident-triage', project, 'incidents', filters] as const,
  detail: (project: string, id: string) => ['incident-triage', project, 'incident', id] as const,
  live: (project: string, id: string) => ['incident-triage', project, 'incident', id, 'live'] as const,
  settings: (project: string) => ['incident-triage', project, 'settings'] as const,
  assistantThread: (project: string, id: string) =>
    ['incident-triage', project, 'incident', id, 'assistant-thread'] as const,
  assistantProposals: (project: string, threadId: string) =>
    ['incident-triage', project, 'assistant-thread', threadId, 'proposals'] as const,
};

const DETAIL_POLL_MS = 10_000;

export function isAnalysisInFlight(analysis: IncidentTriageAnalysis | null | undefined): boolean {
  return analysis?.status === 'pending' || analysis?.status === 'running';
}

function retryUnlessClientError(failureCount: number, error: unknown): boolean {
  if (error instanceof IncidentTriageApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export function useIncidentTriageIncidents(
  project: string,
  filters: IncidentTriageFilters,
  enabled = true,
) {
  return useQuery<IncidentTriageListResponse, Error>({
    queryKey: incidentTriageKeys.list(project, filters),
    enabled: enabled && Boolean(project),
    queryFn: () => listIncidents(project, filters),
    retry: retryUnlessClientError,
  });
}

/** Polls every 10 seconds while the latest analysis is queued or running, then refreshes the list once it settles. */
export function useIncidentTriageIncident(project: string, id: string | null) {
  const client = useQueryClient();
  const wasInFlight = useRef(false);
  const query = useQuery<IncidentTriageDetailResponse, Error>({
    queryKey: incidentTriageKeys.detail(project, id ?? ''),
    enabled: Boolean(project && id),
    queryFn: () => getIncident(project, id as string),
    retry: retryUnlessClientError,
    refetchInterval: (current) =>
      isAnalysisInFlight(current.state.data?.incident.latestAnalysis) ? DETAIL_POLL_MS : false,
  });
  const inFlight = isAnalysisInFlight(query.data?.incident.latestAnalysis);

  useEffect(() => {
    if (wasInFlight.current && !inFlight) {
      void client.invalidateQueries({ queryKey: incidentTriageKeys.lists(project) });
    }
    wasInFlight.current = inFlight;
  }, [client, inFlight, project]);

  return query;
}

/** Opening the thread refreshes its grounding from the latest stored analysis, so the query runs on every mount. */
export function useIncidentAssistantThread(project: string, id: string) {
  return useQuery<IncidentAssistantThreadResponse, Error>({
    queryKey: incidentTriageKeys.assistantThread(project, id),
    enabled: Boolean(project && id),
    queryFn: () => openIncidentAssistantThread(project, id),
    retry: retryUnlessClientError,
  });
}

export function useIncidentAssistantProposals(project: string, threadId: string | null, isRunning: boolean) {
  const client = useQueryClient();
  const wasRunningRef = useRef(isRunning);
  const proposalsKey = incidentTriageKeys.assistantProposals(project, threadId ?? '');
  useEffect(() => {
    if (wasRunningRef.current && !isRunning && threadId) {
      void client.invalidateQueries({ queryKey: proposalsKey });
    }
    wasRunningRef.current = isRunning;
  }, [client, isRunning, proposalsKey, threadId]);
  return useQuery<IncidentAssistantProposal[], Error>({
    queryKey: proposalsKey,
    enabled: Boolean(project && threadId),
    queryFn: async () => (await listIncidentAssistantProposals(project, threadId ?? '')).proposals,
    refetchInterval: isRunning ? 3000 : false,
  });
}

/** Confirm or discard a proposed ServiceNow change. A confirmed change refreshes the incident's ServiceNow data. */
export function useIncidentAssistantProposalActions(project: string, incidentId: string, threadId: string | null) {
  const client = useQueryClient();
  const onSettled = () => {
    void client.invalidateQueries({ queryKey: incidentTriageKeys.live(project, incidentId) });
    void client.invalidateQueries({ queryKey: incidentTriageKeys.detail(project, incidentId) });
    void client.invalidateQueries({ queryKey: incidentTriageKeys.assistantProposals(project, threadId ?? '') });
  };
  const confirm = useMutation<IncidentAssistantProposal, Error, string>({
    mutationFn: (proposalId) => confirmIncidentAssistantProposal(project, threadId ?? '', proposalId),
    onSettled,
  });
  const discard = useMutation<IncidentAssistantProposal, Error, string>({
    mutationFn: (proposalId) => discardIncidentAssistantProposal(project, threadId ?? '', proposalId),
    onSettled,
  });
  return { confirm, discard };
}

export function useIncidentTriageSettings(project: string, enabled = true) {
  return useQuery<IncidentTriageSettingsView, Error>({
    queryKey: incidentTriageKeys.settings(project),
    enabled: enabled && Boolean(project),
    queryFn: () => getSettings(project),
    retry: retryUnlessClientError,
  });
}

/** Mutation variable is the project to sweep. A sweep can add rows and analyses, so every query for the project refetches. */
export function useRunIncidentTriageSweep() {
  const client = useQueryClient();
  return useMutation<IncidentTriageSweepResult, Error, string>({
    mutationFn: (project) => runSweep(project),
    onSettled: (_data, _error, project) =>
      client.invalidateQueries({ queryKey: incidentTriageKeys.all(project) }),
  });
}

/** A 409 means a run is already going, so the refetch still runs to show it. */
export function useAnalyzeIncident() {
  const client = useQueryClient();
  return useMutation<{ runId: string }, Error, { project: string; id: string }>({
    mutationFn: ({ project, id }) => analyzeIncident(project, id),
    onSettled: (_data, _error, { project }) =>
      client.invalidateQueries({ queryKey: incidentTriageKeys.all(project) }),
  });
}

export function useUpdateIncidentTriageSettings() {
  const client = useQueryClient();
  return useMutation<
    IncidentTriageSettingsView,
    Error,
    { project: string; update: IncidentTriageSettingsRequest }
  >({
    mutationFn: ({ project, update }) => updateSettings(project, update),
    onSuccess: (settings, { project }) => {
      client.setQueryData(incidentTriageKeys.settings(project), settings);
    },
  });
}

/**
 * The variable carries the raw webhook URL, so the mutation leaves the cache as soon as nothing observes it.
 * Only the masked settings in the response are cached.
 */
export function useUpdateIncidentTriageWebhook() {
  const client = useQueryClient();
  return useMutation<
    IncidentTriageSettingsView,
    Error,
    { project: string; teamsWebhookUrl: string | null }
  >({
    gcTime: 0,
    mutationFn: ({ project, teamsWebhookUrl }) => updateSettings(project, { teamsWebhookUrl }),
    onSuccess: (settings, { project }) => {
      client.setQueryData(incidentTriageKeys.settings(project), settings);
    },
  });
}

export function useSendIncidentTriageTestPost() {
  return useMutation<{ ok: true }, Error, string>({
    mutationFn: (project) => sendIncidentTriageTestPost(project),
  });
}

export function useIncidentLiveServiceNow(project: string, id: string | null, enabled = true) {
  return useQuery<IncidentLiveDetails, Error>({
    queryKey: incidentTriageKeys.live(project, id ?? ''),
    enabled: enabled && Boolean(project && id),
    queryFn: () => getIncidentLiveServiceNow(project, id as string),
    retry: retryUnlessClientError,
  });
}

export function usePatchIncidentServiceNow() {
  const client = useQueryClient();
  return useMutation<
    IncidentLiveDetails,
    Error,
    { project: string; id: string; payload: IncidentUpdateServiceNowRequest }
  >({
    mutationFn: ({ project, id, payload }) => patchIncidentServiceNow(project, id, payload),
    onSuccess: (live, { project, id }) => {
      client.setQueryData(incidentTriageKeys.live(project, id), live);
      void client.invalidateQueries({ queryKey: incidentTriageKeys.detail(project, id) });
      void client.invalidateQueries({ queryKey: incidentTriageKeys.lists(project) });
    },
  });
}

export function usePostIncidentNote() {
  const client = useQueryClient();
  return useMutation<
    { journal: IncidentJournalEntry[]; attachments: IncidentAttachment[] },
    Error,
    { project: string; id: string; kind: 'work_notes' | 'comments'; text: string; files: File[] }
  >({
    mutationFn: ({ project, id, kind, text, files }) => postIncidentNote(project, id, { kind, text, files }),
    onSuccess: (result, { project, id }) => {
      client.setQueryData<IncidentLiveDetails>(incidentTriageKeys.live(project, id), (prev) =>
        prev ? { ...prev, journal: result.journal, attachments: result.attachments } : prev,
      );
      void client.invalidateQueries({ queryKey: incidentTriageKeys.detail(project, id) });
    },
  });
}

export function useUploadIncidentAttachments() {
  const client = useQueryClient();
  return useMutation<
    { attachments: IncidentAttachment[] },
    Error,
    { project: string; id: string; files: File[] }
  >({
    mutationFn: ({ project, id, files }) => uploadIncidentAttachments(project, id, files),
    onSuccess: (result, { project, id }) => {
      client.setQueryData<IncidentLiveDetails>(incidentTriageKeys.live(project, id), (prev) =>
        prev ? { ...prev, attachments: result.attachments } : prev,
      );
    },
  });
}

export function useCreateIncidentAdoIssue() {
  const client = useQueryClient();
  return useMutation<
    IncidentAdoIssueResponse,
    Error,
    { project: string; id: string; payload: IncidentAdoIssueRequest }
  >({
    mutationFn: ({ project, id, payload }) => createIncidentAdoIssue(project, id, payload),
    onSuccess: (_created, { project, id }) => {
      void client.invalidateQueries({ queryKey: incidentTriageKeys.detail(project, id) });
      void client.invalidateQueries({ queryKey: incidentTriageKeys.lists(project) });
    },
  });
}
