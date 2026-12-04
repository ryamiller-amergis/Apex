import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../utils/apiFetch';
import type {
  HarnessEvalRunRecord,
  HarnessFieldCorrectionInput,
  HarnessFindingFeedback,
  HarnessKnowledgeResponse,
  HarnessOverviewResponse,
  HarnessReviewRecord,
  HarnessSourcePagesResponse,
  HarnessTrainingExampleInput,
  HarnessTrainingExampleRecord,
  HarnessWorkflowInput,
  HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';

export const learningHarnessKeys = {
  all: ['learning-harness'] as const,
  overview: (project: string) => ['learning-harness', 'overview', project] as const,
  reviewByRun: (project: string, runId: string) =>
    ['learning-harness', 'review-by-run', project, runId] as const,
  reviewById: (project: string, reviewId: string) =>
    ['learning-harness', 'review', project, reviewId] as const,
  sourcePages: (project: string, runId: string, file?: string, page?: number, search?: string) =>
    ['learning-harness', 'source-pages', project, runId, file ?? '', page ?? 0, search ?? ''] as const,
  knowledge: (project: string) => ['learning-harness', 'knowledge', project] as const,
  knowledgeFile: (project: string, filePath: string) =>
    ['learning-harness', 'knowledge-file', project, filePath] as const,
  sourceFileHtml: (project: string, runId: string, fileIndex: number) =>
    ['learning-harness', 'source-file-html', project, runId, fileIndex] as const,
};

export function harnessSourceFileUrl(project: string, runId: string, fileIndex: number): string {
  return `/api/learning-harness/runs/${encodeURIComponent(runId)}/source-files/${fileIndex}?project=${encodeURIComponent(project)}`;
}

export function useLearningHarnessOverview(project: string) {
  return useQuery({
    queryKey: learningHarnessKeys.overview(project),
    enabled: Boolean(project),
    queryFn: () =>
      apiFetch<HarnessOverviewResponse>(
        `/api/learning-harness/overview?project=${encodeURIComponent(project)}`,
      ),
  });
}

export function useCreateHarnessWorkflow(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Omit<HarnessWorkflowInput, 'project'>) =>
      apiFetch<HarnessWorkflowRecord>('/api/learning-harness/workflows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, project }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useUpdateHarnessWorkflow(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      workflowId,
      patch,
    }: {
      workflowId: string;
      patch: Partial<Omit<HarnessWorkflowInput, 'project'>>;
    }) =>
      apiFetch<HarnessWorkflowRecord>(
        `/api/learning-harness/workflows/${encodeURIComponent(workflowId)}?project=${encodeURIComponent(project)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...patch, project }),
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useDeleteHarnessWorkflow(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (workflowId: string) =>
      apiFetch<void>(
        `/api/learning-harness/workflows/${encodeURIComponent(workflowId)}?project=${encodeURIComponent(project)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useLaunchHarnessWorkflow(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      workflowId,
      runLabel,
      files,
      uploadBatchId,
      questions,
      notes,
    }: {
      workflowId: string;
      runLabel?: string;
      files?: Array<{ path: string; label?: string; mimeType?: string }>;
      uploadBatchId?: string;
      questions?: string[];
      notes?: string;
    }) =>
      apiFetch<{ kind: 'playbook-run'; runId: string } | { kind: 'direct-review'; reviewId: string }>(
        `/api/learning-harness/workflows/${encodeURIComponent(workflowId)}/run`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project, runLabel, files, uploadBatchId, questions, notes }),
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useHarnessReviewByRun(project: string, runId: string | null) {
  return useQuery({
    queryKey: learningHarnessKeys.reviewByRun(project, runId ?? ''),
    enabled: Boolean(project && runId),
    queryFn: () =>
      apiFetch<HarnessReviewRecord>(
        `/api/learning-harness/reviews/by-run/${encodeURIComponent(runId!)}?project=${encodeURIComponent(project)}`,
      ),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && data.status === 'pending' && data.playbookRunId && !data.gateStepRunId) {
        return 4000;
      }
      return false;
    },
  });
}

export function useHarnessReviewById(project: string, reviewId: string | null) {
  return useQuery({
    queryKey: learningHarnessKeys.reviewById(project, reviewId ?? ''),
    enabled: Boolean(project && reviewId),
    queryFn: () =>
      apiFetch<HarnessReviewRecord>(
        `/api/learning-harness/reviews/${encodeURIComponent(reviewId!)}?project=${encodeURIComponent(project)}`,
      ),
  });
}

export function useSubmitHarnessReview(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      reviewId,
      ...submission
    }: HarnessFindingFeedback & {
      reviewId: string;
      decision: 'approved' | 'rejected';
      comment?: string;
      corrections: HarnessFieldCorrectionInput[];
    }) =>
      apiFetch<{
        review: HarnessReviewRecord;
        evalRun: HarnessEvalRunRecord;
        gateAdvanced: boolean;
      }>(`/api/learning-harness/reviews/${encodeURIComponent(reviewId)}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...submission, project }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.all });
    },
  });
}

export function useHarnessSourcePages(
  project: string,
  runId: string | null,
  options?: { file?: string; page?: number; search?: string },
) {
  return useQuery({
    queryKey: learningHarnessKeys.sourcePages(
      project,
      runId ?? '',
      options?.file,
      options?.page,
      options?.search,
    ),
    enabled: Boolean(project && runId),
    queryFn: () => {
      const params = new URLSearchParams({ project });
      if (options?.file) params.set('file', options.file);
      if (options?.page) params.set('page', String(options.page));
      if (options?.search?.trim()) params.set('search', options.search.trim());
      return apiFetch<HarnessSourcePagesResponse>(
        `/api/learning-harness/runs/${encodeURIComponent(runId!)}/source-pages?${params.toString()}`,
      );
    },
  });
}

export function useCreateTrainingExample(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Omit<HarnessTrainingExampleInput, 'project'>) =>
      apiFetch<HarnessTrainingExampleRecord>('/api/learning-harness/training-examples', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, project }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useDeleteTrainingExample(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (exampleId: string) =>
      apiFetch<void>(
        `/api/learning-harness/training-examples/${encodeURIComponent(exampleId)}?project=${encodeURIComponent(project)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useRunPromptfooEval(project: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ workflowId, reviewId }: { workflowId: string; reviewId?: string }) =>
      apiFetch<HarnessEvalRunRecord>(
        `/api/learning-harness/workflows/${encodeURIComponent(workflowId)}/evaluate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ project, reviewId }),
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: learningHarnessKeys.overview(project) });
    },
  });
}

export function useHarnessKnowledge(project: string, enabled = true) {
  return useQuery({
    queryKey: learningHarnessKeys.knowledge(project),
    enabled: Boolean(project && enabled),
    queryFn: () =>
      apiFetch<HarnessKnowledgeResponse>(
        `/api/learning-harness/knowledge?project=${encodeURIComponent(project)}`,
      ),
  });
}

export function useHarnessKnowledgeFile(project: string, filePath: string | null) {
  return useQuery({
    queryKey: learningHarnessKeys.knowledgeFile(project, filePath ?? ''),
    enabled: Boolean(project && filePath),
    queryFn: () =>
      apiFetch<{ path: string; content: string; binary: boolean }>(
        `/api/learning-harness/knowledge/file?project=${encodeURIComponent(project)}&path=${encodeURIComponent(filePath!)}`,
      ),
  });
}

export function useHarnessSourceFileHtml(
  project: string,
  runId: string | null,
  fileIndex: number | null,
  enabled = true,
) {
  return useQuery({
    queryKey: learningHarnessKeys.sourceFileHtml(project, runId ?? '', fileIndex ?? -1),
    enabled: Boolean(project && runId && fileIndex !== null && fileIndex >= 0 && enabled),
    queryFn: () =>
      apiFetch<{
        fileName: string;
        format: 'html' | 'text';
        html?: string;
        text?: string;
        warnings: string[];
      }>(
        `/api/learning-harness/runs/${encodeURIComponent(runId!)}/source-files/${fileIndex}/html?project=${encodeURIComponent(project)}`,
      ),
  });
}
