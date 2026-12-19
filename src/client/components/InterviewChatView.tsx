import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate, useLocation, Navigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useAppShell } from '../hooks/useAppShell';
import { useMyPermissions } from '../hooks/useRbac';
import { useStartChat, useChatThread, useSkillList, useSkillRepos } from '../hooks/useChatThreads';
import { useProjectSkillConfig, useGlobalDefaultModel, useAvailableModels } from '../hooks/useProjectSkillConfig';
import { useAvailableModelSelection } from '../hooks/useAvailableModelSelection';
import { useAgentChatSession } from '../hooks/useAgentChatSession';
import { applyPastedFiles } from '../hooks/clipboardFiles';
import { useChatAttachments, formatAttachmentSize } from '../hooks/useChatAttachments';
import { useProjectRepositoryReadiness } from '../hooks/useProjectRepositoryReadiness';
import {
  adrAttachmentFileName,
  buildFeatureRequestInterviewPrefillText,
  type FeatureRequestInterviewPrefill,
} from '../utils/featureRequestInterview';
import type { Adr } from '../../shared/types/adr';
import { useSpeechInput } from '../hooks/useSpeechInput';
import { useContextEstimate } from '../hooks/useContextEstimate';
import { useLinkFeatureRequestInterview } from '../hooks/useFeatureRequests';
import { usePersistStagedLinks } from '../hooks/useLinkedContext';
import { DEFAULT_MODEL_ID } from '../config/models';
import { resolveAvailableModelId } from '../../shared/utils/modelAvailability';
import { friendlyChatProgressLabel } from '../../shared/utils/chatProgressCopy';
import {
  useInterview,
  useInterviewBrief,
  useDraftInterviewBrief,
  useSaveInterviewBrief,
  useApproveInterviewBrief,
  useActiveUsers,
  useUpdateInterviewPhaseAssignments,
  useUpdateInterviewStatus,
  useUpdateInterviewTitle,
  useCreatePrd,
  useCreateInterview,
  useDeleteInterview,
} from '../hooks/useInterviews';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';
import { interviewLoadHttpStatus } from '../utils/interviewLoadStatus';
import { CopyInterviewLinkButton } from './CopyInterviewLinkButton';
import { InterviewUnavailableState } from './InterviewUnavailableState';
import { BuildBriefReview } from './BuildBriefReview';
import { InterviewBriefReview } from './InterviewBriefReview';
import { SectionOwnerModal } from './SectionOwnerModal';
import { useGroundingResumeGate } from '../hooks/useGroundingResumeGate';
import type { PipelinePinPolicy } from '../../shared/types/runGrounding';
import type { InterviewBriefSections, InterviewStatus } from '../../shared/types/interview';
import type { InterviewSkillOption } from '../../shared/types/projectSettings';
import { effortLabel } from '../../shared/utils/effort';
import { parseAgentMessage, isAgentOtherOptionText } from '../utils/parseAgentMessage';
import type { ChoiceBlock } from '../utils/parseAgentMessage';
import {
  deriveInterviewPhaseProgress,
  previewInterviewPhaseProgress,
  startedInterviewPhases,
  stripInterviewPhaseMarkers,
  usesGuidedInterviewPhases,
} from '../utils/interviewPhaseProgress';
import {
  INTERVIEW_FEEDBACK_PHASE_LABEL,
  interviewFeedbackGate,
  interviewPhaseStageKey,
} from '../utils/interviewPhaseFeedback';
import { useWorkflowEvaluationAccess } from '../hooks/useWorkflowEvaluationAccess';
import { useWorkflowEvaluationEvents } from '../hooks/useWorkflowEvaluations';
import { usePutWorkflowMessageFeedback, useWorkflowMessageFeedback } from '../hooks/useWorkflowMessageFeedback';
import type { InterviewMessageRating } from '../../shared/types/workflowMessageFeedback';
import { InterviewMessageThumbs } from './InterviewMessageThumbs';
import { InterviewPhaseFeedbackPanel } from './InterviewPhaseFeedbackPanel';
import { InterviewPhaseBar } from './InterviewPhaseBar';
import { BuildIntakeWarning, stripWarningLabelLine } from './BuildIntakeWarning';
import { stripBuildIntakeMarkers, warningClasses } from '../../shared/utils/buildIntakeMarkers';
import { BUILD_INTAKE_OPTION_KEY } from '../../shared/types/buildPreflight';
import { BUILD_INTAKE_PAUSED_MESSAGE } from '../../shared/types/buildAccess';
import { BUILD_FROM_PROMPT_FLAG } from '../../shared/types/featureFlags';
import { useFeatureFlag, useFeatureFlags } from '../hooks/useFeatureFlags';
import { INTERVIEW_REFERENCE_REPOSITORIES_FLAG } from '../../shared/types/interviewLinks';
import { InterviewReferenceRepositories } from './InterviewReferenceRepositories';
import { formatChoiceAnswers } from '../utils/formatChoiceAnswers';
import { choiceBlocksAnsweredByLaterMessages } from '../utils/choiceAnswerMatching';
import { createChatTurnId } from '../utils/chatTurnId';
import { trackEvent, trackException } from '../services/telemetry';
import { ReadAloudButton } from './ReadAloudButton';
import {
  LinkedContextPicker,
  type StagedLinkedContextSelection,
} from './LinkedContextPicker';
import { AgentHarnessPanel, AgentRunStatusText, AgentThoughtProcess } from './agentChat';
import type { HarnessTranscriptItem } from '../chatHarness/types';
import { ApexLoader } from './ApexLoader';
import { ArtifactUsageStrip } from './ArtifactUsageStrip';
import { useBrainstormInterviewSource, useRecordBrainstormInterview } from '../hooks/useBrainstormInterviewHandoff';
import {
  brainstormInterviewOpeningPrompt,
  brainstormInterviewSkillName,
  brainstormInterviewTitle,
} from '../utils/brainstormInterviewPrefill';
import { skillNameFromPath } from '../../shared/skillPaths';
import styles from './InterviewChatView.module.css';

function badgeClass(status: InterviewStatus): string {
  switch (status) {
    case 'in_progress': return styles.badgeInProgress;
    case 'complete': return styles.badgeComplete;
    case 'archived': return styles.badgeArchived;
  }
}

function renderOptionText(text: string): React.ReactNode {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => {
    const bold = part.match(/^\*\*([^*]+)\*\*$/);
    return bold ? <strong key={index}>{bold[1]}</strong> : part;
  });
}

function badgeLabel(status: InterviewStatus): string {
  switch (status) {
    case 'in_progress': return 'In Progress';
    case 'complete': return 'Complete';
    case 'archived': return 'Archived';
  }
}

// ── Interactive choice block ──────────────────────────────────────────────────

interface ChoiceBlockUIProps {
  block: ChoiceBlock;
  questionNumber: number;
  selection: string | null;
  freeform: string;
  locked: boolean;
  onSelect: (letter: string) => void;
  onFreeform: (text: string) => void;
  footer?: React.ReactNode;
}

const InterviewChoiceBlockUI: React.FC<ChoiceBlockUIProps> = ({
  block, questionNumber, selection, freeform, locked, onSelect, onFreeform, footer,
}) => {
  const options = block.options.filter((opt) => !isAgentOtherOptionText(opt.text));
  const otherSelected = selection === 'other';
  return (
    <div className={`${styles.choiceBlock} ${locked ? styles.choiceBlockLocked : ''}`}>
      {block.question && (
        <div className={styles.choiceQuestion}>
          <span className={styles.choiceQNum}>Question {questionNumber}</span>
          <div className={styles.markdownBody}>
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{block.question}</ReactMarkdown>
          </div>
        </div>
      )}
      <div className={styles.choiceOptions} role="radiogroup">
        {options.map((opt) => {
          const isSelected = selection === opt.letter;
          return (
            <button
              key={opt.letter}
              className={`${styles.choiceOption} ${isSelected ? styles.choiceOptionSelected : ''}`}
              onClick={() => !locked && onSelect(opt.letter)}
              disabled={locked}
              type="button"
              role="radio"
              aria-checked={isSelected}
              {...{ 'data-testid': `interview-choice-${opt.letter}` }}
            >
              <span className={styles.choiceOptionLetter}>
                {isSelected && locked ? '✓' : opt.letter.toUpperCase()}
              </span>
              <span className={styles.choiceOptionText}>{renderOptionText(opt.text)}</span>
            </button>
          );
        })}
      </div>
      {!locked && (
        <button
          className={`${styles.choiceOtherLink} ${otherSelected ? styles.choiceOtherLinkActive : ''}`}
          onClick={() => onSelect('other')}
          type="button"
          aria-pressed={otherSelected}
          {...{ 'data-testid': 'interview-choice-other' }}
        >
          ✎ Something else? Write your own answer
        </button>
      )}
      {otherSelected && !locked && (
        <textarea
          className={styles.choiceFreeform}
          placeholder="Type your answer here…"
          value={freeform}
          onChange={(e) => onFreeform(e.target.value)}
          rows={2}
          autoFocus
          {...{ 'data-testid': 'interview-choice-freeform' }}
        />
      )}
      {locked && freeform && (
        <div className={styles.choiceFreeformLocked}>{freeform}</div>
      )}
      {footer && <div className={styles.choiceFooter}>{footer}</div>}
    </div>
  );
};

// ── Assistant message with interactive choices ────────────────────────────────

interface QuestionState { selected: string | null; freeform: string; }

interface InterviewAgentMessageProps {
  text: string;
  onSend: (text: string) => void;
  isRunning: boolean;
  questionOffset?: number;
  interviewLocked?: boolean;
  alreadyAnswered?: boolean;
  fullWidth?: boolean;
  anchorRef?: React.Ref<HTMLDivElement>;
  /** Shown at the bottom of the bubble, e.g. rating buttons. */
  actions?: React.ReactNode;
}

export const InterviewAgentMessage: React.FC<InterviewAgentMessageProps> = ({ text, onSend, isRunning, questionOffset = 0, interviewLocked = false, alreadyAnswered = false, fullWidth = false, anchorRef, actions }) => {
  const intakeWarnings = warningClasses(text);
  const markerFreeText = stripBuildIntakeMarkers(stripInterviewPhaseMarkers(text));
  const visibleText = intakeWarnings.length > 0 ? stripWarningLabelLine(markerFreeText) : markerFreeText;
  const warning = <BuildIntakeWarning classes={intakeWarnings} />;
  const parts = parseAgentMessage(visibleText);
  const choiceBlocks = parts.filter((p): p is ChoiceBlock => p.type === 'choices');

  const [selections, setSelections] = useState<Record<string, QuestionState>>(() => {
    const init: Record<string, QuestionState> = {};
    for (const b of choiceBlocks) init[b.id] = { selected: null, freeform: '' };
    return init;
  });
  // Initialize from `alreadyAnswered` so a previously-submitted question stays
  // locked after a page reload (the submission state is otherwise only kept in
  // ephemeral component state).
  const [sent, setSent] = useState(alreadyAnswered);

  // Lock the block if the thread later shows it was answered (e.g. when message
  // history loads asynchronously after this component first mounts).
  useEffect(() => {
    if (alreadyAnswered) setSent(true);
  }, [alreadyAnswered]);

  const allAnswered = choiceBlocks.every((b) => {
    const s = selections[b.id];
    if (!s) return false;
    if (s.selected === 'other') return s.freeform.trim().length > 0;
    return s.selected !== null;
  });

  const handleSelect = useCallback((blockId: string, letter: string) => {
    setSelections((prev) => ({ ...prev, [blockId]: { ...prev[blockId], selected: letter } }));
  }, []);

  const handleFreeform = useCallback((blockId: string, text: string) => {
    setSelections((prev) => ({ ...prev, [blockId]: { ...prev[blockId], freeform: text } }));
  }, []);

  const handleSubmit = () => {
    if (!allAnswered || sent) return;
    onSend(formatChoiceAnswers(choiceBlocks, selections, questionOffset));
    setSent(true);
  };

  if (choiceBlocks.length === 0) {
    return (
      <div
        ref={anchorRef}
        className={`${styles.messageBubble} ${styles.messageBubbleAssistant} ${fullWidth ? styles.assistantBubbleFullWidth : ''}`}
      >
        <div className={styles.bubbleActions}>
          <ReadAloudButton
            text={visibleText}
            {...{ 'data-testid': 'interview-message-read-aloud' }}
          />
        </div>
        {warning}
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{visibleText}</ReactMarkdown>
        {actions}
      </div>
    );
  }

  const multipleQuestions = choiceBlocks.length > 1;
  const lastBlockId = choiceBlocks[choiceBlocks.length - 1].id;
  let footer: React.ReactNode = null;
  if (sent) {
    footer = (
      <span className={styles.choiceSentLabel}>
        ✓ {multipleQuestions ? 'Answers sent' : 'Answer sent'}
      </span>
    );
  } else if (!interviewLocked) {
    footer = (
      <>
        <span className={styles.choiceFooterHint}>
          {allAnswered
            ? 'Ready to send'
            : multipleQuestions ? 'Answer each question to continue' : 'Choose an option to continue'}
        </span>
        <button
          className={styles.choiceSendBtn}
          onClick={handleSubmit}
          disabled={!allAnswered || isRunning}
          type="button"
          {...{ 'data-testid': 'interview-submit-answers' }}
        >
          {isRunning ? 'Agent is thinking…' : multipleQuestions ? 'Submit answers' : 'Submit answer'}
        </button>
      </>
    );
  }

  let questionCounter = questionOffset;
  return (
    <div
      ref={anchorRef}
      className={`${styles.assistantBubble} ${fullWidth ? styles.assistantBubbleFullWidth : ''}`}
    >
      <div className={styles.bubbleActions}>
        <ReadAloudButton
          text={visibleText}
          {...{ 'data-testid': 'interview-message-read-aloud' }}
        />
      </div>
      {warning}
      {parts.map((part) => {
        if (part.type === 'markdown') {
          return (
            <div key={part.id} className={styles.markdownBody}>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.content}</ReactMarkdown>
            </div>
          );
        }
        questionCounter++;
        const qNum = questionCounter;
        const s = selections[part.id] ?? { selected: null, freeform: '' };
        return (
          <InterviewChoiceBlockUI
            key={part.id}
            block={part}
            questionNumber={qNum}
            selection={s.selected}
            freeform={s.freeform}
            locked={sent}
            onSelect={(letter) => handleSelect(part.id, letter)}
            onFreeform={(t) => handleFreeform(part.id, t)}
            footer={part.id === lastBlockId ? footer : null}
          />
        );
      })}
      {actions}
    </div>
  );
};

// ── New interview compose view ────────────────────────────────────────────────

interface NewInterviewLocationState {
  featureRequest?: FeatureRequestInterviewPrefill;
  productDiscovery?: { project: string; title: string; brief: string };
}

interface ExistingInterviewLocationState {
  openLinkedContext?: boolean;
  linkedContextInitialErrorText?: string;
}

interface StagedLinkFailure {
  selection: Pick<StagedLinkedContextSelection, 'type' | 'id'>;
  error: string;
}

function buildLinkedContextFailureSummary(
  failures: StagedLinkFailure[],
  stagedSelections: StagedLinkedContextSelection[],
): string {
  const details = failures.map(({ selection, error }) => {
    const staged = stagedSelections.find(
      (candidate) =>
        candidate.type === selection.type && candidate.id === selection.id,
    );
    const fallbackLabel =
      selection.type === 'adr'
        ? `ADR ${selection.id}`
        : selection.type === 'brainstorm'
          ? `Brainstorm ${selection.id}`
          : `Design Module ${selection.id}`;
    return `${staged?.label ?? fallbackLabel}: ${error}`;
  });
  return `Some linked context could not be saved. ${details.join(' ')} The Interview was created and other valid links were saved. Open Linked Context to retry.`;
}

const NewInterviewCompose: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { featureRequest, productDiscovery } = (location.state as NewInterviewLocationState | null) ?? {};
  const brainstormSessionId = new URLSearchParams(location.search).get('brainstormSessionId')?.trim() || null;
  const { selectedProject, selectedSkillSettingsId, can } = useAppShell();
  const discovery = productDiscovery?.project === selectedProject ? productDiscovery : undefined;
  const [input, setInput] = useState(() => discovery?.brief ?? buildFeatureRequestInterviewPrefillText(featureRequest));
  const [title, setTitle] = useState(() => discovery?.title ?? featureRequest?.title ?? '');
  const [titleTouched, setTitleTouched] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [showOwnerModal, setShowOwnerModal] = useState(false);
  const [showStagedLinkedContext, setShowStagedLinkedContext] = useState(false);
  const [model, setModel] = useState(DEFAULT_MODEL_ID);
  const [stagedLinkedContext, setStagedLinkedContext] = useState<
    StagedLinkedContextSelection[]
  >([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const stagedLinkedContextTriggerRef = useRef<HTMLButtonElement>(null);
  const stagedLinkedContextDialogRef = useRef<HTMLDialogElement>(null);
  const stagedLinkedContextWasOpenRef = useRef(false);
  const prevEffectiveDefaultRef = useRef<string>(DEFAULT_MODEL_ID);
  const featureRequestIdRef = useRef(featureRequest?.id);
  const linkedAdrSeedDoneRef = useRef(false);
  const brainstormPrefillDoneRef = useRef(false);
  const brainstormSkillDoneRef = useRef(false);

  const [selectedSkillOption, setSelectedSkillOption] = useState<InterviewSkillOption | null>(null);

  const { data: repos = [] } = useSkillRepos(selectedProject || null);
  const { data: skillConfig } = useProjectSkillConfig(selectedProject || null, selectedSkillSettingsId);
  const repoReadiness = useProjectRepositoryReadiness(skillConfig?.id, selectedProject || null);
  const { data: globalDefaultModel } = useGlobalDefaultModel();
  const { data: availableModels, isLoading: modelsLoading } = useAvailableModels();
  useAvailableModelSelection(model, setModel, availableModels);

  const interviewSkillOptions = skillConfig?.interviewSkillOptions ?? [];
  const brainstormSource = useBrainstormInterviewSource(selectedProject, brainstormSessionId);
  const brainstormSkillName = brainstormInterviewSkillName(brainstormSource.data?.artifactType ?? null);

  useEffect(() => {
    if (interviewSkillOptions.length === 1) {
      setSelectedSkillOption(interviewSkillOptions[0]);
    } else if (interviewSkillOptions.length >= 2 && !selectedSkillOption) {
      setSelectedSkillOption(interviewSkillOptions[0]);
    }
  }, [interviewSkillOptions.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (brainstormSkillDoneRef.current || !brainstormSkillName || interviewSkillOptions.length === 0) return;
    brainstormSkillDoneRef.current = true;
    const option = interviewSkillOptions.find((candidate) => skillNameFromPath(candidate.path) === brainstormSkillName);
    if (option) setSelectedSkillOption(option);
  }, [brainstormSkillName, interviewSkillOptions]);

  useEffect(() => {
    const data = brainstormSource.data;
    if (brainstormPrefillDoneRef.current || !data || data.sessionId !== brainstormSessionId) return;
    brainstormPrefillDoneRef.current = true;
    const prefillTitle = brainstormInterviewTitle(data.markdown, data.sessionTitle);
    setTitle((current) => current.trim() ? current : prefillTitle);
    setInput((current) => current.trim() ? current : brainstormInterviewOpeningPrompt(prefillTitle));
    setStagedLinkedContext((current) =>
      current.some((selection) => selection.type === 'brainstorm' && selection.id === data.sessionId)
        ? current
        : [...current, { type: 'brainstorm', id: data.sessionId, label: prefillTitle }],
    );
  }, [brainstormSource.data, brainstormSessionId]);

  // Resolve repo + branch: admin config takes priority, then heuristic fallback
  const resolvedRepoName = skillConfig?.skillRepo
    ?? repos.find((r) => r.name.toLowerCase() === selectedProject.toLowerCase())?.name
    ?? repos[0]?.name
    ?? null;
  const resolvedBranch = skillConfig?.skillBranch
    ?? repos.find((r) => r.name === resolvedRepoName)?.defaultBranch
    ?? 'main';

  const { data: skills = [] } = useSkillList(
    selectedProject || null,
    resolvedRepoName,
    resolvedBranch,
    skillConfig?.skillProvider,
  );

  const brainstormSkill = brainstormSkillName && interviewSkillOptions.length === 0
    ? skills.find((s) => s.name === brainstormSkillName)
    : undefined;

  const resolvedSkillPath = interviewSkillOptions.length > 0
    ? selectedSkillOption?.path
    : (brainstormSkill?.path ?? skillConfig?.interviewSkillPath ?? undefined);

  const grillSkill = resolvedSkillPath
    ? skills.find((s) => s.path === resolvedSkillPath)
    : skills.find((s) => s.name === 'grill-with-docs');

  // Per-option checkbox defaults to on (undefined === checked). Do not fall back to
  // stale project-level prototypeStageEnabled when an interview skill option is selected.
  const prototypeStageEnabled = selectedSkillOption
    ? selectedSkillOption.wantsDesignPrototype !== false
    : (skillConfig?.prototypeStageEnabled !== false);
  const testCasesEnabled = selectedSkillOption?.wantsTestCases ?? true;

  const {
    attachments,
    attachmentError,
    addFiles,
    addTextAttachments,
    removeAttachment,
    clearAttachments,
  } = useChatAttachments();

  const speech = useSpeechInput(useCallback((text: string) => setInput(text), []));

  const startChat = useStartChat();
  const createInterview = useCreateInterview();
  const persistStagedLinks = usePersistStagedLinks(selectedProject);
  const { mutateAsync: linkFeatureRequestInterview } = useLinkFeatureRequestInterview();
  const { mutateAsync: recordBrainstormInterview } = useRecordBrainstormInterview(selectedProject, brainstormSessionId);
  const stagedBrainstorm = brainstormSessionId
    ? stagedLinkedContext.find((selection) => selection.type === 'brainstorm' && selection.id === brainstormSessionId)
    : undefined;

  useEffect(() => {
    if (linkedAdrSeedDoneRef.current) return;
    const linkedAdrs = featureRequest?.linkedAdrs ?? [];
    if (linkedAdrs.length === 0) return;
    linkedAdrSeedDoneRef.current = true;

    let cancelled = false;
    void (async () => {
      try {
        const results = await Promise.all(
          linkedAdrs.map(async (adr) => {
            const res = await fetch(`/api/adr/${adr.id}`, { credentials: 'include' });
            if (!res.ok) return null;
            const body = (await res.json()) as Adr;
            if (!body.content?.trim()) return null;
            return {
              name: adrAttachmentFileName(adr),
              content: body.content,
              type: 'text/markdown',
            };
          }),
        );
        if (cancelled) return;
        const files = results.filter((file): file is NonNullable<typeof file> => file != null);
        if (files.length > 0) addTextAttachments(files);
      } catch (err) {
        console.error('[InterviewChatView] Failed to seed linked ADR attachments:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [featureRequest?.linkedAdrs, addTextAttachments]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  useEffect(() => {
    const newDefault = resolveAvailableModelId(
      selectedSkillOption?.model?.trim() || skillConfig?.interviewModel?.trim() || globalDefaultModel?.value?.trim() || DEFAULT_MODEL_ID,
      availableModels ?? [],
    );
    const prevDefault = prevEffectiveDefaultRef.current;
    prevEffectiveDefaultRef.current = newDefault;
    setModel((current) => current === prevDefault ? newDefault : current);
  }, [selectedSkillOption?.model, skillConfig?.interviewModel, globalDefaultModel?.value, availableModels]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSend = useCallback(() => {
    const text = input.trim();
    const trimmedTitle = title.trim();
    if ((!text && attachments.length === 0) || isSending || !resolvedRepoName) return;
    if (!repoReadiness.isReady) {
      setSendError(repoReadiness.message);
      return;
    }
    if (!trimmedTitle) {
      setTitleTouched(true);
      titleInputRef.current?.focus();
      return;
    }
    if (speech.isListening) speech.stop();
    setSendError(null);
    setShowOwnerModal(true);
  }, [input, title, attachments, isSending, resolvedRepoName, speech, repoReadiness.isReady, repoReadiness.message]);

  const handleCreateInterview = useCallback(async (selections: { prdOwnerId?: string; designDocOwnerId?: string; designPrototypeOwnerId?: string; testCaseOwnerId?: string; prdApproverIds?: string[]; designDocApproverIds?: string[]; designPrototypeApproverIds?: string[]; testCaseApproverIds?: string[] }) => {
    const text = input.trim();
    const trimmedTitle = title.trim();
    if (!resolvedRepoName || !trimmedTitle) return;
    if (!repoReadiness.isReady) {
      setSendError(repoReadiness.message);
      setShowOwnerModal(false);
      return;
    }
    setIsSending(true);
    try {
      const threadResult = await startChat.mutateAsync({
        kickoff: {
          project: selectedProject,
          repo: resolvedRepoName,
          branch: resolvedBranch,
          skillProvider: skillConfig?.skillProvider ?? undefined,
          skillPath: resolvedSkillPath ?? grillSkill?.path,
          model,
          skillSettingsId: skillConfig?.id ?? undefined,
        },
        skipAutoKickoff: true,
      });
      const result = await createInterview.mutateAsync({
        project: selectedProject,
        repo: resolvedRepoName,
        title: trimmedTitle,
        chatThreadId: threadResult.threadId,
        model,
        skillSettingsId: skillConfig?.id ?? undefined,
        prdOwnerId: selections.prdOwnerId,
        designDocOwnerId: selections.designDocOwnerId,
        designPrototypeOwnerId: selections.designPrototypeOwnerId,
        testCaseOwnerId: selections.testCaseOwnerId,
        prdApproverIds: selections.prdApproverIds,
        designDocApproverIds: selections.designDocApproverIds,
        designPrototypeApproverIds: selections.designPrototypeApproverIds,
        testCaseApproverIds: selections.testCaseApproverIds,
        prototypeStageEnabled,
        testCasesEnabled,
      });
      let linkedContextInitialErrorText: string | undefined;
      if (stagedLinkedContext.length > 0) {
        try {
          const persistenceResult = await persistStagedLinks.mutateAsync({
            interviewId: result.interviewId,
            selections: stagedLinkedContext.map(({ type, id }) => ({
              type,
              id,
            })),
          });
          if (persistenceResult.failures.length > 0) {
            linkedContextInitialErrorText = buildLinkedContextFailureSummary(
              persistenceResult.failures,
              stagedLinkedContext,
            );
          }
        } catch (persistError: unknown) {
          const message =
            persistError instanceof Error
              ? persistError.message
              : 'Unable to save linked context.';
          linkedContextInitialErrorText =
            `Linked context could not be saved: ${message} The Interview was created. Open Linked Context to retry.`;
        }
      }
      trackEvent('interview.started', {
        interviewId: result.interviewId,
        project: selectedProject,
        repo: resolvedRepoName,
      });
      if (brainstormSessionId) {
        try {
          await recordBrainstormInterview({ interviewId: result.interviewId });
        } catch (recordError: unknown) {
          const error = recordError instanceof Error ? recordError : new Error(String(recordError));
          console.error('[InterviewChatView] Failed to record the interview on the brainstorm session:', error);
          trackException(error, {
            context: 'interview.record-brainstorm-handoff',
            brainstormSessionId,
            interviewId: result.interviewId,
          });
        }
      }
      if (featureRequestIdRef.current) {
        try {
          await linkFeatureRequestInterview({
            id: featureRequestIdRef.current,
            interviewId: result.interviewId,
          });
        } catch (linkError: unknown) {
          const error = linkError instanceof Error ? linkError : new Error(String(linkError));
          console.error('[InterviewChatView] Failed to link feature request:', error);
          trackException(error, {
            context: 'interview.link-feature-request',
            featureRequestId: featureRequestIdRef.current,
            interviewId: result.interviewId,
          });
        }
      }
      const kickoffRes = await fetch(`/api/harness/threads/${threadResult.threadId}/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          commandId: createChatTurnId(),
          kind: 'send',
          text: text || 'Please use the attached files as context.',
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(model ? { model } : {}),
        }),
      });
      if (!kickoffRes.ok) {
        let kickoffError = 'Failed to send the initial interview message.';
        try {
          const body = (await kickoffRes.json()) as { error?: unknown };
          if (typeof body?.error === 'string' && body.error.trim()) {
            kickoffError = body.error.trim();
          }
        } catch {
          /* keep default */
        }
        throw new Error(kickoffError);
      }
      try {
        const receipt = (await kickoffRes.json()) as { status?: unknown; reason?: unknown };
        if (receipt?.status === 'rejected') {
          throw new Error(
            typeof receipt.reason === 'string' && receipt.reason.trim()
              ? receipt.reason.trim()
              : 'Failed to send the initial interview message.',
          );
        }
      } catch (parseErr: unknown) {
        if (parseErr instanceof Error && parseErr.message && parseErr.name !== 'SyntaxError') {
          throw parseErr;
        }
      }
      clearAttachments();
      if (linkedContextInitialErrorText) {
        navigate(`/backlog/interview/${result.interviewId}`, {
          state: {
            openLinkedContext: true,
            linkedContextInitialErrorText,
          },
        });
      } else {
        navigate(`/backlog/interview/${result.interviewId}`);
      }
    } catch (err: unknown) {
      trackException(err instanceof Error ? err : new Error(String(err)), {
        context: 'interview.create',
      });
      const msg = err instanceof Error ? err.message : 'Failed to start interview';
      setSendError(msg);
      setIsSending(false);
    }
  }, [input, title, attachments, resolvedRepoName, resolvedBranch, selectedProject, resolvedSkillPath, grillSkill, startChat, createInterview, persistStagedLinks, stagedLinkedContext, brainstormSessionId, recordBrainstormInterview, linkFeatureRequestInterview, navigate, clearAttachments, model, skillConfig, prototypeStageEnabled, testCasesEnabled, repoReadiness.isReady, repoReadiness.message]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  }, [handleSend]);

  const handleAttachmentChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    await addFiles(e.currentTarget.files);
    e.currentTarget.value = '';
  }, [addFiles]);

  const openStagedLinkedContext = useCallback(() => {
    setShowStagedLinkedContext(true);
  }, []);

  const closeStagedLinkedContext = useCallback(() => {
    setShowStagedLinkedContext(false);
  }, []);

  const handleStagedLinkedContextKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDialogElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeStagedLinkedContext();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusableElements = Array.from(
        stagedLinkedContextDialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true');
      if (focusableElements.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusableElements[0];
      const last = focusableElements[focusableElements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [closeStagedLinkedContext],
  );

  useEffect(() => {
    if (showStagedLinkedContext) {
      stagedLinkedContextDialogRef.current
        ?.querySelector<HTMLElement>('[data-testid="linked-context-close"]')
        ?.focus();
    } else if (stagedLinkedContextWasOpenRef.current) {
      stagedLinkedContextTriggerRef.current?.focus();
    }
    stagedLinkedContextWasOpenRef.current = showStagedLinkedContext;
  }, [showStagedLinkedContext]);

  return (
    <div className={styles.composeContainer}>
      <button
        className={styles.backBtn}
        onClick={() => navigate('/backlog')}
        type="button"
        {...{ 'data-testid': 'interview-compose-back' }}
      >
        ← Back
      </button>

      <div className={styles.composeInner}>
        <h1 className={styles.composeHeading}>What would you like to interview about?</h1>

        {usesGuidedInterviewPhases(resolvedSkillPath ?? grillSkill?.path) && (
          <InterviewPhaseBar progress={previewInterviewPhaseProgress()} layout="compose" />
        )}

        <div className={styles.composePills}>
          {selectedProject && (
            <span className={styles.composePill}>
              <svg viewBox="0 0 12 12" fill="currentColor">
                <rect x="1" y="1" width="4" height="4" rx="0.5" />
                <rect x="7" y="1" width="4" height="4" rx="0.5" />
                <rect x="1" y="7" width="4" height="4" rx="0.5" />
                <rect x="7" y="7" width="4" height="4" rx="0.5" />
              </svg>
              {selectedProject}
            </span>
          )}

          {resolvedRepoName ? (
            <span className={styles.composePill}>
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="1,3 4,6 1,9" /><line x1="5" y1="9" x2="11" y2="9" />
              </svg>
              {resolvedRepoName}
            </span>
          ) : null}

          {interviewSkillOptions.length === 0 && (
            <span className={`${styles.composePill} ${grillSkill ? styles.composePillSkill : styles.composePillError}`}>
              {grillSkill ? `✨ ${grillSkill.name}` : '⚠ No interview skill configured'}
            </span>
          )}
          {interviewSkillOptions.length === 1 && (
            <span className={`${styles.composePill} ${styles.composePillSkill}`}>
              ✨ {interviewSkillOptions[0].friendlyName}
            </span>
          )}
          {interviewSkillOptions.length >= 2 && (
            <span className={`${styles.composePill} ${styles.composePillSelect} ${styles.composePillSkill}`}>
              <span className={styles.composePillSelectLabel}>
                ✨ {selectedSkillOption?.friendlyName ?? 'Select skill…'}
              </span>
              <select
                className={styles.composePillSelectEl}
                value={selectedSkillOption?.path ?? ''}
                onChange={(e) => {
                  const opt = interviewSkillOptions.find((o) => o.path === e.target.value);
                  if (opt) setSelectedSkillOption(opt);
                }}
                disabled={isSending}
                {...{ 'data-testid': 'interview-skill-select' }}
              >
                {interviewSkillOptions.map((opt) => (
                  <option key={opt.path} value={opt.path}>{opt.friendlyName}</option>
                ))}
              </select>
              <svg className={styles.composePillChevron} viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M1.5 3L4 5.5L6.5 3" />
              </svg>
            </span>
          )}
        </div>

        <div className={styles.composeInputBox}>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.pdf,.docx,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
            className={styles.fileInput}
            onChange={handleAttachmentChange}
            disabled={isSending}
            {...{ 'data-testid': 'interview-compose-file-input' }}
          />
          <div className={styles.composeTitleRow}>
            <label className={styles.composeTitleLabel} htmlFor="interview-title">
              Title <span className={styles.composeTitleRequired}>*</span>
            </label>
            <input
              ref={titleInputRef}
              id="interview-title"
              className={`${styles.composeTitleInput} ${titleTouched && !title.trim() ? styles.composeTitleInputError : ''}`}
              value={title}
              onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }}
              onBlur={() => setTitleTouched(true)}
              placeholder="Give this interview a short, descriptive name"
              disabled={isSending}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  textareaRef.current?.focus();
                }
              }}
              {...{ 'data-testid': 'interview-compose-title' }}
            />
            {titleTouched && !title.trim() && (
              <span className={styles.composeTitleErrorMsg}>A title is required</span>
            )}
          </div>
          <textarea
            ref={textareaRef}
            className={styles.composeTextarea}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={(event) => {
              applyPastedFiles(event, (files) => { void addFiles(files); });
            }}
            placeholder="Describe what you'd like to explore in this interview… (Enter to send, Shift+Enter for new line)"
            rows={3}
            disabled={isSending}
            {...{ 'data-testid': 'interview-compose-message' }}
          />
          {attachments.length > 0 && (
            <div className={styles.attachmentList}>
              {attachments.map((a) => (
                <span key={a.id} className={styles.attachmentChip}>
                  <span className={styles.attachmentName}>{a.name}</span>
                  <span className={styles.attachmentSize}>{formatAttachmentSize(a.size)}</span>
                  <button
                    type="button"
                    className={styles.attachmentRemove}
                    onClick={() => removeAttachment(a.id)}
                    disabled={isSending}
                    aria-label={`Remove ${a.name}`}
                    {...{ 'data-testid': `interview-attachment-remove-${a.id}` }}
                  >×</button>
                </span>
              ))}
            </div>
          )}
          {stagedBrainstorm && (
            <div className={styles.attachmentList}>
              <span className={styles.attachmentChip} {...{ 'data-testid': 'interview-compose-brainstorm-chip' }}>
                <span className={styles.attachmentSize}>Brainstorm</span>
                <span className={styles.attachmentName}>{stagedBrainstorm.label}</span>
                <button
                  type="button"
                  className={styles.attachmentRemove}
                  onClick={() => setStagedLinkedContext((current) => current.filter((selection) => selection !== stagedBrainstorm))}
                  disabled={isSending}
                  aria-label={`Remove linked brainstorm ${stagedBrainstorm.label}`}
                  {...{ 'data-testid': 'interview-compose-brainstorm-chip-remove' }}
                >×</button>
              </span>
            </div>
          )}
          {brainstormSessionId && brainstormSource.isError && (
            <div className={styles.attachmentError} role="alert" {...{ 'data-testid': 'interview-compose-brainstorm-error' }}>
              We could not load the brainstorm. You can still start the interview without it.
            </div>
          )}
          {attachmentError && <div className={styles.attachmentError}>{attachmentError}</div>}
          {sendError && <div className={styles.composeError}>{sendError}</div>}
          {speech.speechError && <div className={styles.speechError}>{speech.speechError}</div>}
          <div className={styles.inputActions}>
            <button
              className={styles.attachBtn}
              onClick={() => fileInputRef.current?.click()}
              type="button"
              aria-label="Attach files"
              title="Attach files or paste a screenshot (Ctrl+V)"
              disabled={isSending}
              {...{ 'data-testid': 'interview-compose-attach' }}
            >
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 10.5l5.2-5.2a3 3 0 114.2 4.2l-6.7 6.7a5 5 0 01-7.1-7.1l6.4-6.4" />
              </svg>
            </button>
            {selectedProject && (
              <button
                ref={stagedLinkedContextTriggerRef}
                className={`${styles.attachBtn} ${styles.linkedContextAttachBtn} ${stagedLinkedContext.length > 0 ? styles.linkedContextAttachBtnActive : ''}`}
                onClick={openStagedLinkedContext}
                type="button"
                aria-label="Select ADRs and Design Modules"
                aria-haspopup="dialog"
                aria-expanded={showStagedLinkedContext}
                title="Select ADRs and Design Modules for linked context"
                disabled={isSending}
                {...{
                  'data-testid': 'interview-compose-linked-context-trigger',
                }}
              >
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" />
                  <rect x="10.5" y="10.5" width="7" height="7" rx="1.5" />
                  <path d="M8 8l4 4" />
                </svg>
                {stagedLinkedContext.length > 0 && (
                  <span
                    className={styles.linkedContextAttachCount}
                    aria-hidden="true"
                    {...{
                      'data-testid': 'interview-compose-linked-context-count',
                    }}
                  >
                    {stagedLinkedContext.length}
                  </span>
                )}
              </button>
            )}
            <button
              className={`${styles.micBtn} ${speech.isListening ? styles.micBtnActive : ''}`}
              onClick={() => speech.toggle(input)}
              type="button"
              aria-label={speech.isListening ? 'Stop voice transcription' : 'Start voice transcription'}
              title={speech.isSpeechSupported
                ? (speech.isListening ? 'Stop listening' : 'Talk to transcribe into chat')
                : 'Speech recognition not supported in this browser'}
              disabled={!speech.isSpeechSupported || isSending}
              {...{ 'data-testid': 'interview-compose-microphone' }}
            >
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <rect x="7" y="2.5" width="6" height="10" rx="3" />
                <path d="M4.5 9.5v0.5a5.5 5.5 0 0 0 11 0v-0.5" />
                <path d="M10 15.5v2.5" />
                <path d="M7.5 18h5" />
              </svg>
            </button>
            <select
              className={styles.modelSelect}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={isSending}
              {...{ 'data-testid': 'interview-compose-model' }}
            >
              {modelsLoading || !availableModels?.length ? (
                <option value={model}>Loading models…</option>
              ) : (
                availableModels.map((m) => (
                  <option key={m.id} value={m.id}>{m.displayName}</option>
                ))
              )}
            </select>
            <button
              className={styles.sendBtn}
              onClick={() => void handleSend()}
              disabled={(!input.trim() && attachments.length === 0) || isSending || !resolvedRepoName || !title.trim() || (!resolvedSkillPath && !grillSkill) || !repoReadiness.isReady}
              type="button"
              aria-label="Start interview"
              {...{ 'data-testid': 'interview-compose-start' }}
            >
              {isSending ? (
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={styles.spinIcon}>
                  <path d="M13 3v4H9" /><path d="M13 7A6 6 0 1 1 9.5 2.5" />
                </svg>
              ) : (
                <svg viewBox="0 0 20 20" fill="currentColor">
                  <path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z" />
                </svg>
              )}
            </button>
          </div>
          {speech.isListening && (
            <div className={styles.speechStatus}>Listening… your speech is being transcribed.</div>
          )}
        </div>

        {!grillSkill && !resolvedSkillPath && skillConfig && interviewSkillOptions.length === 0 && (
          <div className={styles.composeError}>
            No interview skill is configured for this repo project. Please ask an admin to set the interview skill path in project settings.
          </div>
        )}
        {!repoReadiness.isReady && repoReadiness.message && (
          <div className={styles.composeError} {...{ 'data-testid': 'interview-compose-repo-not-ready' }}>
            {repoReadiness.message}
          </div>
        )}
        {(grillSkill || resolvedSkillPath) && (
          <p className={styles.composeHint}>
            Enter to send · Shift+Enter for new line · The <strong>{selectedSkillOption?.friendlyName ?? grillSkill?.name ?? 'Interview'}</strong> skill will guide this structured interview
          </p>
        )}
      </div>

      {showStagedLinkedContext && selectedProject && (
        <div
          className={styles.linkedContextOverlay}
          {...{
            'data-testid': 'interview-compose-linked-context-overlay',
          }}
        >
          <dialog
            open
            ref={stagedLinkedContextDialogRef}
            className={styles.linkedContextPanel}
            aria-modal="true"
            aria-label="Select ADRs and Design Modules"
            onKeyDown={handleStagedLinkedContextKeyDown}
            {...{
              'data-testid': 'interview-compose-linked-context-dialog',
            }}
          >
            <LinkedContextPicker
              mode="staged"
              project={selectedProject}
              canManage={can('interviews:manage')}
              interviewStatus="in_progress"
              stagedSelections={stagedLinkedContext}
              onStagedSelectionsChange={setStagedLinkedContext}
              onClose={closeStagedLinkedContext}
            />
          </dialog>
        </div>
      )}

      {showOwnerModal && (
        <SectionOwnerModal
          project={selectedProject}
          prototypeStageEnabled={prototypeStageEnabled}
          testCasesEnabled={testCasesEnabled}
          onConfirm={(selections) => {
            setShowOwnerModal(false);
            void handleCreateInterview(selections);
          }}
          onCancel={() => {
            setShowOwnerModal(false);
          }}
          isSubmitting={isSending}
          {...{ 'data-testid': 'interview-owner-modal' }}
        />
      )}
    </div>
  );
};

// ── Existing interview chat view ──────────────────────────────────────────────

export const ExistingInterviewView: React.FC<{ id: string }> = ({ id }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { can, userId, isAdmin, isSuperAdmin } = useAppShell();
  const linkedContextLocationState =
    location.state as ExistingInterviewLocationState | null;

  const { data: interview, isLoading, isError, error } = useInterview(id);
  const copyInterviewLinkEnabled = useFeatureFlag(
    'copy-interview-link',
    interview?.project,
  );
  const { projectRoles: interviewProjectRoles } = useMyPermissions(interview?.project);
  const isPlaybookInterview = Boolean(interview?.playbookRunId);
  const isBuildIntake = interview?.playbookProfileKey === BUILD_INTAKE_OPTION_KEY;
  const buildFlags = useFeatureFlags(isBuildIntake ? interview?.project ?? undefined : undefined);
  const referenceRepositoriesEnabled = useFeatureFlag(
    INTERVIEW_REFERENCE_REPOSITORIES_FLAG,
    interview?.project ?? undefined,
  );
  const {
    data: interviewBrief,
    isLoading: isBriefLoading,
  } = useInterviewBrief(id, isPlaybookInterview);
  const { data: skillConfig } = useProjectSkillConfig(interview?.project ?? null);
  const repoReadiness = useProjectRepositoryReadiness(
    skillConfig?.id ?? interview?.skillSettingsId,
    interview?.project ?? null,
  );
  const { data: globalDefaultModel } = useGlobalDefaultModel();
  const { data: availableModels, isLoading: modelsLoading } = useAvailableModels();

  const [input, setInput] = useState('');
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [model, setModel] = useState(DEFAULT_MODEL_ID);
  const [prdGenError, setPrdGenError] = useState<string | null>(null);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [wrapUpDismissed, setWrapUpDismissed] = useState(false);
  const [showSendConfirm, setShowSendConfirm] = useState(false);
  const [showLinkedContext, setShowLinkedContext] = useState(
    Boolean(linkedContextLocationState?.openLinkedContext),
  );
  // Answers submitted while a later agent message still has an unanswered
  // choice question. Held client-side (not sent to the agent) until the last
  // outstanding visible question is answered, then combined into one send so
  // the agent only runs once per human reply. Lost on reload before the real
  // send completes — the user re-answers the held question in that case.
  const [heldChoiceAnswers, setHeldChoiceAnswers] = useState<
    ReadonlyArray<{ messageId: string; order: number; text: string }>
  >([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const activeQuestionRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const linkedContextTriggerRef = useRef<HTMLButtonElement>(null);
  const linkedContextPanelRef = useRef<HTMLDialogElement>(null);
  const linkedContextWasOpenRef = useRef(false);

  const updateStatus = useUpdateInterviewStatus();
  const updateTitle = useUpdateInterviewTitle();
  const updatePhaseAssignments = useUpdateInterviewPhaseAssignments();
  const { data: phaseUsers = [] } = useActiveUsers(interview?.project);
  const startChat = useStartChat();
  const createPrd = useCreatePrd();
  const deleteInterview = useDeleteInterview();
  const saveInterviewBrief = useSaveInterviewBrief();
  const draftInterviewBrief = useDraftInterviewBrief();
  const approveInterviewBrief = useApproveInterviewBrief();

  const { data: prdRepos = [] } = useSkillRepos(interview?.project ?? null);
  const prdRepoInfo = prdRepos.find((r) => r.name === (skillConfig?.skillRepo ?? interview?.repo));
  // Use admin-configured branch if available; otherwise fall back to repo's defaultBranch
  const resolvedPrdRepo = skillConfig?.skillRepo ?? interview?.repo ?? null;
  const resolvedPrdBranch = skillConfig?.skillBranch ?? prdRepoInfo?.defaultBranch ?? 'main';
  const { data: skills = [] } = useSkillList(
    interview?.project ?? null,
    resolvedPrdRepo,
    resolvedPrdBranch,
    skillConfig?.skillProvider,
  );
  const toPrdSkill = skillConfig?.prdSkillPath
    ? skills.find((s) => s.path === skillConfig.prdSkillPath)
    : skills.find((s) => s.name === 'to-prd');

  const {
    attachments,
    attachmentError,
    addFiles,
    removeAttachment,
    clearAttachments,
  } = useChatAttachments();

  const speech = useSpeechInput(useCallback((text: string) => setInput(text), []));

  const {
    data: chatThread,
    isLoading: isChatThreadLoading,
    isError: isChatThreadError,
  } = useChatThread(interview?.chatThreadId ?? null);

  const harnessArea = isBuildIntake ? 'build-intake' : 'interview';
  const session = useAgentChatSession(interview?.chatThreadId ?? null, {
    area: harnessArea,
    harnessArea,
    projectId: interview?.project ?? null,
    initialMessages: chatThread?.messages,
    initialStatus: chatThread?.status,
    initialActiveRunId: chatThread?.activeRunId,
    enablePreparationState: interview?.status === 'in_progress',
    beforeSend: () => {
      if (!repoReadiness.isReady) {
        throw new Error(repoReadiness.message ?? 'Repository is not ready');
      }
    },
  });

  const {
    messages,
    visibleMessages: visibleMessagesForContext,
    streamingText,
    isRunning,
    isSending,
    isRetrying,
    progressLabel,
    progressPhase,
    isPreparing: isPreparingInterview,
    hasPreparationError,
    isInteractionBusy,
    sendError,
    clearSendError,
    showTypingIndicator,
  } = session;

  const isAgentProcessing = isRunning || isSending || session.isAwaitingAgentResponse;
  const resumeGate = useGroundingResumeGate(
    'interview',
    interview?.id ?? id,
    interview?.project ?? null,
    isRunning,
  );
  const draftAttachmentChars = attachments.reduce((sum, a) => sum + a.content.length, 0);
  const contextEstimate = useContextEstimate(
    visibleMessagesForContext, input, streamingText, model, draftAttachmentChars,
  );

  // @feature-flag:skill-learning
  const feedbackAccess = useWorkflowEvaluationAccess(interview?.project);
  const usesPhaseFeedback = feedbackAccess.canView
    && interview?.status === 'in_progress'
    && !isPlaybookInterview
    && usesGuidedInterviewPhases(chatThread?.kickoff.skillPath);
  const phaseFeedbackVersion = messages[messages.length - 1]?.id;
  const phaseFeedbackQuery = (phase: 1 | 2 | 3, enabled: boolean) => ({
    project: interview?.project,
    subjectType: 'interview_phase' as const,
    subjectId: interview?.id ?? '',
    stageKey: interviewPhaseStageKey(phase),
    includeOlderVersions: false,
    subjectVersion: phaseFeedbackVersion,
    enabled,
  });
  const phase1Feedback = useWorkflowEvaluationEvents(phaseFeedbackQuery(1, usesPhaseFeedback));
  const phase2Feedback = useWorkflowEvaluationEvents(phaseFeedbackQuery(2, usesPhaseFeedback));
  const phase3Feedback = useWorkflowEvaluationEvents(phaseFeedbackQuery(3, usesPhaseFeedback));
  const [technicalFeedbackOpen, setTechnicalFeedbackOpen] = useState(false);
  const messageFeedback = useWorkflowMessageFeedback({
    project: interview?.project,
    surface: 'interview',
    subjectId: interview?.id ?? '',
    enabled: feedbackAccess.canSubmit,
  });
  const putMessageFeedback = usePutWorkflowMessageFeedback({
    project: interview?.project,
    surface: 'interview',
    subjectId: interview?.id ?? '',
  });

  useEffect(() => {
    const resolved = chatThread?.kickoff.model ?? interview?.model;
    if (resolved) {
      setModel(resolveAvailableModelId(resolved, availableModels ?? []));
    }
  }, [chatThread?.id, interview?.id, availableModels]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (streamingText) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      return;
    }
    // Keep the open question at the top of the transcript so its options use
    // the pane, instead of pinning the bottom of a tall card under the composer.
    if (activeQuestionRef.current) {
      activeQuestionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const openLinkedContext = useCallback(() => {
    setShowLinkedContext(true);
  }, []);

  const closeLinkedContext = useCallback(() => {
    setShowLinkedContext(false);
  }, []);

  const handleLinkedContextPanelKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDialogElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeLinkedContext();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusableElements = Array.from(
        linkedContextPanelRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true');
      if (focusableElements.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusableElements[0];
      const last = focusableElements[focusableElements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    },
    [closeLinkedContext],
  );

  useEffect(() => {
    if (showLinkedContext) {
      const closeControl =
        linkedContextPanelRef.current?.querySelector<HTMLElement>(
          '[data-testid="linked-context-close"], button[aria-label="Close linked context"]',
        );
      closeControl?.focus();
    } else if (linkedContextWasOpenRef.current) {
      linkedContextTriggerRef.current?.focus();
    }
    linkedContextWasOpenRef.current = showLinkedContext;
  }, [showLinkedContext]);

  const sendMessageToAgent = useCallback(async (
    text: string,
    includeDraftAttachments: boolean,
  ) => {
    const outgoingAttachments = includeDraftAttachments ? attachments : [];
    if (
      (!text && outgoingAttachments.length === 0)
      || isInteractionBusy
      || !interview?.chatThreadId
      || resumeGate.composerBlocked
    ) return;

    if (speech.isListening) speech.stop();
    setInput('');
    clearSendError();
    await session.send(text || 'Please use the attached files as context.', {
      attachments: outgoingAttachments,
      model,
    });
    if (includeDraftAttachments) clearAttachments();
  }, [
    attachments,
    clearAttachments,
    clearSendError,
    isInteractionBusy,
    interview?.chatThreadId,
    model,
    resumeGate.composerBlocked,
    session,
    speech,
  ]);

  const handleSend = useCallback(async () => {
    const text = input.trim();
    if (!text && attachments.length === 0) return;
    await sendMessageToAgent(text, true);
  }, [attachments.length, input, sendMessageToAgent]);

  const handleRetryLast = useCallback(() => {
    void session.retryFailedRun();
  }, [session]);

  const handleAttachmentChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    await addFiles(e.currentTarget.files);
    e.currentTarget.value = '';
  }, [addFiles]);

  const handleStatusChange = useCallback(async (newStatus: InterviewStatus) => {
    await updateStatus.mutateAsync({ id, status: newStatus });
  }, [id, updateStatus]);

  const handleSaveBrief = useCallback(async (sections: InterviewBriefSections) => {
    await saveInterviewBrief.mutateAsync({ interviewId: id, sections });
  }, [id, saveInterviewBrief]);

  const handleDraftBrief = useCallback(async () => {
    await draftInterviewBrief.mutateAsync(id);
  }, [draftInterviewBrief, id]);

  const handleApproveBrief = useCallback(async () => {
    await approveInterviewBrief.mutateAsync(id);
  }, [approveInterviewBrief, id]);

  const startTitleEdit = useCallback(() => {
    if (!interview) return;
    setEditTitle(interview.title);
    setIsEditingTitle(true);
  }, [interview]);

  const commitTitleEdit = useCallback(async () => {
    if (!editTitle.trim()) {
      setIsEditingTitle(false);
      return;
    }
    await updateTitle.mutateAsync({ id, title: editTitle.trim() });
    setIsEditingTitle(false);
  }, [id, editTitle, updateTitle]);

  const handleTitleKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') void commitTitleEdit();
    if (e.key === 'Escape') setIsEditingTitle(false);
  }, [commitTitleEdit]);

  const handleGeneratePrd = useCallback(async (groundingPolicy: PipelinePinPolicy = 'inherit') => {
    if (!interview) return;
    try {
      // Build a transcript from the interview conversation so the /to-prd skill has full context
      const transcriptLines: string[] = ['# Interview Transcript', ''];
      for (const msg of messages) {
        if (msg.role === 'user' && msg.text !== 'Begin.') {
          transcriptLines.push(`**User:** ${msg.text}`, '');
        } else if (msg.role === 'agent') {
          transcriptLines.push(`**Agent:** ${msg.text}`, '');
        }
      }
      const transcript = transcriptLines.join('\n');

      // Resolve the to-prd skill path; fall back to the convention if not in the skill list yet
      const skillPath = toPrdSkill?.path ?? '.cursor/skills/to-prd/SKILL.md';

      // Create the row and watcher before starting the agent so kickoff is
      // deterministic and output cannot beat PRD persistence.
      const prdModel = skillConfig?.prdModel ?? globalDefaultModel?.value ?? DEFAULT_MODEL_ID;
      const threadResult = await startChat.mutateAsync({
        kickoff: {
          project: interview.project,
          repo: resolvedPrdRepo ?? interview.repo,
          branch: resolvedPrdBranch,
          skillProvider: skillConfig?.skillProvider ?? undefined,
          skillPath,
          transcript,
          model: prdModel,
          skillSettingsId: interview.skillSettingsId ?? skillConfig?.id ?? undefined,
        },
        skipAutoKickoff: true,
      });

      const prdResult = await createPrd.mutateAsync({
        interviewId: id,
        chatThreadId: threadResult.threadId,
        title: interview.title,
        model: prdModel,
        kickoffGeneration: true,
        groundingPolicy,
      });
      navigate(`/backlog/prd/${prdResult.prdId}`);
    } catch (err: unknown) {
      trackException(err instanceof Error ? err : new Error(String(err)), {
        context: 'interview.generatePrd',
        interviewId: id,
      });
      const msg = err instanceof Error ? err.message : 'Failed to generate PRD';
      setPrdGenError(msg);
    }
  }, [
    createPrd,
    globalDefaultModel?.value,
    id,
    interview,
    messages,
    navigate,
    resolvedPrdBranch,
    resolvedPrdRepo,
    skillConfig?.id,
    skillConfig?.prdModel,
    skillConfig?.skillProvider,
    startChat,
    toPrdSkill,
  ]);

  const requestGeneratePrd = useCallback(() => {
    void handleGeneratePrd('inherit');
  }, [handleGeneratePrd]);

  if (isLoading) {
    return (
      <div className={styles.loadingState} role="status" aria-busy="true" aria-label="Loading interview">
        <ApexLoader size={72} />
        <div className={styles.loadingLabel}>Loading interview…</div>
      </div>
    );
  }
  if (isError || !interview) {
    const status = interviewLoadHttpStatus(error);
    if (status === 403 || status === 404) {
      return <InterviewUnavailableState />;
    }
    return <div className={styles.errorState}>Interview not found.</div>;
  }

  const visibleMessages = messages.filter((m) =>
    !(m.role === 'user' && m.text === 'Begin.') &&
    m.toolName !== '_reasoning' && m.toolName !== '_thinking'
  );
  const canManage = can('interviews:manage');
  const isAuthor = interview.authorId === userId;
  const isSectionOwner = Boolean(userId) && [
    interview.prdOwnerId,
    interview.designDocOwnerId,
    interview.designPrototypeOwnerId,
    interview.testCaseOwnerId,
  ].includes(userId);
  const isInterviewParticipant = isSectionOwner || [
    interview.discoveryAssigneeId,
    interview.deliveryAssigneeId,
    interview.technicalAssigneeId,
  ].includes(userId);
  const isInterviewAdmin = isAdmin || can('admin:roles');
  const isInterviewProjectAdmin = isAdmin || interviewProjectRoles.includes('admin');
  const canCompleteInterview = isAuthor || isSectionOwner || isInterviewProjectAdmin;
  const isReadOnlyViewer = !isAuthor && !isInterviewParticipant && !isInterviewAdmin;
  const canAssignPhases = isAuthor || isInterviewAdmin;
  const isStatusLocked = interview.status !== 'in_progress';
  const visibleStreamingText = streamingText
    ? stripBuildIntakeMarkers(stripInterviewPhaseMarkers(streamingText))
    : '';
  let buildIntakePaused = false;
  // @feature-flag:build-from-prompt start winner=enabled
  if (isBuildIntake && !buildFlags.isLoading && !buildFlags.flags[BUILD_FROM_PROMPT_FLAG]) {
    // @feature-flag:build-from-prompt disabled-start
    buildIntakePaused = true;
    // @feature-flag:build-from-prompt disabled-end
  }
  // @feature-flag:build-from-prompt enabled-start
  // Enabled projects keep the intake composer open.
  // @feature-flag:build-from-prompt enabled-end
  // @feature-flag:build-from-prompt end
  const isChatLocked = isReadOnlyViewer || isStatusLocked || buildIntakePaused;

  // @feature-flag:skill-learning
  const baUserId = interview.discoveryAssigneeId ?? interview.authorId;
  const technicalUserId = interview.technicalAssigneeId ?? interview.authorId;
  const reviewerName = (reviewerId: string, assignedName: string | undefined, fallback: string) => {
    if (reviewerId === userId) return 'you';
    return (reviewerId === interview.authorId ? interview.authorName : assignedName) ?? fallback;
  };
  const baName = reviewerName(baUserId, interview.discoveryAssigneeName, 'the BA');
  const technicalName = reviewerName(technicalUserId, interview.technicalAssigneeName, 'the technical reviewer');
  const persistedAgentTexts = messages.filter((m) => m.role === 'agent').map((m) => m.text);
  const feedbackGate = usesPhaseFeedback && !isSuperAdmin
    ? interviewFeedbackGate({
      startedPhases: startedInterviewPhases(persistedAgentTexts),
      deliveryComplete: deriveInterviewPhaseProgress(persistedAgentTexts).steps[1].state === 'complete',
      baUserId,
      technicalUserId,
      feedback: {
        1: phase1Feedback.isError ? undefined : phase1Feedback.data,
        2: phase2Feedback.isError ? undefined : phase2Feedback.data,
        3: phase3Feedback.isError ? undefined : phase3Feedback.data,
      },
    })
    : null;
  const isBaFeedbackLocked = !isChatLocked && Boolean(feedbackGate?.chatLockedForBa);
  const isComposerLocked = isChatLocked || isBaFeedbackLocked;
  const baPhaseLabels = (feedbackGate?.baPhasesMissing ?? [])
    .map((phase) => INTERVIEW_FEEDBACK_PHASE_LABEL[phase])
    .join(' and ');
  const showTechnicalFeedbackPrompt = !isChatLocked
    && feedbackAccess.canSubmit
    && userId === technicalUserId
    && Boolean(feedbackGate?.technicalMissing);
  const completeWaitingOn = [
    ...(baPhaseLabels ? [`${baName} to rate ${baPhaseLabels}`] : []),
    ...(feedbackGate?.technicalMissing ? [`${technicalName} to rate Technical`] : []),
  ];
  const completeBlockedReason = feedbackGate?.completeBlocked
    ? `Waiting for ${completeWaitingOn.join(', and ')}.`
    : null;
  const myMessageRatings = new Map(
    (messageFeedback.data?.entries ?? []).map((entry) => [entry.messageId, entry.rating as InterviewMessageRating]),
  );
  const showMessageThumbs = feedbackAccess.canSubmit && !isReadOnlyViewer;

  const isGuidedInterview = usesGuidedInterviewPhases(
    chatThread?.kickoff.skillPath,
  );

  // Pre-compute cumulative question offset for each assistant message so Q-numbers
  // are globally sequential across the whole conversation rather than restarting at 1
  // for each agent reply.
  let runningQCount = 0;
  const messageQOffsets = new Map<string, number>();
  const messageChoiceBlocks = new Map<string, ChoiceBlock[]>();
  for (const msg of visibleMessages) {
    if (msg.role === 'agent') {
      messageQOffsets.set(msg.id, runningQCount);
      const parts = parseAgentMessage(msg.text);
      const blocks = parts.filter((p): p is ChoiceBlock => p.type === 'choices');
      messageChoiceBlocks.set(msg.id, blocks);
      runningQCount += blocks.length;
    }
  }

  // Layout only: messages after the latest user reply render full-width.
  let lastUserMsgIndex = -1;
  visibleMessages.forEach((m, i) => {
    if (m.role === 'user') lastUserMsgIndex = i;
  });

  // An agent message's choice block is answered only once a *later* user
  // message actually quotes its question text (via `formatChoiceAnswers`'s
  // `Q{n} · {question}` line) or its answer is held locally pending send.
  // A later user message merely existing is not enough — it may answer a
  // different, more recently asked question (see choiceAnswerMatching.ts).
  const isChoiceMessageAnswered = (candidateId: string, candidateIndex: number): boolean => {
    const blocks = messageChoiceBlocks.get(candidateId);
    if (!blocks || blocks.length === 0) return false;
    if (heldChoiceAnswers.some((held) => held.messageId === candidateId)) return true;
    const laterUserTexts = visibleMessages
      .slice(candidateIndex + 1)
      .filter((m) => m.role === 'user')
      .map((m) => m.text);
    return choiceBlocksAnsweredByLaterMessages(blocks, laterUserTexts);
  };

  return (
    <div className={styles.container}>
      <div
        className={`${styles.header} ${
          isGuidedInterview ? styles.headerCompact : ''
        }`}
      >
        <div className={styles.headerLeft}>
          <button
            className={styles.backBtn}
            onClick={() => navigate('/backlog')}
            type="button"
            {...{ 'data-testid': 'interview-back' }}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 3L5 8l5 5" />
            </svg>
            <span className={styles.backBtnLabel}>Back</span>
          </button>

          <div className={styles.titleBlock}>
            <div className={styles.titleRow}>
              {isEditingTitle ? (
                <input
                  ref={titleInputRef}
                  className={styles.titleInput}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  onBlur={() => void commitTitleEdit()}
                  onKeyDown={handleTitleKeyDown}
                  {...{ 'data-testid': 'interview-title-input' }}
                />
              ) : (
                <h1
                  className={styles.title}
                  onClick={canManage ? startTitleEdit : undefined}
                  title={canManage ? 'Click to rename' : undefined}
                  {...{ 'data-testid': 'interview-title' }}
                >
                  {interview.title}
                </h1>
              )}
              <span
                className={`${styles.badge} ${badgeClass(interview.status)}`}
                {...{ 'data-testid': 'interview-status-badge' }}
              >
                {badgeLabel(interview.status)}
              </span>
            </div>
            <div className={styles.titleMeta}>
              <span>{interview.repo}</span>
              {interview.project !== interview.repo && (
                <>
                  <span className={styles.titleMetaSep}>/</span>
                  <span>{interview.project}</span>
                </>
              )}
              {interview.model && (
                <>
                  <span className={styles.titleMetaSep}>·</span>
                  <span>{interview.model} model</span>
                </>
              )}
              {interview.effort && (
                <>
                  <span className={styles.titleMetaSep}>·</span>
                  <span>Effort: {effortLabel(interview.effort)}</span>
                </>
              )}
            </div>
            <ArtifactUsageStrip
              endpoint={`/api/interviews/${interview.id}/usage`}
              visible={Boolean(interview.id)}
            />
            {!isBuildIntake && (interview.prdOwnerName || interview.designDocOwnerName || interview.designPrototypeOwnerName || interview.testCaseOwnerName) && (
              <div className={styles.ownerChips} {...{ 'data-testid': 'interview-owner-chips' }}>
                {interview.prdOwnerName && (
                  <span className={styles.ownerChip} {...{ 'data-testid': 'interview-owner-chip-prd' }}>
                    PRD: {interview.prdOwnerName}
                  </span>
                )}
                {interview.designDocOwnerName && (
                  <span className={styles.ownerChip} {...{ 'data-testid': 'interview-owner-chip-design-doc' }}>
                    Design Doc: {interview.designDocOwnerName}
                  </span>
                )}
                {interview.designPrototypeOwnerName && (
                  <span className={styles.ownerChip} {...{ 'data-testid': 'interview-owner-chip-prototype' }}>
                    Design Prototype: {interview.designPrototypeOwnerName}
                  </span>
                )}
                {interview.testCaseOwnerName && (
                  <span className={styles.ownerChip} {...{ 'data-testid': 'interview-owner-chip-qa' }}>
                    QA: {interview.testCaseOwnerName}
                  </span>
                )}
              </div>
            )}
            {interview.prds.length > 0 && (
              <div className={styles.titlePrdLinks}>
                {interview.prds.map((prd) => (
                  <button
                    key={prd.id}
                    className={styles.prdLinkChip}
                    onClick={() => navigate(`/backlog/prd/${prd.id}`)}
                    type="button"
                    title={`View PRD: ${prd.title}`}
                    {...{ 'data-testid': `interview-prd-link-${prd.id}` }}
                  >
                    <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="2" y="1" width="10" height="12" rx="1.5" />
                      <path d="M4.5 4.5h5M4.5 7h5M4.5 9.5h3" />
                    </svg>
                    {prd.title}
                    <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ width: 8, height: 8, opacity: 0.6 }}>
                      <path d="M2 8L8 2M5 2h3v3" />
                    </svg>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className={styles.headerRight}>
          {!isBuildIntake && (
            <button
              ref={linkedContextTriggerRef}
              className={styles.actionBtn}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={showLinkedContext}
              onClick={openLinkedContext}
              {...{ 'data-testid': 'interview-linked-context-trigger' }}
            >
              Linked Context
            </button>
          )}
          {(canManage || canCompleteInterview) && (
            <div className={styles.actions}>
              {canCompleteInterview && interview.status === 'in_progress' && !isPlaybookInterview && !isBuildIntake && (
                <button
                  className={styles.actionBtn}
                  onClick={() => void handleStatusChange('complete')}
                  disabled={updateStatus.isPending || Boolean(completeBlockedReason)}
                  type="button"
                  title={completeBlockedReason ?? 'Mark this interview as complete'}
                  {...{ 'data-testid': 'complete-interview-btn' }}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 8l3.5 3.5L13 4" />
                  </svg>
                  Complete
                </button>
              )}
              {/* @feature-flag:skill-learning */}
              {canCompleteInterview && completeBlockedReason && (
                <span className={styles.completeBlockedReason} {...{ 'data-testid': 'complete-interview-feedback-reason' }}>
                  {completeBlockedReason}
                </span>
              )}
              {canManage && interview.status === 'complete' && (
                <button
                  className={styles.actionBtn}
                  onClick={() => void handleStatusChange('in_progress')}
                  disabled={updateStatus.isPending || interview.prds.length > 0}
                  type="button"
                  title={interview.prds.length > 0 ? 'Cannot reopen — a PRD has already been generated' : 'Reopen this interview'}
                  {...{ 'data-testid': 'reopen-interview-btn' }}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M13 3v4H9" />
                    <path d="M13 7A6 6 0 1 1 9.5 2.5" />
                  </svg>
                  Reopen
                </button>
              )}
              {canManage && !isBuildIntake && (interview.status === 'in_progress' || interview.status === 'complete') && (
                <button
                  className={styles.actionBtnDanger}
                  onClick={() => void handleStatusChange('archived')}
                  disabled={updateStatus.isPending}
                  type="button"
                  title="Archive this interview"
                  {...{ 'data-testid': 'archive-interview-btn' }}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="5" width="12" height="9" rx="1" />
                    <path d="M2 5l1.5-3h9L14 5" />
                    <path d="M6 9h4" />
                  </svg>
                  Archive
                </button>
              )}
              {canCompleteInterview && !isBuildIntake && interview.status === 'complete' && (
                <button
                  className={styles.actionBtnPrimary}
                  onClick={requestGeneratePrd}
                  disabled={startChat.isPending || createPrd.isPending || interview.prds.length > 0}
                  type="button"
                  title={interview.prds.length > 0 ? 'A PRD has already been generated for this interview' : 'Generate a PRD from this interview'}
                  {...{ 'data-testid': 'generate-prd-btn' }}
                >
                  {startChat.isPending || createPrd.isPending ? (
                    <>
                      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={styles.spinIcon}>
                        <path d="M13 3v4H9" />
                        <path d="M13 7A6 6 0 1 1 9.5 2.5" />
                      </svg>
                      Creating…
                    </>
                  ) : (
                    <>
                      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="3" y="1" width="10" height="14" rx="1.5" />
                        <path d="M6 5h4M6 8h4M6 11h2" />
                      </svg>
                      Generate PRD
                    </>
                  )}
                </button>
              )}

              {canManage && (
              <button
                className={styles.actionBtnDanger}
                onClick={() => setShowDeleteModal(true)}
                disabled={deleteInterview.isPending}
                type="button"
                title="Delete this interview"
                {...{ 'data-testid': 'delete-interview-btn' }}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="2 4 4 4 14 4" />
                  <path d="M13 4l-.7 9.3A1 1 0 0 1 12.3 14H3.7a1 1 0 0 1-1-.7L2 4" />
                  <path d="M6.5 7v4M9.5 7v4" />
                  <path d="M5.5 4V2.7A.7.7 0 0 1 6.2 2h3.6a.7.7 0 0 1 .7.7V4" />
                </svg>
                Delete
              </button>
              )}
            </div>
          )}
          {isAuthor && (() => {
            // @feature-flag:copy-interview-link start winner=enabled
            if (!copyInterviewLinkEnabled) {
              // @feature-flag:copy-interview-link disabled-start
              return null;
              // @feature-flag:copy-interview-link disabled-end
            }
            // @feature-flag:copy-interview-link enabled-start
            return (
              <CopyInterviewLinkButton
                interviewId={interview.id}
                {...{ 'data-testid': 'copy-interview-link-btn' }}
              />
            );
            // @feature-flag:copy-interview-link enabled-end
            // @feature-flag:copy-interview-link end
          })()}
        </div>
      </div>

      {(sendError || session.lastFailure?.reason || prdGenError || (!repoReadiness.isReady && repoReadiness.message)) && (
        <div className={styles.sendError} {...{ 'data-testid': 'interview-repo-not-ready' }}>
          {sendError ?? session.lastFailure?.reason ?? prdGenError ?? repoReadiness.message}
          {(sendError || session.lastFailure?.reason || prdGenError) && (
            <button
              type="button"
              className={styles.sendErrorDismiss}
              onClick={() => { clearSendError(); setPrdGenError(null); }}
              aria-label="Dismiss error"
              {...{ 'data-testid': 'interview-dismiss-error' }}
            >×</button>
          )}
        </div>
      )}

      {isGuidedInterview
        && interview.playbookInterviewMode !== 'multi_agent_assisted' && (
        <InterviewPhaseBar
          progress={deriveInterviewPhaseProgress([
            ...messages.filter((message) => message.role === 'agent').map((message) => message.text),
            streamingText,
          ])}
          assignment={{
            users: phaseUsers,
            selectedIds: {
              discovery: interview.discoveryAssigneeId,
              delivery: interview.deliveryAssigneeId,
              technical: interview.technicalAssigneeId,
            },
            selectedNames: {
              discovery: interview.discoveryAssigneeName,
              delivery: interview.deliveryAssigneeName,
              technical: interview.technicalAssigneeName,
            },
            canAssign: canAssignPhases,
            pending: updatePhaseAssignments.isPending,
            error: updatePhaseAssignments.error?.message,
            onAssign: (phase, assignedUserId) => {
              updatePhaseAssignments.mutate({
                id: interview.id,
                phaseAssignments: phase === 'discovery'
                  ? { discoveryAssigneeId: assignedUserId || null }
                  : phase === 'delivery'
                    ? { deliveryAssigneeId: assignedUserId || null }
                    : { technicalAssigneeId: assignedUserId || null },
              });
            },
          }}
        />
      )}

      {isPlaybookInterview && isBuildIntake && <BuildBriefReview interviewId={id} project={interview.project} />}
      {isPlaybookInterview && !isBuildIntake && (
        <InterviewBriefReview
          brief={interviewBrief}
          isLoading={isBriefLoading}
          isDrafting={draftInterviewBrief.isPending}
          isSaving={saveInterviewBrief.isPending}
          isApproving={approveInterviewBrief.isPending}
          error={draftInterviewBrief.error?.message ?? saveInterviewBrief.error?.message ?? approveInterviewBrief.error?.message}
          onDraft={handleDraftBrief}
          onSave={handleSaveBrief}
          onApprove={handleApproveBrief}
        />
      )}

      <AgentHarnessPanel
        area={harnessArea}
        session={{
          ...session,
          snapshotLoaded:
            isPreparingInterview || hasPreparationError || Boolean(chatThread)
              ? true
              : session.snapshotLoaded,
        }}
        items={visibleMessages}
        testIdPrefix="interview"
        testIds={{
          root: 'interview-harness-panel',
          progress: 'interview-agent-processing',
          progressLabel: 'interview-progress-label',
          busy: 'chat-run-spinner',
          composer: 'interview-chat-composer',
          composerInput: 'interview-message-input',
          composerSend: 'interview-send-message',
          composerStop: 'interview-stop-agent',
        }}
        fallbackProgressLabel={friendlyChatProgressLabel(progressLabel, progressPhase)}
        draft={input}
        onDraftChange={setInput}
        onSend={(text) => {
          if (contextEstimate.isCritical) {
            setShowSendConfirm(true);
            return;
          }
          void sendMessageToAgent(text, true);
        }}
        onCancel={() => void session.cancel()}
        onRetry={() => handleRetryLast()}
        locked={isComposerLocked}
        renderTranscript={({ liveWorkBox }) => (
          <div className={styles.messages}>
            <div
              className={styles.messageList}
              {...(isBuildIntake ? { 'aria-live': 'polite' as const, 'aria-relevant': 'additions' as const } : {})}
            >
              {hasPreparationError && (
                <div className={styles.preparationState} role="alert">
                  <div className={styles.preparationErrorIcon}>!</div>
                  <h2 className={styles.preparationTitle}>Unable to prepare this interview</h2>
                  <p className={styles.preparationDetail}>
                    {chatThread?.lastError ?? 'Repository preparation was interrupted. Try sending your message again.'}
                  </p>
                </div>
              )}

              {isPreparingInterview && (
                <div
                  className={styles.preparationState}
                  {...{ 'data-testid': 'interview-preparation-state' }}
                >
                  <div className={styles.preparationSpinner} />
                  <h2 className={styles.preparationTitle}>Preparing your interview</h2>
                  <p
                    className={styles.preparationDetail}
                    role="status"
                    aria-live="polite"
                    {...{ 'data-testid': 'agent-run-status-label' }}
                  >
                    {progressPhase === 'queued' || progressPhase === 'dispatched' || progressLabel ? (
                      <AgentRunStatusText
                        progressPhase={progressPhase}
                        progressLabel={progressLabel}
                        showElapsedAndSteps={false}
                      />
                    ) : isChatThreadError ? (
                      'The interview service is reconnecting after a temporary interruption…'
                    ) : isChatThreadLoading ? (
                      'Connecting to the interview service…'
                    ) : (
                      friendlyChatProgressLabel(
                        'Getting the latest repository requirements so your interview starts with current context…',
                        'setup'
                      )
                    )}
                  </p>
                </div>
              )}

              {visibleMessages.map((msg, msgIndex) => {
                if (msg.role === 'tool') {
                  return (
                    <div key={msg.id} className={styles.messageBubbleTool}>→ {msg.text}</div>
                  );
                }
                if (msg.role === 'system') {
                  const isError = msg.text.startsWith('Error:');
                  if (isError && !isChatLocked) {
                    return (
                      <div key={msg.id} className={styles.systemErrorMsg}>
                        <span
                          className={styles.systemErrorText}
                          role="alert"
                          {...{ 'data-testid': 'chat-run-terminal' }}
                        >
                          {msg.text}
                        </span>
                        <button
                          className={styles.retryBtn}
                          onClick={() => handleRetryLast()}
                          disabled={isInteractionBusy || !session.retryableRunId}
                          type="button"
                          {...{ 'data-testid': 'interview-retry-message' }}
                        >
                          ↺ Try again
                        </button>
                      </div>
                    );
                  }
                  return <div key={msg.id} className={styles.messageBubbleSystem}>{msg.text}</div>;
                }
                if (msg.role === 'user') {
                  return (
                    <div key={msg.id} className={`${styles.messageBubble} ${styles.messageBubbleUser}`}>
                      {msg.text}
                    </div>
                  );
                }
                const harnessItem = msg as HarnessTranscriptItem;
                return (
                  <React.Fragment key={msg.id}>
                    {harnessItem.activity?.length || harnessItem.activityUnavailable ? (
                      <AgentThoughtProcess
                        items={harnessItem.activity}
                        isUnavailable={harnessItem.activityUnavailable}
                        testIdPrefix="interview"
                        testIds={{
                          drawer: 'interview-thought-process',
                          toggle: 'interview-thought-process-toggle',
                          thinking: `interview-saved-thinking-${msg.id}`,
                          steps: `interview-saved-steps-${msg.id}`,
                          toolGroup: `interview-saved-tool-group-${msg.id}`,
                        }}
                      />
                    ) : null}
                    <InterviewAgentMessage
                      text={msg.text}
                      onSend={(text) => {
                        if (isComposerLocked) return;
                        const order = messageQOffsets.get(msg.id) ?? msgIndex;
                        // Don't start a run while a later question is still open —
                        // hold this answer and send it together once the last
                        // outstanding visible question is actually answered.
                        const hasLaterUnanswered = visibleMessages.some((other, otherIndex) =>
                          otherIndex > msgIndex
                          && other.role === 'agent'
                          && (messageChoiceBlocks.get(other.id)?.length ?? 0) > 0
                          && !isChoiceMessageAnswered(other.id, otherIndex),
                        );
                        if (hasLaterUnanswered) {
                          setHeldChoiceAnswers((prev) => [
                            ...prev.filter((held) => held.messageId !== msg.id),
                            { messageId: msg.id, order, text },
                          ]);
                          return;
                        }
                        const combinedText = [
                          ...heldChoiceAnswers,
                          { messageId: msg.id, order, text },
                        ]
                          .sort((a, b) => a.order - b.order)
                          .map((held) => held.text)
                          .join('\n\n');
                        setHeldChoiceAnswers([]);
                        void sendMessageToAgent(combinedText, false);
                      }}
                      isRunning={isInteractionBusy}
                      questionOffset={messageQOffsets.get(msg.id) ?? 0}
                      interviewLocked={isComposerLocked}
                      actions={showMessageThumbs ? (
                        <InterviewMessageThumbs
                          messageId={msg.id}
                          rating={myMessageRatings.get(msg.id) ?? null}
                          disabled={isStatusLocked || putMessageFeedback.isPending}
                          onRate={(rating) => putMessageFeedback.mutate({ messageId: msg.id, rating })}
                        />
                      ) : undefined}
                      alreadyAnswered={isChoiceMessageAnswered(msg.id, msgIndex)}
                      fullWidth={msgIndex > lastUserMsgIndex}
                      anchorRef={msgIndex === visibleMessages.length - 1 ? activeQuestionRef : undefined}
                    />
                  </React.Fragment>
                );
              })}

              {!isPreparingInterview &&
                (showTypingIndicator || isRetrying || (session.activity?.length ?? 0) > 0) &&
                liveWorkBox}

              {visibleStreamingText && (
                <div
                  className={`${styles.messageBubble} ${styles.messageBubbleAssistant}`}
                  {...(isBuildIntake ? { 'aria-hidden': true } : {})}
                >
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{visibleStreamingText}</ReactMarkdown>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>
        )}
        slots={{
          composerAccessory: !isComposerLocked ? (
            <>
              {/* @feature-flag:skill-learning */}
              {showTechnicalFeedbackPrompt && (
                <div className={styles.technicalFeedbackPrompt} {...{ 'data-testid': 'interview-technical-feedback-prompt' }}>
                  <span>Rate the Technical phase before this interview can be completed.</span>
                  <button
                    type="button"
                    className={styles.technicalFeedbackToggle}
                    aria-expanded={technicalFeedbackOpen}
                    onClick={() => setTechnicalFeedbackOpen((open) => !open)}
                    {...{ 'data-testid': 'interview-technical-feedback-toggle' }}
                  >
                    {technicalFeedbackOpen ? 'Hide' : 'Rate Technical'}
                  </button>
                </div>
              )}
              {showTechnicalFeedbackPrompt && technicalFeedbackOpen && (
                <InterviewPhaseFeedbackPanel
                  project={interview.project}
                  interviewId={interview.id}
                  phases={[3]}
                  title="Rate the Technical phase"
                  intro="Your feedback improves the AI over time. The interview can be completed once you rate it."
                  testIdPrefix="interview-technical-feedback"
                  data-testid="interview-technical-feedback-panel"
                />
              )}
              <div className={styles.contextBar}>
                <div
                  className={styles.contextBarTrack}
                  title={`Estimated context: ${contextEstimate.estimatedTokens.toLocaleString()} / ${contextEstimate.contextLimit.toLocaleString()} tokens`}
                >
                  <div
                    className={`${styles.contextBarFill} ${contextEstimate.isCritical ? styles.contextBarFillCritical : contextEstimate.isWarning ? styles.contextBarFillWarn : ''}`}
                    style={{ width: `${contextEstimate.usagePercent}%` }}
                  />
                </div>
                <span className={`${styles.contextBarLabel} ${contextEstimate.isWarning ? styles.contextBarLabelWarn : ''}`}>
                  {contextEstimate.label} / {contextEstimate.contextLimit >= 1000 ? `${Math.round(contextEstimate.contextLimit / 1000)}k` : contextEstimate.contextLimit}
                  {contextEstimate.isWarning && ' ⚠'}
                </span>
              </div>

              {contextEstimate.isCritical && !isBuildIntake && (
                <div className={styles.wrapUpBannerCritical}>
                  <svg className={styles.wrapUpIcon} viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                  <div className={styles.wrapUpBody}>
                    <strong>Context window is nearly full.</strong> To ensure all your Q&amp;A is preserved in the PRD, we strongly recommend generating now.
                    {canCompleteInterview && (
                    <div className={styles.wrapUpActions}>
                      <button
                        className={styles.wrapUpGenerateBtn}
                        onClick={requestGeneratePrd}
                        disabled={startChat.isPending || createPrd.isPending || interview.prds.length > 0}
                        type="button"
                        {...{ 'data-testid': 'interview-context-generate-prd-critical' }}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="1" width="10" height="14" rx="1.5" />
                          <path d="M6 5h4M6 8h4M6 11h2" />
                        </svg>
                        Generate PRD Now
                      </button>
                    </div>
                    )}
                  </div>
                </div>
              )}

              {contextEstimate.isNearLimit && !contextEstimate.isCritical && !wrapUpDismissed && !isBuildIntake && (
                <div className={styles.wrapUpBannerWarn}>
                  <svg className={styles.wrapUpIcon} viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                  </svg>
                  <div className={styles.wrapUpBody}>
                    You've covered a lot of ground. Consider wrapping up the interview and generating your PRD to preserve all context.
                    <div className={styles.wrapUpActions}>
                      {canCompleteInterview && (
                      <button
                        className={styles.wrapUpGenerateBtn}
                        onClick={requestGeneratePrd}
                        disabled={startChat.isPending || createPrd.isPending || interview.prds.length > 0}
                        type="button"
                        {...{ 'data-testid': 'interview-context-generate-prd-warning' }}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="3" y="1" width="10" height="14" rx="1.5" />
                          <path d="M6 5h4M6 8h4M6 11h2" />
                        </svg>
                        Generate PRD Now
                      </button>
                      )}
                      <button
                        className={styles.wrapUpDismissBtn}
                        onClick={() => setWrapUpDismissed(true)}
                        type="button"
                        {...{ 'data-testid': 'interview-context-dismiss-warning' }}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : undefined,
        }}
        composer={{
          hideComposer: isComposerLocked,
          disabled:
            isPreparingInterview ||
            isSending ||
            (!session.isSteerSupported && isInteractionBusy) ||
            resumeGate.composerBlocked,
          placeholder: isPreparingInterview
            ? 'Preparing the latest requirements…'
            : isAgentProcessing
              ? (session.isSteerSupported ? 'Send a follow-up while the agent works…' : 'Agent is thinking…')
              : 'Continue the interview… (Enter to send)',
          allowEmptySend: true,
          textareaRef,
          attachments,
          attachmentError,
          onRemoveAttachment: removeAttachment,
          onAttachClick: isBuildIntake ? undefined : () => fileInputRef.current?.click(),
          onPasteFiles: isBuildIntake ? undefined : (files) => { void addFiles(files); },
          speech: isBuildIntake ? undefined : {
            isListening: speech.isListening,
            isSpeechSupported: speech.isSpeechSupported,
            speechError: speech.speechError,
            onToggle: () => speech.toggle(input),
          },
          model,
          models: availableModels,
          modelsLoading,
          onModelChange: setModel,
          onKeyDown: (event) => {
            if (
              event.key === 'Enter'
              && !event.shiftKey
              && !isRunning
              && contextEstimate.isCritical
              && (input.trim().length > 0 || attachments.length > 0)
            ) {
              event.preventDefault();
              setShowSendConfirm(true);
            }
          },
          fileInput: !isBuildIntake ? (
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".txt,.pdf,.docx,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
              className={styles.fileInput}
              onChange={handleAttachmentChange}
              disabled={isInteractionBusy || isSending}
              {...{ 'data-testid': 'interview-file-input' }}
            />
          ) : undefined,
          sendButton: (
            <div className={contextEstimate.isCritical ? styles.sendBtnCritical : undefined}>
              {showSendConfirm && (
                <div className={styles.sendConfirmOverlay}>
                  <div className={styles.sendConfirmText}>
                    The context window is nearly full. Sending more messages may degrade the agent&apos;s ability to process the conversation. Continue anyway?
                  </div>
                  <div className={styles.sendConfirmActions}>
                    <button
                      className={styles.sendConfirmNo}
                      onClick={() => setShowSendConfirm(false)}
                      type="button"
                      {...{ 'data-testid': 'interview-send-confirm-cancel' }}
                    >
                      Cancel
                    </button>
                    <button
                      className={styles.sendConfirmYes}
                      onClick={() => {
                        setShowSendConfirm(false);
                        void handleSend();
                      }}
                      type="button"
                      {...{ 'data-testid': 'interview-send-confirm-submit' }}
                    >
                      Send anyway
                    </button>
                  </div>
                </div>
              )}
              <button
                className={styles.sendBtn}
                onClick={() => {
                  if (contextEstimate.isCritical) {
                    setShowSendConfirm(true);
                  } else {
                    void handleSend();
                  }
                }}
                disabled={
                  (!input.trim() && attachments.length === 0)
                  || isInteractionBusy
                  || !repoReadiness.isReady
                  || resumeGate.composerBlocked
                }
                type="button"
                aria-label="Send"
                {...{ 'data-testid': 'interview-send-message' }}
              >
                <svg viewBox="0 0 20 20" fill="currentColor">
                  <path d="M10.894 2.553a1 1 0 00-1.788 0l-7 14a1 1 0 001.169 1.409l5-1.429A1 1 0 009 15.571V11a1 1 0 112 0v4.571a1 1 0 00.725.962l5 1.428a1 1 0 001.17-1.408l-7-14z" />
                </svg>
              </button>
            </div>
          ),
        }}
        {...{ 'data-testid': 'interview-harness-panel' }}
      />

      {buildIntakePaused ? (
        <div className={styles.lockedNotice} role="status" {...{ 'data-testid': 'build-intake-paused-notice' }}>
          <span>{BUILD_INTAKE_PAUSED_MESSAGE}</span>
        </div>
      ) : isChatLocked ? (
        <div className={styles.lockedNotice} {...{ 'data-testid': 'locked-notice' }}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="7" width="10" height="8" rx="1.5" />
            <path d="M5 7V5a3 3 0 0 1 6 0v2" />
          </svg>
          <span>
            {isReadOnlyViewer && interview.status === 'in_progress'
              ? "You are viewing another user's interview (read-only)."
              : interview.status === 'complete'
                ? <>This interview is complete and the chat is closed.{interview.prds.length > 0 ? ' View the linked PRD above.' : ''}</>
                : 'This interview is archived and the chat is read-only.'}
          </span>
          {interview.status === 'complete' && canManage && interview.prds.length === 0 && (
            <button
              className={styles.lockedReopenBtn}
              onClick={() => void handleStatusChange('in_progress')}
              disabled={updateStatus.isPending}
              type="button"
              {...{ 'data-testid': 'interview-locked-reopen' }}
            >
              Reopen
            </button>
          )}
        </div>
      ) : isBaFeedbackLocked ? (
        // @feature-flag:skill-learning
        userId === baUserId && feedbackAccess.canSubmit ? (
          <InterviewPhaseFeedbackPanel
            project={interview.project}
            interviewId={interview.id}
            phases={feedbackGate?.baPhasesMissing ?? []}
            title={`Rate ${baPhaseLabels} to continue`}
            intro="Delivery is done. The chat reopens once you rate each phase. Your feedback improves the AI over time."
            testIdPrefix="interview-ba-feedback"
            data-testid="interview-ba-feedback-panel"
          />
        ) : (
          <div className={styles.lockedNotice} {...{ 'data-testid': 'interview-ba-feedback-wait' }}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="7" width="10" height="8" rx="1.5" />
              <path d="M5 7V5a3 3 0 0 1 6 0v2" />
            </svg>
            <span>Waiting for {baName} to rate {baPhaseLabels}. The chat reopens after that.</span>
          </div>
        )
      ) : null}

      {showLinkedContext && (
        <div
          className={styles.linkedContextOverlay}
          {...{ 'data-testid': 'interview-linked-context-overlay' }}
        >
          <dialog
            open
            ref={linkedContextPanelRef}
            className={styles.linkedContextPanel}
            aria-modal="true"
            aria-label="Linked Context"
            onKeyDown={handleLinkedContextPanelKeyDown}
            {...{ 'data-testid': 'interview-linked-context-panel' }}
          >
            <LinkedContextPicker
              mode="persisted"
              project={interview.project}
              interviewId={interview.id}
              canManage={canManage}
              interviewStatus={interview.status}
              initialErrorText={
                linkedContextLocationState?.linkedContextInitialErrorText
              }
              onClose={closeLinkedContext}
            />
            {/* @feature-flag:interview-reference-repos start winner=enabled */}
            {referenceRepositoriesEnabled ? (
              /* @feature-flag:interview-reference-repos enabled-start */
              <InterviewReferenceRepositories
                interviewId={interview.id}
                canEdit={canManage && interview.status === 'in_progress'}
              />
              /* @feature-flag:interview-reference-repos enabled-end */
            ) : (
              /* @feature-flag:interview-reference-repos disabled-start */
              null
              /* @feature-flag:interview-reference-repos disabled-end */
            )}
            {/* @feature-flag:interview-reference-repos end */}
          </dialog>
        </div>
      )}

      {showDeleteModal && interview && (
        <ConfirmDeleteModal
          title="Delete Interview"
          itemName={interview.title}
          description="Are you sure you want to permanently delete the interview"
          isPending={deleteInterview.isPending}
          error={deleteInterview.error?.message}
          onConfirm={() => {
            deleteInterview.mutate(interview.id, {
              onSuccess: () => navigate('/backlog'),
            });
          }}
          onCancel={() => {
            deleteInterview.reset();
            setShowDeleteModal(false);
          }}
          {...{ 'data-testid': 'interview-delete-modal' }}
        />
      )}
    </div>
  );
};

// ── Router / entry point ──────────────────────────────────────────────────────

export const InterviewChatView: React.FC = () => {
  const location = useLocation();
  const { can, isInAnyGroup, permissionsLoaded } = useAppShell();
  const id = location.pathname.split('/').pop();

  if (id === 'new') {
    if (!permissionsLoaded) return null;
    if (!can('interviews:manage') || !isInAnyGroup(['BA', 'Manager', 'Product-Owner'])) {
      return <Navigate to="/backlog" replace />;
    }
    return <NewInterviewCompose />;
  }
  if (!id) return null;
  return <ExistingInterviewView id={id} />;
};

export default InterviewChatView;
