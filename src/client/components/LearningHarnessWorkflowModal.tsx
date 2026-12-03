import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  FileSearch,
  MessageSquareText,
  Plus,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  HarnessPromptfooAssertion,
  HarnessReviewBlueprintField,
  HarnessWorkflowInput,
  HarnessWorkflowMode,
  HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';
import { HARNESS_WORKFLOW_MODE_META } from '../../shared/types/learningHarness';
import { useHarnessKnowledge } from '../hooks/useLearningHarness';
import styles from './LearningHarnessPage.module.css';

interface PlaybookOption {
  definitionId: string;
  name: string;
  description: string | null;
}

interface Props {
  project: string;
  playbooks: PlaybookOption[];
  initialWorkflow?: HarnessWorkflowRecord | null;
  saving?: boolean;
  error?: string | null;
  onClose: () => void;
  // data-testid-exempt — TypeScript generic type parameter, not JSX
  onSave: (input: Omit<HarnessWorkflowInput, 'project'>, workflowId?: string) => Promise<void>;
}

const MODE_LIST: Array<{
  mode: HarnessWorkflowMode;
  defaultView: 'document' | 'sheet' | 'findings' | 'qa';
  icon: React.ReactNode;
}> = [
  { mode: 'document-validation', defaultView: 'sheet', icon: <FileSearch size={18} /> },
  { mode: 'qa-grounding', defaultView: 'qa', icon: <MessageSquareText size={18} /> },
  { mode: 'rubric-audit', defaultView: 'findings', icon: <ShieldCheck size={18} /> },
];

const ASSERTION_TYPES: Array<{ value: HarnessPromptfooAssertion['type']; label: string }> = [
  { value: 'required-citations', label: 'Require citations on AI-found fields' },
  { value: 'allowed-options', label: 'Enforce dropdown options' },
  { value: 'no-uncited-critical', label: 'Block uncited critical findings' },
  { value: 'contains', label: 'Output contains text' },
  { value: 'not-contains', label: 'Output must not contain text' },
  { value: 'regex', label: 'Output matches regex' },
  { value: 'not-regex', label: 'Output must not match regex' },
  { value: 'llm-rubric', label: 'Promptfoo rubric criterion' },
];

export const LearningHarnessWorkflowModal: React.FC<Props> = ({
  project,
  playbooks,
  initialWorkflow,
  saving,
  error,
  onClose,
  onSave,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState(initialWorkflow?.name ?? '');
  const [description, setDescription] = useState(initialWorkflow?.description ?? '');
  const [mode, setMode] = useState<HarnessWorkflowMode>(
    initialWorkflow?.mode ?? 'document-validation',
  );
  const [defaultViewKind, setDefaultViewKind] = useState<'document' | 'sheet' | 'findings' | 'qa'>(
    initialWorkflow?.reviewBlueprint?.defaultViewKind ?? 'sheet',
  );
  const [playbookDefinitionId, setPlaybookDefinitionId] = useState<string>(
    initialWorkflow?.playbookDefinitionId ?? '',
  );
  const [skillPath, setSkillPath] = useState<string>(initialWorkflow?.skillPath ?? '');
  const [repoContextText, setRepoContextText] = useState<string>(
    (initialWorkflow?.repoContextPaths ?? []).join('\n'),
  );
  const [mcpServerIds, setMcpServerIds] = useState<string[]>(initialWorkflow?.mcpServerIds ?? []);
  const [promptfooSuitePath, setPromptfooSuitePath] = useState<string>(
    initialWorkflow?.promptfooSuitePath ?? '',
  );
  // data-testid-exempt — TypeScript generic type parameter, not JSX
  const [fields, setFields] = useState<HarnessReviewBlueprintField[]>(
    initialWorkflow?.reviewBlueprint?.fields ?? [],
  );
  const [assertions, setAssertions] = useState<HarnessPromptfooAssertion[]>(
    initialWorkflow?.promptfooAssertions?.length
      ? initialWorkflow.promptfooAssertions
      : [
          {
            id: 'rule-citations',
            description: 'All AI-found items include verifiable source citations',
            type: 'required-citations',
          },
          {
            id: 'rule-options',
            description: 'Answers stay inside approved dropdown options',
            type: 'allowed-options',
          },
        ],
  );
  const [localError, setLocalError] = useState<string | null>(null);

  const knowledgeQuery = useHarnessKnowledge(project, true);
  const mcpServers = useMemo(
    () => knowledgeQuery.data?.mcpServers ?? [],
    [knowledgeQuery.data?.mcpServers],
  );
  const allRepoFiles = useMemo(
    () => (knowledgeQuery.data?.folders ?? []).flatMap((f) => f.files),
    [knowledgeQuery.data?.folders],
  );

  const toggleMcpServer = (id: string) => {
    setMcpServerIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const addBlueprintField = () => {
    const idx = fields.length + 1;
    setFields((prev) => [
      ...prev,
      {
        fieldKey: `field_${idx}`,
        label: `Field ${idx}`,
        section: mode === 'qa-grounding' ? 'Questions' : 'Deliverable Fields',
        inputType: 'text',
      },
    ]);
  };

  // data-testid-exempt — TypeScript generic type parameter, not JSX
  const updateBlueprintField = (idx: number, patch: Partial<HarnessReviewBlueprintField>) => {
    setFields((prev) => prev.map((f, i) => (i === idx ? { ...f, ...patch } : f)));
  };

  const removeBlueprintField = (idx: number) => {
    setFields((prev) => prev.filter((_, i) => i !== idx));
  };

  const addAssertion = () => {
    setAssertions((prev) => [
      ...prev,
      {
        id: `assert_${prev.length + 1}`,
        description: 'New Promptfoo rule',
        type: 'contains',
        value: '',
      },
    ]);
  };

  const updateAssertion = (idx: number, patch: Partial<HarnessPromptfooAssertion>) => {
    setAssertions((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  };

  const removeAssertion = (idx: number) => {
    setAssertions((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setLocalError('Give this workflow a clear name.');
      setStep(1);
      return;
    }
    setLocalError(null);
    const repoContextPaths = repoContextText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    await onSave(
      {
        name: name.trim(),
        description: description.trim() || null,
        mode,
        playbookDefinitionId: playbookDefinitionId || null,
        skillPath: skillPath.trim() || null,
        repoContextPaths,
        mcpServerIds,
        promptfooSuitePath: promptfooSuitePath.trim() || null,
        promptfooAssertions: assertions,
        reviewBlueprint: {
          defaultViewKind,
          deliverableTitle: `${name.trim()} Review`,
          fields,
        },
      },
      initialWorkflow?.id,
    );
  };

  return (
    <div
      className={styles.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label="Configure Learning Harness Workflow"
      data-testid="learning-harness-workflow-modal"
    >
      <form
        className={styles.modal}
        onSubmit={handleSubmit}
        data-testid="learning-harness-workflow-form"
      >
        <div className={styles.modalHeader}>
          <div>
            <div className={styles.eyebrow}>
              Step {step} of 3 · Learning Harness Workflow
            </div>
            <h2 className={styles.sectionTitle}>
              {initialWorkflow ? `Edit "${initialWorkflow.name}"` : 'Define a New Training Workflow'}
            </h2>
          </div>
          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={onClose}
            data-testid="workflow-modal-close-btn"
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        <div className={styles.pillRow}>
          {[
            { num: 1 as const, label: '1. Mode & Identity' },
            { num: 2 as const, label: '2. Execution, Repo & MCP' },
            { num: 3 as const, label: '3. Review Fields & Promptfoo' },
          ].map((item) => (
            <button
              key={item.num}
              type="button"
              className={`${styles.subTab} ${step === item.num ? styles.subTabActive : ''}`}
              onClick={() => setStep(item.num)}
              data-testid={`workflow-wizard-step-${item.num}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {(localError || error) && <div className={styles.errorBox}>{localError || error}</div>}

        {step === 1 && (
          <>
            {!initialWorkflow && (
              <div className={styles.fieldGroup}>
                <span className={styles.fieldGroupLabel}>Quick-start from a department preset</span>
                <div className={styles.chipRow}>
                  {[
                    {
                      id: 'doc-scorecard',
                      label: 'Document Intake & Scorecard',
                      apply: () => {
                        setName('Document Intake & Scorecard');
                        setDescription(
                          'Upload PDFs/DOCX, verify extracted facts side-by-side against pages, fill team-only inputs, and export populated templates.',
                        );
                        setMode('document-validation');
                        setDefaultViewKind('sheet');
                        setFields([
                          {
                            fieldKey: 'owner_context',
                            label: 'Internal Account Context',
                            section: 'Team Input',
                            inputType: 'select',
                            options: ['Existing Client', 'Warm Lead', 'New Logo'],
                          },
                          {
                            fieldKey: 'due_date',
                            label: 'Submission Deadline',
                            section: 'Extracted Facts',
                            inputType: 'text',
                          },
                        ]);
                      },
                    },
                    {
                      id: 'qa-policy',
                      label: 'Policy & Knowledge Q&A',
                      apply: () => {
                        setName('Policy & Knowledge Q&A');
                        setDescription(
                          'Answer recurring stakeholder questions grounded in repo rules, playbooks, and connected MCP servers.',
                        );
                        setMode('qa-grounding');
                        setDefaultViewKind('qa');
                        setFields([]);
                      },
                    },
                    {
                      id: 'rubric-audit',
                      label: 'Contract / Compliance Rubric',
                      apply: () => {
                        setName('Compliance & Clause Rubric Audit');
                        setDescription(
                          'Audit contracts or policy docs against mandatory red-flag patterns with verbatim page citations.',
                        );
                        setMode('rubric-audit');
                        setDefaultViewKind('findings');
                        setAssertions([
                          {
                            id: 'no-uncited-crit',
                            description: 'Every critical red flag cites a verbatim page excerpt',
                            type: 'no-uncited-critical',
                          },
                          {
                            id: 'req-cit',
                            description: 'All findings include verifiable citations',
                            type: 'required-citations',
                          },
                        ]);
                      },
                    },
                  ].map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={styles.reasonChip}
                      onClick={preset.apply}
                      data-testid={`workflow-preset-${preset.id}`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-name">
                Workflow name
              </label>
              <input
                id="harness-wf-name"
                className={styles.input}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Proposal Front-End Intake, Vendor Security Q&A, Contract Redline Audit"
                data-testid="workflow-name-input"
              />
            </div>

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-desc">
                What does this workflow help the team do?
              </label>
              <textarea
                id="harness-wf-desc"
                className={styles.textarea}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe inputs, review expectations, and exported deliverables."
                data-testid="workflow-description-input"
              />
            </div>

            <div className={styles.fieldGroup}>
              <span className={styles.fieldGroupLabel}>Training &amp; validation mode</span>
              <div className={styles.modeCardGrid}>
                {MODE_LIST.map((opt) => {
                  const meta = HARNESS_WORKFLOW_MODE_META[opt.mode];
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      className={`${styles.modeCard} ${mode === opt.mode ? styles.modeCardActive : ''}`}
                      onClick={() => {
                        setMode(opt.mode);
                        setDefaultViewKind(opt.defaultView);
                      }}
                      data-testid={`workflow-mode-${opt.mode}`}
                    >
                      <div className={styles.pillRow}>
                        {opt.icon}
                        <strong>{meta.shortLabel}</strong>
                      </div>
                      <span className={styles.fieldGroupHint}>{meta.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-view">
                Default reviewer view
              </label>
              <select
                id="harness-wf-view"
                className={styles.select}
                value={defaultViewKind}
                onChange={(e) =>
                  setDefaultViewKind(e.target.value as 'document' | 'sheet' | 'findings' | 'qa')
                }
                data-testid="workflow-primary-view-select"
              >
                <option value="sheet">Scorecard / Spreadsheet Grid</option>
                <option value="document">Executive Document Summary</option>
                <option value="findings">Source Clauses &amp; Rubric Findings</option>
                <option value="qa">Q&amp;A Grounding</option>
              </select>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-playbook">
                Backing Execution Playbook (optional for standalone Q&amp;A)
              </label>
              <select
                id="harness-wf-playbook"
                className={styles.select}
                value={playbookDefinitionId}
                onChange={(e) => setPlaybookDefinitionId(e.target.value)}
                data-testid="workflow-playbook-select"
              >
                <option value="">Standalone Harness Session (no Playbook)</option>
                {playbooks.map((pb) => (
                  <option key={pb.definitionId} value={pb.definitionId}>
                    {pb.name}
                  </option>
                ))}
              </select>
              <span className={styles.fieldGroupHint}>
                Link a published Playbook when this workflow ingests files, runs an agent, pauses at an approval gate, and exports deliverables.
              </span>
            </div>

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-skill">
                Primary Skill file path in department repo (optional)
              </label>
              <input
                id="harness-wf-skill"
                className={styles.input}
                value={skillPath}
                onChange={(e) => setSkillPath(e.target.value)}
                placeholder="e.g. skills/proposal-bid-qualification/SKILL.md"
                list="harness-repo-files-datalist"
                data-testid="workflow-skill-path-input"
              />
              <datalist id="harness-repo-files-datalist">
                {allRepoFiles.map((f) => (
                  <option key={f.path} value={f.path} />
                ))}
              </datalist>
            </div>

            <div className={styles.fieldGroup}>
              <label className={styles.fieldGroupLabel} htmlFor="harness-wf-context">
                Reference &amp; rule paths in repository (one per line)
              </label>
              <textarea
                id="harness-wf-context"
                className={styles.textarea}
                rows={4}
                value={repoContextText}
                onChange={(e) => setRepoContextText(e.target.value)}
                placeholder={'.cursor/rules/domain-rules.mdc\nchecks/verify-patterns.json\ncontext/reference-guide.md'}
                data-testid="workflow-repo-context-input"
              />
            </div>

            <div className={styles.fieldGroup}>
              <span className={styles.fieldGroupLabel}>
                <Server size={14} /> Connected MCP Servers for reference grounding
              </span>
              {mcpServers.length === 0 ? (
                <span className={styles.fieldGroupHint}>
                  No MCP servers are configured for {project} yet. Configure them anytime under MCP Servers.
                </span>
              ) : (
                <div className={styles.chipRow}>
                  {mcpServers.map((srv) => {
                    const selected = mcpServerIds.includes(srv.id);
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        className={`${styles.reasonChip} ${selected ? styles.reasonChipActive : ''}`}
                        onClick={() => toggleMcpServer(srv.id)}
                        data-testid={`workflow-mcp-toggle-${srv.id}`}
                      >
                        {selected ? <CheckCircle2 size={12} /> : <BookOpen size={12} />} {srv.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className={styles.section}>
              <div className={styles.sectionHeader}>
                <div>
                  <span className={styles.fieldGroupLabel}>Review Blueprint Fields</span>
                  <div className={styles.fieldGroupHint}>
                    Define structured fields, dropdown options, or spreadsheet cell targets for this workflow.
                  </div>
                </div>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={addBlueprintField}
                  data-testid="workflow-add-field-btn"
                >
                  <Plus size={14} /> Add Field
                </button>
              </div>

              {fields.map((field, idx) => (
                <div key={`${field.fieldKey}-${idx}`} className={styles.fieldCard}>
                  <div className={styles.twoCol}>
                    <input
                      className={styles.input}
                      value={field.label}
                      onChange={(e) => updateBlueprintField(idx, { label: e.target.value })}
                      placeholder="Field label"
                      data-testid={`workflow-field-label-${idx}`}
                    />
                    <input
                      className={styles.input}
                      value={field.fieldKey}
                      onChange={(e) => updateBlueprintField(idx, { fieldKey: e.target.value })}
                      placeholder="Field key (e.g. client_relationship)"
                      data-testid={`workflow-field-id-${idx}`}
                    />
                  </div>
                  <div className={styles.twoCol}>
                    <select
                      className={styles.select}
                      value={field.inputType}
                      onChange={(e) =>
                        updateBlueprintField(idx, {
                          inputType: e.target.value as HarnessReviewBlueprintField['inputType'],
                        })
                      }
                      data-testid={`workflow-field-type-${idx}`}
                    >
                      <option value="text">Text</option>
                      <option value="textarea">Long Text</option>
                      <option value="select">Dropdown Options</option>
                      <option value="boolean">Yes / No</option>
                      <option value="number">Number</option>
                    </select>
                    <input
                      className={styles.input}
                      value={field.section}
                      onChange={(e) => updateBlueprintField(idx, { section: e.target.value })}
                      placeholder="Section / Category"
                      data-testid={`workflow-field-section-${idx}`}
                    />
                  </div>
                  <div className={styles.twoCol}>
                    <input
                      className={styles.input}
                      value={(field.options ?? []).join(', ')}
                      onChange={(e) =>
                        updateBlueprintField(idx, {
                          options: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder="Dropdown options (comma-separated, optional)"
                      data-testid={`workflow-field-options-${idx}`}
                    />
                    <input
                      className={styles.input}
                      value={field.exportTarget?.cell ?? ''}
                      onChange={(e) =>
                        updateBlueprintField(idx, {
                          exportTarget: e.target.value.trim()
                            ? {
                                deliverableId: field.exportTarget?.deliverableId || 'scorecard',
                                sheet: field.exportTarget?.sheet || 'Gov Scorecard',
                                cell: e.target.value.trim(),
                              }
                            : undefined,
                        })
                      }
                      placeholder="Export cell (e.g. F5, optional)"
                      data-testid={`workflow-field-cell-${idx}`}
                    />
                  </div>
                  <div className={styles.cardFooter}>
                    <span className={styles.fieldGroupHint}>Section: {field.section}</span>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      onClick={() => removeBlueprintField(idx)}
                      data-testid={`workflow-remove-field-${idx}`}
                    >
                      <Trash2 size={13} /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className={styles.section}>
              <div className={styles.fieldGroup}>
                <label className={styles.fieldGroupLabel} htmlFor="harness-wf-promptfoo">
                  Promptfoo Suite YAML Path in Repo (optional)
                </label>
                <input
                  id="harness-wf-promptfoo"
                  className={styles.input}
                  value={promptfooSuitePath}
                  onChange={(e) => setPromptfooSuitePath(e.target.value)}
                  placeholder="e.g. evals/promptfoo.yaml"
                  data-testid="workflow-promptfoo-path-input"
                />
              </div>

              <div className={styles.sectionHeader}>
                <span className={styles.fieldGroupLabel}>Inline Promptfoo Assertions</span>
                <button
                  type="button"
                  className={styles.secondaryBtn}
                  onClick={addAssertion}
                  data-testid="workflow-add-assertion-btn"
                >
                  <Plus size={14} /> Add Assertion
                </button>
              </div>

              {assertions.map((rule, idx) => (
                <div key={`${rule.id}-${idx}`} className={styles.fieldCard}>
                  <div className={styles.twoCol}>
                    <input
                      className={styles.input}
                      value={rule.description}
                      onChange={(e) => updateAssertion(idx, { description: e.target.value })}
                      placeholder="Assertion description"
                      data-testid={`workflow-assertion-label-${idx}`}
                    />
                    <select
                      className={styles.select}
                      value={rule.type}
                      onChange={(e) =>
                        updateAssertion(idx, {
                          type: e.target.value as HarnessPromptfooAssertion['type'],
                        })
                      }
                      data-testid={`workflow-assertion-type-${idx}`}
                    >
                      {ASSERTION_TYPES.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {(rule.type === 'contains' ||
                    rule.type === 'not-contains' ||
                    rule.type === 'regex' ||
                    rule.type === 'not-regex' ||
                    rule.type === 'llm-rubric') && (
                    <input
                      className={styles.input}
                      value={rule.value ?? ''}
                      onChange={(e) => updateAssertion(idx, { value: e.target.value })}
                      placeholder="Expected text, regex pattern, or rubric phrase"
                      data-testid={`workflow-assertion-value-${idx}`}
                    />
                  )}
                  <div className={styles.cardFooter}>
                    <span className={styles.fieldGroupHint}>Rule ID: {rule.id}</span>
                    <button
                      type="button"
                      className={styles.dangerBtn}
                      onClick={() => removeAssertion(idx)}
                      data-testid={`workflow-remove-assertion-${idx}`}
                    >
                      <Trash2 size={13} /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className={styles.cardFooter}>
          <div className={styles.actionGroup}>
            {step > 1 && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                data-testid="workflow-wizard-back-btn"
              >
                Back
              </button>
            )}
          </div>
          <div className={styles.actionGroup}>
            <button
              type="button"
              className={styles.secondaryBtn}
              onClick={onClose}
              data-testid="workflow-wizard-cancel-btn"
            >
              Cancel
            </button>
            {step < 3 ? (
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                data-testid="workflow-wizard-next-btn"
              >
                Next Step
              </button>
            ) : (
              <button
                type="submit"
                className={styles.primaryBtn}
                disabled={saving}
                data-testid="workflow-wizard-save-btn"
              >
                {saving ? 'Saving...' : initialWorkflow ? 'Save Changes' : 'Create Workflow'}
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
};
