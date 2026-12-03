import type { BrainstormTurnSources } from '../../shared/types/brainstormSources';
import type { ChatMessage, ChatThread, ChatTurnSkill } from '../../shared/types/chat';
import type { HarnessAreaId } from '../../shared/types/chatHarness';
import type { FrozenHarnessSpec } from '../../shared/types/durableInteractiveTurn';
import type { InteractiveWorkflowClass } from '../../shared/types/interactiveWorkflow';
import * as areaProfiles from '../services/chatHarness/areaProfiles';
import * as chatHarnessRecreation from '../services/chatHarness/chatHarnessRecreation';
import {
  createDurableInteractiveTurnService,
  GroundingStillPreparingError,
} from '../services/durableInteractiveTurnService';
import type { PreparedDurableInteractiveTurn } from '../services/durableInteractiveTurnRepository';

jest.mock('../db/drizzle', () => ({ db: {} }));
jest.mock('../services/featureFlagService', () => ({
  isFeatureEnabled: jest.fn(),
}));
jest.mock('../services/telemetry', () => ({ trackEvent: jest.fn() }));

const THREAD_ID = '10000000-0000-4000-8000-000000000001';
const TURN_ID = '20000000-0000-4000-8000-000000000001';
const PRIOR_TURN_ID = '20000000-0000-4000-8000-000000000002';
const USER_ID = '40000000-0000-4000-8000-000000000001';
const SKILL_PATH = '.cursor/skills/grill-with-docs/SKILL.md';
const SKILL_CONTENT = '# Grill with docs\nAsk opening questions Q1 to Q5.';
const GROUNDING = {
  provider: 'github',
  project: 'project-1',
  repository: 'repo-1',
  sha: 'abc123',
  profileId: 'profile-1',
};

function message(role: 'user' | 'agent', text: string, index: number): ChatMessage {
  return {
    id: `message-${index}`,
    role,
    text,
    ts: `2026-10-07T15:2${index}:00.000Z`,
  } as ChatMessage;
}

function thread(
  messages: ChatMessage[],
  kickoffOverrides: Partial<ChatThread['kickoff']> = {},
  harnessArea?: HarnessAreaId,
): ChatThread {
  return {
    id: THREAD_ID,
    userId: USER_ID,
    ...(harnessArea ? { harnessArea } : {}),
    kickoff: {
      project: 'project-1',
      repo: 'repo-1',
      skillProvider: 'github',
      skillPath: SKILL_PATH,
      model: 'model-a',
      effort: 'low',
      ...kickoffOverrides,
    },
    messages,
    status: 'idle',
    workspaceDir: '/tmp/thread',
    flagged: false,
    createdAt: '2026-10-07T15:00:00.000Z',
    lastActivityAt: '2026-10-07T15:20:00.000Z',
  } as ChatThread;
}

async function admittedSpecification(
  messages: ChatMessage[],
  options: {
    workflowClass?: InteractiveWorkflowClass;
    kickoff?: Partial<ChatThread['kickoff']>;
    harnessArea?: HarnessAreaId;
    harness?: FrozenHarnessSpec;
    latestFullSummary?: chatHarnessRecreation.RecreationSummaryInput | null;
    turnSkill?: ChatTurnSkill;
    effort?: null;
    guided?: boolean;
    repositoryContext?: { contextContent: string | null; agentsContent: string | null };
    adoToolGrant?: boolean;
    backgroundGrounding?: boolean;
    interviewContext?: string | null;
    resolveGrounding?: jest.Mock;
    loadSkill?: jest.Mock;
    skillConfig?: Record<string, unknown> | null;
    resolveDeadlines?: jest.Mock;
    hasPinnedGrounding?: boolean;
    optionalGroundingWaitMs?: number;
    trackEvent?: jest.Mock;
    referenceSources?: BrainstormTurnSources | null;
    linkedContext?: string | null;
    /** Admits a turn with these messages first, on the same service. */
    priorTurnMessages?: ChatMessage[];
  } = {},
): Promise<PreparedDurableInteractiveTurn['specification']> {
  const repositoryAdmit = jest.fn(async (input: PreparedDurableInteractiveTurn) => ({
    turnId: input.turnId,
    runId: '50000000-0000-4000-8000-000000000001',
    status: 'queued' as const,
    interactiveClass: input.interactiveClass,
    idempotent: false,
  }));
  const service = createDurableInteractiveTurnService({
    repository: { admit: repositoryAdmit, retry: jest.fn() },
    attachmentStore: { upload: jest.fn() },
    resolveThreadAccess: jest
      .fn()
      .mockResolvedValueOnce({
        access: 'owner',
        thread: thread(
          options.priorTurnMessages ?? messages,
          options.kickoff,
          options.harnessArea,
        ),
      })
      .mockResolvedValue({
        access: 'owner',
        thread: thread(messages, options.kickoff, options.harnessArea),
      }),
    resolveSkillConfig: jest.fn().mockResolvedValue(
      'skillConfig' in options
        ? options.skillConfig
        : { interviewSkillOptions: [{ path: SKILL_PATH, friendlyName: 'Grill with docs' }] },
    ),
    loadSkill:
      options.loadSkill ??
      jest.fn().mockResolvedValue({ path: SKILL_PATH, content: SKILL_CONTENT }),
    resolveGrounding:
      options.resolveGrounding ?? jest.fn().mockResolvedValue(GROUNDING),
    hasPinnedGrounding: jest.fn().mockResolvedValue(options.hasPinnedGrounding ?? false),
    optionalGroundingWaitMs: options.optionalGroundingWaitMs ?? 3_000,
    trackEvent: options.trackEvent ?? jest.fn(),
    loadRepositoryContext: jest.fn().mockResolvedValue(options.repositoryContext ?? null),
    isGuidedInterviewEnabled: jest.fn().mockResolvedValue(options.guided ?? false),
    isBackgroundGroundingEnabled: jest
      .fn()
      .mockResolvedValue(options.backgroundGrounding ?? false),
    loadInterviewContext: jest.fn().mockResolvedValue(options.interviewContext ?? null),
    loadReferenceSources: jest.fn().mockResolvedValue(options.referenceSources ?? null),
    loadLinkedContext: jest.fn().mockResolvedValue(options.linkedContext ?? null),
    loadLatestFullSummary: jest
      .fn()
      .mockResolvedValue(options.latestFullSummary ?? null),
    stampThreadHarness: jest.fn().mockResolvedValue(true),
    resolveMaxviewCapability: jest.fn().mockResolvedValue('disabled'),
    resolveDeadlines:
      options.resolveDeadlines ??
      jest.fn(() => ({
        absoluteTurnMs: 1_200_000,
        repositoryPreparationMs: 120_000,
        firstEventMs: 45_000,
        toolCallMs: 60_000,
      })),
    encryptToolGrant: jest.fn(),
    now: () => new Date('2026-10-07T15:30:00.000Z'),
  });

  if (options.priorTurnMessages) {
    await service.admit({
      threadId: THREAD_ID,
      userId: USER_ID,
      workflowClass: options.workflowClass ?? 'interview',
      turnId: PRIOR_TURN_ID,
      text: 'begin',
      attachments: [],
    });
    repositoryAdmit.mockClear();
  }
  await service.admit({
    threadId: THREAD_ID,
    userId: USER_ID,
    workflowClass: options.workflowClass ?? 'interview',
    turnId: TURN_ID,
    text: 'confirm',
    attachments: [],
    turnSkill: options.turnSkill,
    ...(options.harness ? { harness: options.harness } : {}),
    ...('effort' in options ? { effort: options.effort } : {}),
    ...(options.adoToolGrant ? { toolGrant: { allowedOperations: ['ado:read'], delegatedAdoToken: null } } : {}),
  });
  expect(repositoryAdmit).toHaveBeenCalledTimes(1);
  return repositoryAdmit.mock.calls[0][0].specification;
}

describe('durable interactive turn prompt', () => {
  it("freezes the caller's resolved effort, and the thread's when none is given", async () => {
    await expect(admittedSpecification([], { effort: null })).resolves.toMatchObject({
      effort: null,
    });
    await expect(admittedSpecification([])).resolves.toMatchObject({ effort: 'low' });
  });

  it('sends the skill and question-UI rules on the first turn', async () => {
    const specification = await admittedSpecification([]);

    expect(specification.currentPrompt).toContain(SKILL_CONTENT);
    expect(specification.currentPrompt).toContain('# UI rendering — interactive questions');
    expect(specification.currentPrompt).toContain('match each answer to the question text it quotes');
    expect(specification.currentPrompt).toContain('User request:\nconfirm');
  });

  it('tells the agent the skill governs the whole session, since later turns omit it', async () => {
    const specification = await admittedSpecification([]);

    expect(specification.currentPrompt).toContain('governs this whole session, not only this turn');
    expect(specification.currentPrompt).not.toContain('Follow it for this turn');
    expect(specification.recreationPrompt).toContain('governs this whole session, not only this turn');
  });

  it('loads the thread skill from the project repo when the turn names that same path', async () => {
    const cabPath = '.cursor/skills/cab-release/SKILL.md';
    const loadSkill = jest.fn().mockResolvedValue({ path: cabPath, content: '# cab-release' });

    const specification = await admittedSpecification([], {
      workflowClass: 'home-chat',
      kickoff: { skillPath: cabPath, pillLabel: 'Create CAB request' },
      turnSkill: { name: 'cab-release', path: cabPath },
      skillConfig: null,
      loadSkill,
    });

    expect(loadSkill).toHaveBeenCalledWith(expect.objectContaining({
      registration: 'project',
      skill: expect.objectContaining({ path: cabPath }),
    }));
    expect(specification.skill?.content).toContain('# cab-release');
  });

  it('grants only CAB wiki, snow, and conditional release-branch writes to the CAB skill', async () => {
    const cabPath = '.cursor/skills/cab-release/SKILL.md';
    const specification = await admittedSpecification([], {
      workflowClass: 'home-chat',
      kickoff: { skillPath: cabPath, pillLabel: 'Create CAB request' },
      turnSkill: { name: 'cab-release', path: cabPath },
      skillConfig: null,
      loadSkill: jest.fn().mockResolvedValue({ path: cabPath, content: '# cab-release' }),
    });

    expect(specification.currentPrompt).toContain('explicitly requested CAB release workflow');
    expect(specification.currentPrompt).toContain('update only `/Manual Release/{version}`');
    expect(specification.currentPrompt).toContain('pipeline 670 for Dry-run or 595 for Run');
    expect(specification.currentPrompt).toContain('only after the snow run succeeds');
    expect(specification.currentPrompt).toContain('through the CAB broker');
    expect(specification.currentPrompt).toContain('Do not git push.');
    expect(specification.currentPrompt).not.toContain(
      'Treat the repository checkout as read-only',
    );
  });

  it('keeps the narrow CAB write grant on follow-up turns without reloading the skill', async () => {
    const cabPath = '.cursor/skills/cab-release/SKILL.md';
    const specification = await admittedSpecification(
      [
        message('user', 'Run the CAB dry-run', 1),
        message('agent', 'The ADO request failed.', 2),
      ],
      {
        workflowClass: 'home-chat',
        kickoff: { skillPath: cabPath, pillLabel: 'Create CAB request' },
        skillConfig: null,
        loadSkill: jest.fn().mockResolvedValue({ path: cabPath, content: '# cab-release' }),
      },
    );

    expect(specification.currentPrompt).toContain('explicitly requested CAB release workflow');
    expect(specification.currentPrompt).not.toContain('# cab-release');
  });

  it('scopes a skill picked mid-thread to that turn only', async () => {
    const specification = await admittedSpecification(
      [
        message('user', 'Summarize this thread', 1),
        message('agent', 'Here is the summary.', 2),
      ],
      { turnSkill: { name: 'Grill with docs', path: SKILL_PATH } },
    );

    expect(specification.currentPrompt).toContain(SKILL_CONTENT);
    expect(specification.currentPrompt).toContain('Follow it for this turn.');
    expect(specification.currentPrompt).not.toContain('governs this whole session');
  });

  it('sends only the reply on later turns but keeps the skill for a rebuilt agent', async () => {
    const specification = await admittedSpecification([
      message('user', 'We need a California break attestation', 1),
      message('agent', 'Q1: which platforms? a. Web b. Mobile', 2),
    ]);

    expect(specification.currentPrompt).not.toContain(SKILL_CONTENT);
    expect(specification.currentPrompt).not.toContain('# UI rendering — interactive questions');
    expect(specification.currentPrompt).toContain('User request:\nconfirm');
    expect(specification.recreationPrompt).toContain(SKILL_CONTENT);
    expect(specification.recreationPrompt).toContain('# UI rendering — interactive questions');
    expect(specification.recreationPrompt).toContain('Q1: which platforms?');
  });

  it('resends saved answers with their questions on later interview turns', async () => {
    const specification = await admittedSpecification([
      message('user', 'We need a California break attestation', 1),
      message('agent', 'Context first.\n**Where will this ship?**\na. Web\nb. Mobile', 2),
      message('user', 'Q1: A — Web', 3),
      message('agent', 'Noted.\nDoes this surface any PHI?\na. Yes\nb. No', 4),
    ]);

    expect(specification.currentPrompt).toContain("# Answers so far (from Apex's saved conversation)");
    expect(specification.currentPrompt).toContain(
      '1. Original request: We need a California break attestation',
    );
    expect(specification.currentPrompt).toContain(
      '2. You asked: **Where will this ship?**\n   User answered: Q1: A — Web',
    );
    expect(specification.currentPrompt).not.toContain('Does this surface any PHI?');
    expect(specification.currentPrompt).not.toContain(SKILL_CONTENT);
  });

  it('pairs a reply with the question it quotes, not a later unanswered question', async () => {
    // Reproduces the race from interview d05034ee-4d85-423b-9677-e034547efde5:
    // the UI showed a second question (Q4) before the user answered the
    // first (Q3). The reply only quotes Q3, so Q4 must stay unanswered.
    const specification = await admittedSpecification([
      message('user', 'We need a Brainstorm session feature', 1),
      message('agent', 'Who may create a Brainstorm session?\na. Any project member\nb. Admins only', 2),
      message('agent', 'Who may delete a Brainstorm session?\na. The creator\nb. Any admin', 3),
      message(
        'user',
        'Q3 · Who may create a Brainstorm session? Answer: A — Any member of the current project.',
        4,
      ),
    ]);

    expect(specification.currentPrompt).toContain(
      '2. You asked: Who may create a Brainstorm session?\n'
      + '   User answered: Q3 · Who may create a Brainstorm session? Answer: A — Any member of the current project.',
    );
    expect(specification.currentPrompt).not.toContain('Who may delete a Brainstorm session?');
  });

  it('does not add an answer recap to Home chat turns', async () => {
    const specification = await admittedSpecification(
      [
        message('user', 'What does the notifications service do?', 1),
        message('agent', 'It fans out events. Anything else?', 2),
      ],
      { workflowClass: 'home-chat' },
    );

    expect(specification.currentPrompt).not.toContain('# Answers so far');
  });

  it('gives an ADR assistant the staging tool and its edit guidance', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'adr',
      kickoff: {
        assistantType: 'adr',
        skillPath: '.cursor/skills/adr-assistant/SKILL.md',
        freeformContext: 'adr_id: adr-1\nthread_id: thread-1',
      },
    });

    expect(specification.mcpServers).toContainEqual(
      expect.objectContaining({ kind: 'internal-proxy', serverName: 'ado-skills' }),
    );
    expect(specification.currentPrompt).toContain('update_adr');
    expect(specification.currentPrompt).toContain('adr_id:    adr-1');
    expect(specification.currentPrompt).toContain('thread_id: thread-1');
  });

  it('gives a PRD assistant the staging tool and its edit guidance', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'assistant',
      kickoff: {
        assistantType: 'prd',
        freeformContext: 'prd_id: prd-1\nproject: project-1',
      },
    });

    expect(specification.mcpServers).toContainEqual(
      expect.objectContaining({ kind: 'internal-proxy', serverName: 'ado-skills' }),
    );
    expect(specification.currentPrompt).toContain('# Applying edits — MANDATORY tool use');
    expect(specification.currentPrompt).toContain('prd_id:    prd-1');
    expect(specification.currentPrompt).not.toContain('.ai-pilot/kickoff-context.md');
    expect(specification.currentPrompt).toContain('the `# Thread context` section of this prompt');
    expect(specification.recreationPrompt).toContain('# Applying edits — MANDATORY tool use');
  });

  it('inlines the kickoff transcript for a rebuilt agent', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'home-chat',
      kickoff: { transcript: 'Interviewer: which states? User: California only.' },
    });

    expect(specification.recreationPrompt).toContain('# Kickoff transcript');
    expect(specification.recreationPrompt).toContain(
      'Interviewer: which states? User: California only.',
    );
  });

  it('leaves ado-skills off for an interview without ADO intent', async () => {
    const specification = await admittedSpecification([]);

    expect(specification.mcpServers).not.toContainEqual(
      expect.objectContaining({ serverName: 'ado-skills' }),
    );
  });

  it('sends the Home turn contract only to home chats', async () => {
    const home = await admittedSpecification([], { workflowClass: 'home-chat' });
    const interview = await admittedSpecification([]);

    expect(home.currentPrompt).toContain('# Conversational turn contract');
    expect(interview.currentPrompt).not.toContain('# Conversational turn contract');
  });

});

describe('durable brainstorm turn', () => {
  const brainstormKickoff: Partial<ChatThread['kickoff']> = {
    agentModule: 'brainstorm',
    skillPath: undefined,
  };

  it('sends the collaborator instructions from code and no skill on the first turn', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'brainstorm',
      kickoff: brainstormKickoff,
      skillConfig: null,
    });

    expect(specification.skill).toBeNull();
    expect(specification.currentPrompt).toContain('# Brainstorm collaborator');
    expect(specification.currentPrompt).toContain('No scripted single question');
    expect(specification.currentPrompt).not.toContain('# Pre-loaded skill content');
  });

  it('keeps the instructions for a rebuilt agent but not on later turns', async () => {
    const specification = await admittedSpecification(
      [
        message('user', 'I want to explore offline notes', 1),
        message('agent', 'What does offline mean for you?', 2),
      ],
      {
        workflowClass: 'brainstorm',
        kickoff: brainstormKickoff,
        skillConfig: null,
      },
    );

    expect(specification.currentPrompt).not.toContain('# Brainstorm collaborator');
    expect(specification.recreationPrompt).toContain('# Brainstorm collaborator');
  });

  it('ignores a skill path that a Brainstorm thread stored before the instructions moved into code', async () => {
    const loadSkill = jest.fn().mockResolvedValue({ path: SKILL_PATH, content: SKILL_CONTENT });

    const specification = await admittedSpecification([], {
      workflowClass: 'brainstorm',
      kickoff: {
        agentModule: 'brainstorm',
        skillPath: '.cursor/skills/brainstorm/SKILL.md',
        skillPathIsAppDefault: true,
      },
      loadSkill,
      skillConfig: null,
    });

    expect(loadSkill).not.toHaveBeenCalled();
    expect(specification.skill).toBeNull();
    expect(specification.currentPrompt).toContain('# Brainstorm collaborator');
  });

  it('keeps a Brainstorm turn in the agentic class', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'brainstorm',
      kickoff: brainstormKickoff,
      skillConfig: null,
    });

    expect(specification.interactiveClass).toBe('agentic');
  });
});

describe('durable guided interview turn', () => {
  const repositoryContext = {
    contextContent: '## Product\n\nManagers approve timesheets.',
    agentsContent: '# AGENTS\nSee `src/server/index.ts`.',
  };

  it('keeps the open-ended prompt when the Playbook interview step is off', async () => {
    const specification = await admittedSpecification([], { repositoryContext });

    expect(specification.guidedInterview).toBeUndefined();
    expect(specification.currentPrompt).not.toContain('# Server-controlled interview turn');
  });

  it('sends the controlled first Discovery turn with the application brief only', async () => {
    const specification = await admittedSpecification([], {
      guided: true,
      repositoryContext,
      adoToolGrant: true,
    });

    expect(specification.guidedInterview).toMatchObject({
      phase: 'product',
      turn: { phase: 'discovery', question: 1 },
    });
    expect(specification.currentPrompt).toContain(SKILL_CONTENT);
    expect(specification.currentPrompt).toContain('# Server-controlled interview turn');
    expect(specification.currentPrompt).toContain('# Application brief');
    expect(specification.currentPrompt).toContain('Managers approve timesheets.');
    expect(specification.recreationPrompt).not.toContain('## context.md');
    expect(specification.mcpServers).not.toContainEqual(
      expect.objectContaining({ serverName: 'ado-skills' }),
    );
  });

  it('replaces the answer recap with the guided Q&A on later turns', async () => {
    const specification = await admittedSpecification(
      [
        message('user', 'Begin.', 1),
        message('agent', '[[interview-phase:discovery:1:6]]\nWhat happens today?', 2),
      ],
      { guided: true, repositoryContext },
    );

    expect(specification.currentPrompt).not.toContain('# Answers so far');
    expect(specification.currentPrompt).toContain('# Prior interview Q&A');
    expect(specification.currentPrompt).toContain('What happens today?');
  });

  it('opens repository context once the interview enters Technical', async () => {
    const specification = await admittedSpecification(
      [
        message('user', 'Begin.', 1),
        message('agent', '[[interview-phase:technical:1:5]]\nFrontend, backend, or both?', 2),
      ],
      { guided: true, repositoryContext, adoToolGrant: true },
    );

    expect(specification.guidedInterview?.phase).toBe('technical');
    expect(specification.currentPrompt).toContain('# Technical phase');
    expect(specification.recreationPrompt).toContain('## context.md');
    expect(specification.mcpServers).toContainEqual(
      expect.objectContaining({ serverName: 'ado-skills' }),
    );
  });

  describe('reference repositories', () => {
    const referenceSources: BrainstormTurnSources = {
      readRoots: [{
        sourceId: '10000000-0000-4000-8000-00000000000a',
        kind: 'project-repository',
        displayName: 'MaxView',
        workspacePath: '/data/workspaces/brainstorm-repo-mirrors/10000000-0000-4000-8000-00000000000a',
        commitSha: 'b'.repeat(40),
        provider: 'ado',
        project: 'MaxView',
        repository: 'maxview-api',
      }],
      unavailableSources: [],
      mcpServers: [],
      instructions: '# Reference repositories\n- "MaxView": read under sources/10000000-0000-4000-8000-00000000000a/',
    };

    it('mounts them on a Technical turn and tells the agent where they are', async () => {
      const specification = await admittedSpecification(
        [
          message('user', 'Begin.', 1),
          message('agent', '[[interview-phase:technical:1:5]]\nFrontend, backend, or both?', 2),
        ],
        { guided: true, repositoryContext, referenceSources },
      );

      expect(specification.referenceSources).toEqual(referenceSources);
      expect(specification.currentPrompt).toContain('# Reference repositories');
    });

    it('leaves them off Discovery and Delivery turns', async () => {
      const specification = await admittedSpecification([], {
        guided: true,
        repositoryContext,
        referenceSources,
      });

      expect(specification.guidedInterview?.phase).toBe('product');
      expect(specification.referenceSources).toBeUndefined();
      expect(specification.currentPrompt).not.toContain('# Reference repositories');
    });

    it('never looks them up for a non-interview turn', async () => {
      const specification = await admittedSpecification([], {
        workflowClass: 'home-chat',
        referenceSources,
      });

      expect(specification.referenceSources).toBeUndefined();
    });
  });

  describe('linked context', () => {
    const linkedContext =
      '# Linked Interview Grounding Context\n\n## Linked ADRs (accepted)\n\n### Use Postgres (`adr-1`)\n\nWe use Postgres.\n';

    it('carries linked ADRs and Design Modules on a Discovery turn', async () => {
      const specification = await admittedSpecification([], {
        guided: true,
        repositoryContext,
        linkedContext,
      });

      expect(specification.guidedInterview?.phase).toBe('product');
      expect(specification.currentPrompt).toContain('`.ai-pilot/linked-context.md`');
      expect(specification.currentPrompt).toContain('### Use Postgres (`adr-1`)');
    });

    it('keeps carrying it on later Technical turns', async () => {
      const specification = await admittedSpecification(
        [
          message('user', 'Begin.', 1),
          message('agent', '[[interview-phase:technical:1:5]]\nFrontend, backend, or both?', 2),
        ],
        { guided: true, repositoryContext, linkedContext },
      );

      expect(specification.currentPrompt).toContain('### Use Postgres (`adr-1`)');
    });

    it('never adds it to a non-interview turn', async () => {
      const specification = await admittedSpecification([], {
        workflowClass: 'home-chat',
        linkedContext,
      });

      expect(specification.currentPrompt).not.toContain('Linked Interview Grounding Context');
    });
  });

  it('tells the interviewer to ask the person when no context.md is available', async () => {
    const specification = await admittedSpecification([], { guided: true });

    expect(specification.currentPrompt).toContain('No application brief was available');
  });

  it('waits for grounding in Discovery while background grounding is off', async () => {
    const resolveGrounding = jest.fn().mockResolvedValue(GROUNDING);
    const specification = await admittedSpecification([], {
      guided: true,
      resolveGrounding,
    });

    expect(specification.grounding).toMatchObject({ sha: 'abc123' });
    expect(resolveGrounding).toHaveBeenCalledTimes(1);
  });
});

describe('durable interactive turn admission', () => {
  const delayedGrounding = () =>
    jest.fn(
      () => new Promise((resolve) => setTimeout(() => resolve(GROUNDING), 30)),
    );

  it('records admission stage timings', async () => {
    const trackEvent = jest.fn();
    await admittedSpecification([], { trackEvent });

    expect(trackEvent).toHaveBeenCalledWith(
      'InteractiveTurnAdmission',
      expect.objectContaining({ status: 'queued', workflowClass: 'interview' }),
      expect.objectContaining({
        setupMs: expect.any(Number),
        groundingMs: expect.any(Number),
        promptMs: expect.any(Number),
        persistMs: expect.any(Number),
        totalMs: expect.any(Number),
      }),
    );
  });

  it('tells the user the code is still being prepared when the wait runs out', async () => {
    await expect(
      admittedSpecification([], {
        resolveGrounding: jest
          .fn()
          .mockRejectedValue(new GroundingStillPreparingError()),
      }),
    ).rejects.toMatchObject({ code: 'INTERACTIVE_V2_GROUNDING_PREPARING' });
  });

  it('gives an unpinned home chat only the short grounding wait', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'home-chat',
      kickoff: { skillPath: undefined },
      resolveGrounding: delayedGrounding(),
      optionalGroundingWaitMs: 5,
    });

    expect(specification.grounding).toBeNull();
  });

  it('keeps a pinned home chat grounded past the short wait', async () => {
    const specification = await admittedSpecification([], {
      workflowClass: 'home-chat',
      kickoff: { skillPath: undefined },
      resolveGrounding: delayedGrounding(),
      optionalGroundingWaitMs: 5,
      hasPinnedGrounding: true,
    });

    expect(specification.grounding).toMatchObject({ sha: 'abc123' });
  });
});

describe('durable guided interview turn with background grounding', () => {
  const discoveryTurn = [
    message('user', 'Begin.', 1),
    message('agent', '[[interview-phase:discovery:1:6]]\nWhat happens today?', 2),
  ];

  it('admits a Discovery turn without waiting for the repository', async () => {
    const resolveGrounding = jest.fn(() => new Promise<never>(() => {}));
    const loadSkill = jest
      .fn()
      .mockResolvedValue({ path: SKILL_PATH, content: SKILL_CONTENT });
    const resolveDeadlines = jest.fn(() => ({
      absoluteTurnMs: 1_200_000,
      repositoryPreparationMs: null,
      firstEventMs: 45_000,
      toolCallMs: 60_000,
    }));

    const specification = await admittedSpecification([], {
      guided: true,
      backgroundGrounding: true,
      interviewContext: '## Product\n\nManagers approve timesheets.',
      resolveGrounding,
      loadSkill,
      resolveDeadlines,
    });

    expect(specification.grounding).toBeNull();
    expect(resolveGrounding).toHaveBeenCalledTimes(1);
    expect(resolveDeadlines).toHaveBeenCalledWith(
      expect.objectContaining({ requiresRepositoryPreparation: false }),
    );
    expect(loadSkill).toHaveBeenCalledWith(
      expect.objectContaining({ grounding: null, readBranchTip: true }),
    );
    expect(specification.currentPrompt).toContain('Managers approve timesheets.');
  });

  it('still admits the turn when background preparation fails', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const resolveGrounding = jest.fn().mockRejectedValue(new Error('fetch failed'));

    const specification = await admittedSpecification(discoveryTurn, {
      guided: true,
      backgroundGrounding: true,
      resolveGrounding,
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(specification.grounding).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('InteractiveBackgroundGroundingFailed'),
    );
    warn.mockRestore();
  });

  it('waits for grounding once the interview enters Technical', async () => {
    const resolveGrounding = jest.fn().mockResolvedValue(GROUNDING);
    const loadSkill = jest
      .fn()
      .mockResolvedValue({ path: SKILL_PATH, content: SKILL_CONTENT });

    const specification = await admittedSpecification(
      [
        message('user', 'Begin.', 1),
        message('agent', '[[interview-phase:technical:1:5]]\nFrontend, backend, or both?', 2),
      ],
      { guided: true, backgroundGrounding: true, resolveGrounding, loadSkill },
    );

    expect(specification.grounding).toMatchObject({ sha: 'abc123' });
    expect(loadSkill).toHaveBeenCalledWith(
      expect.objectContaining({ readBranchTip: false }),
    );
  });

  it('does not wait a second time when background preparation outlived its wait', async () => {
    const resolveGrounding = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            setTimeout(() => reject(new GroundingStillPreparingError()), 50);
          }),
      )
      .mockResolvedValue(GROUNDING);

    await expect(
      admittedSpecification(
        [
          ...discoveryTurn,
          message('user', 'Done with product.', 3),
          message('agent', '[[interview-phase:technical:1:5]]\nFrontend, backend, or both?', 4),
        ],
        {
          guided: true,
          backgroundGrounding: true,
          priorTurnMessages: discoveryTurn,
          resolveGrounding,
        },
      ),
    ).rejects.toMatchObject({ code: 'INTERACTIVE_V2_GROUNDING_PREPARING' });
    expect(resolveGrounding).toHaveBeenCalledTimes(1);
  });
});

describe('recreation prompt area profile cap (TBI-005 / VT-24..27)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function numberedMessage(
    role: 'user' | 'agent',
    text: string,
    index: number,
  ): ChatMessage {
    return {
      id: `recreation-msg-${index}`,
      role,
      text,
      ts: new Date(Date.UTC(2026, 9, 7, 15, 0, index)).toISOString(),
    } as ChatMessage;
  }

  function extractHistoryTail(recreationPrompt: string): string {
    const afterSummaryHeader = '# Messages after the summary\n';
    const recentHeader = '# Recent conversation\n';
    const currentTurnBoundary = '\n\n# Current turn\n';
    const header = recreationPrompt.includes(afterSummaryHeader)
      ? afterSummaryHeader
      : recentHeader;
    const start = recreationPrompt.indexOf(header);
    if (start < 0) return '';
    const bodyStart = start + header.length;
    const end = recreationPrompt.indexOf(currentTurnBoundary, bodyStart);
    return end >= 0
      ? recreationPrompt.slice(bodyStart, end)
      : recreationPrompt.slice(bodyStart);
  }

  function frozenHarnessFor(area: HarnessAreaId): FrozenHarnessSpec {
    const profile = areaProfiles.getAreaProfile(area);
    return {
      area: profile.area,
      version: profile.version,
      toolAllowlist: [...profile.toolAllowlist],
      customTools: [...profile.customTools],
      writeConfirmation: profile.writeConfirmation.map(
        ({ tool, writes, mode }) => ({ tool, writes, mode }),
      ),
      safety: {
        repositoryCode: profile.safety.repositoryCode,
        shell: profile.safety.shell,
        settingSources: [],
      },
    };
  }

  it('VT-24: trims long thread history tail to the 24,000-char area profile cap', async () => {
    const messages = Array.from({ length: 10 }, (_, idx) => {
      const ordinal = idx + 1;
      const role = ordinal % 2 === 1 ? 'user' : 'agent';
      return numberedMessage(
        role,
        `MSG-${ordinal}-${'x'.repeat(4_000)}`,
        ordinal,
      );
    });

    const specification = await admittedSpecification(messages, {
      harnessArea: 'interview',
    });

    const historyTail = extractHistoryTail(specification.recreationPrompt);
    expect(historyTail.length).toBeGreaterThan(0);
    expect(historyTail.length).toBeLessThanOrEqual(24_000);
    expect(historyTail).toContain('MSG-10-');
    expect(historyTail).not.toContain('MSG-1-');
  });

  it('VT-25: explicitly passes resolved area profile recreationCapChars as maxChars to buildRecreationPrompt', async () => {
    const buildSpy = jest.spyOn(
      chatHarnessRecreation,
      'buildRecreationPrompt',
    );
    const messages = [
      numberedMessage('user', 'First question', 1),
      numberedMessage('agent', 'First answer', 2),
    ];

    // Path 1: explicit frozenHarness passed on admit
    await admittedSpecification(messages, {
      workflowClass: 'brainstorm',
      kickoff: { agentModule: 'brainstorm', skillPath: undefined },
      skillConfig: null,
      harness: frozenHarnessFor('brainstorm'),
    });

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const [harnessArg] = buildSpy.mock.calls[0];
    expect(Object.prototype.hasOwnProperty.call(harnessArg, 'maxChars')).toBe(
      true,
    );
    expect(harnessArg.maxChars).toBe(
      areaProfiles.getAreaProfile('brainstorm').recreationCapChars,
    );

    // Path 2: unstamped thread with no input.harness resolves via inferHarnessArea(thread)
    buildSpy.mockClear();
    await admittedSpecification(messages, {
      workflowClass: 'interview',
      kickoff: { agentModule: 'interview' },
    });

    expect(buildSpy).toHaveBeenCalledTimes(1);
    const [inferredArg] = buildSpy.mock.calls[0];
    expect(Object.prototype.hasOwnProperty.call(inferredArg, 'maxChars')).toBe(
      true,
    );
    expect(inferredArg.maxChars).toBe(
      areaProfiles.getAreaProfile('interview').recreationCapChars,
    );
  });

  it('VT-26: includes full thread history without trimming when shorter than the area profile cap', async () => {
    const messages = [
      numberedMessage('user', 'SHORT-1: Can we add dark mode?', 1),
      numberedMessage('agent', 'SHORT-2: Which pages should change first?', 2),
      numberedMessage('user', 'SHORT-3: Start with the settings view.', 3),
      numberedMessage('agent', 'SHORT-4: Noted, settings view first.', 4),
    ];

    const specification = await admittedSpecification(messages, {
      workflowClass: 'home-chat',
      harnessArea: 'agent-home',
    });

    const historyTail = extractHistoryTail(specification.recreationPrompt);
    expect(historyTail.length).toBeLessThan(24_000);
    for (const msg of messages) {
      expect(historyTail).toContain(msg.text);
    }
  });

  it('VT-27: passes and trims to each area profile own recreationCapChars when two areas have distinct caps', async () => {
    const realGetAreaProfile = areaProfiles.getAreaProfile;
    const smallCap = 700;
    const largeCap = 2_500;
    jest
      .spyOn(areaProfiles, 'getAreaProfile')
      .mockImplementation((area: string) => {
        const profile = realGetAreaProfile(area);
        if (profile.area === 'interview') {
          return { ...profile, recreationCapChars: smallCap };
        }
        if (profile.area === 'brainstorm') {
          return { ...profile, recreationCapChars: largeCap };
        }
        return profile;
      });
    const buildSpy = jest.spyOn(
      chatHarnessRecreation,
      'buildRecreationPrompt',
    );

    // 8 messages (~450 chars each formatted -> ~3,600 chars total):
    // exceeds both caps so trimming clearly distinguishes 700 vs 2,500.
    const messages = Array.from({ length: 8 }, (_, idx) => {
      const ordinal = idx + 1;
      const role = ordinal % 2 === 1 ? 'user' : 'agent';
      return numberedMessage(
        role,
        `TURN-MSG-${ordinal}-${'a'.repeat(380)}`,
        ordinal,
      );
    });

    const interviewSpec = await admittedSpecification(messages, {
      workflowClass: 'interview',
      harnessArea: 'interview',
    });
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy.mock.calls[0][0].maxChars).toBe(smallCap);
    const interviewTail = extractHistoryTail(interviewSpec.recreationPrompt);
    expect(interviewTail.length).toBeGreaterThan(0);
    expect(interviewTail.length).toBeLessThanOrEqual(smallCap);
    expect(interviewTail).toContain('TURN-MSG-8-');
    expect(interviewTail).not.toContain('TURN-MSG-5-');

    buildSpy.mockClear();

    const brainstormSpec = await admittedSpecification(messages, {
      workflowClass: 'brainstorm',
      kickoff: { agentModule: 'brainstorm', skillPath: undefined },
      skillConfig: null,
      harness: frozenHarnessFor('brainstorm'),
    });
    expect(buildSpy).toHaveBeenCalledTimes(1);
    expect(buildSpy.mock.calls[0][0].maxChars).toBe(largeCap);
    const brainstormTail = extractHistoryTail(brainstormSpec.recreationPrompt);
    expect(brainstormTail.length).toBeGreaterThan(smallCap);
    expect(brainstormTail.length).toBeLessThanOrEqual(largeCap);
    expect(brainstormTail).toContain('TURN-MSG-8-');
    expect(brainstormTail).toContain('TURN-MSG-5-');
    expect(brainstormTail).not.toContain('TURN-MSG-1-');
  });
});
