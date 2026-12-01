import React, { useState, useMemo, useEffect } from 'react';
import { WorkItem } from '../types/workitem';
import { EpicProgress } from './EpicProgress';
import { RichTextField } from './RichTextField';
import { useAppShell } from '../hooks/useAppShell';
import { useFeatureFlag } from '../hooks/useFeatureFlags';
import { useWorkItemTestCases } from '../hooks/useQaLab';
import { TERMINAL_WORK_ITEM_STATES } from '../../shared/types/calendarWorkItemAssistant';
import { env } from '../config/env';
import './DetailsPanel.css';

interface DetailsPanelProps {
  workItem: WorkItem | null;
  onClose: () => void;
  onUpdateDueDate: (id: number, dueDate: string | null, reason?: string) => void;
  allWorkItems?: WorkItem[];
  onUpdateField?: (id: number, field: string, value: any) => void;
  isSaving?: boolean;
  project: string;
  areaPath: string;
  onSelectItem: (item: WorkItem) => void;
  onOpenAssistant?: (anchorId: number, anchorTitle: string) => void;
}

export const DetailsPanel: React.FC<DetailsPanelProps> = ({
  workItem,
  onClose,
  onUpdateDueDate,
  allWorkItems = [],
  onUpdateField,
  isSaving = false,
  project,
  areaPath,
  onSelectItem,
  onOpenAssistant,
}) => {
  const { authenticatedUser, can, isSuperAdmin } = useAppShell();
  const assistantEnabled = useFeatureFlag('calendar-work-item-assistant', project);
  const [isEditingDueDate, setIsEditingDueDate] = useState(false);
  const [tempDueDate, setTempDueDate] = useState('');
  const [dueDateReason, setDueDateReason] = useState('');
  const [customReason, setCustomReason] = useState('');
  const [showReasonInput, setShowReasonInput] = useState(false);
  const [parentEpicId, setParentEpicId] = useState<number | null>(null);
  const [isEditingQADate, setIsEditingQADate] = useState(false);
  const [tempQADate, setTempQADate] = useState('');
  const [isEditingTargetDate, setIsEditingTargetDate] = useState(false);
  const [tempTargetDate, setTempTargetDate] = useState('');
  const [relatedItems, setRelatedItems] = useState<WorkItem[]>([]);
  const [isLoadingRelations, setIsLoadingRelations] = useState(false);
  const [showRelatedItems, setShowRelatedItems] = useState(false);
  const [dueDateChanges, setDueDateChanges] = useState<Array<{
    changedDate: string;
    changedBy: string;
    oldDueDate: string | null;
    newDueDate: string | null;
    reason: string | null;
  }>>([]);
  const [isLoadingChanges, setIsLoadingChanges] = useState(false);
  const [showDueDateChanges, setShowDueDateChanges] = useState(false);
  const [panelWidth, setPanelWidth] = useState(() => {
    // Set default to 45% of window width
    return Math.floor(window.innerWidth * 0.45);
  });
  const [isResizing, setIsResizing] = useState(false);
  const [discussions, setDiscussions] = useState<string>('');
  const [isLoadingDiscussions, setIsLoadingDiscussions] = useState(false);
  const [navigationHistory, setNavigationHistory] = useState<number[]>([]);
  const [availableReleaseEpics, setAvailableReleaseEpics] = useState<Array<{id: number; version: string; status: string}>>([]);
  const [isLoadingReleaseEpics, setIsLoadingReleaseEpics] = useState(false);
  const [showLinkToEpic, setShowLinkToEpic] = useState(false);
  const [selectedEpicId, setSelectedEpicId] = useState<number | null>(null);
  const [isLinkingToEpic, setIsLinkingToEpic] = useState(false);
  const [showLinkConfirmModal, setShowLinkConfirmModal] = useState(false);
  const [linkResultMessage, setLinkResultMessage] = useState<{type: 'success' | 'error', message: string} | null>(null);
  const [currentParentEpic, setCurrentParentEpic] = useState<{id: number; title: string; version: string} | null>(null);
  const [isLoadingParentEpic, setIsLoadingParentEpic] = useState(false);
  const [showUnlinkConfirmModal, setShowUnlinkConfirmModal] = useState(false);
  const [isUnlinking, setIsUnlinking] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [teamAssignees, setTeamAssignees] = useState<string[]>([]);
  const [showTestCases, setShowTestCases] = useState(false);
  const [expandedTestCaseIds, setExpandedTestCaseIds] = useState<Set<string>>(new Set());

  // Generated test cases for this work item. Fetched only once the section is
  // expanded — the server-side lookup scans every PRD backlog in the project.
  const canViewTestCases = can('planning:qa');
  const {
    data: testCaseData,
    isLoading: isLoadingTestCases,
    isError: isTestCaseError,
  } = useWorkItemTestCases(
    project,
    workItem?.id ?? null,
    showTestCases && canViewTestCases,
  );

  // Collapse the section when the selection changes so counts never look stale.
  useEffect(() => {
    setShowTestCases(false);
    setExpandedTestCaseIds(new Set());
  }, [workItem?.id]);

  // Fetch related items when workItem changes and is PBI, TBI, or Feature
  useEffect(() => {
    if (!workItem) return;
    const shouldFetchRelations = 
      workItem.workItemType === 'Product Backlog Item' || 
      workItem.workItemType === 'Technical Backlog Item' ||
      workItem.workItemType === 'Feature';

    if (shouldFetchRelations) {
      setIsLoadingRelations(true);
      const url = `/api/workitems/${workItem.id}/relations?project=${encodeURIComponent(project)}&areaPath=${encodeURIComponent(areaPath)}`;
      
      fetch(url)
        .then(res => res.json())
        .then(data => {
          setRelatedItems(data);
          setIsLoadingRelations(false);
        })
        .catch(err => {
          console.error('Error fetching related items:', err);
          setIsLoadingRelations(false);
        });
    } else {
      setRelatedItems([]);
    }
  }, [workItem?.id, workItem?.workItemType, project, areaPath]);

  // Fetch available release epics (not in Done status)
  useEffect(() => {
    setIsLoadingReleaseEpics(true);
    fetch(`/api/releases/epics?project=${encodeURIComponent(project)}&areaPath=${encodeURIComponent(areaPath)}`)
      .then(res => res.json())
      .then(data => {
        // Filter out Done epics
        const activeEpics = data.filter((epic: any) => 
          epic.status !== 'Done' && epic.status !== 'Closed'
        );
        setAvailableReleaseEpics(activeEpics);
        setIsLoadingReleaseEpics(false);
      })
      .catch(err => {
        console.error('Error fetching release epics:', err);
        setIsLoadingReleaseEpics(false);
      });
  }, [project, areaPath]);

  // Fetch current parent epic when Link to Release section is opened
  useEffect(() => {
    if (showLinkToEpic && !currentParentEpic && workItem) {
      setIsLoadingParentEpic(true);
      fetch(`/api/workitems/${workItem.id}/parent-epic?project=${encodeURIComponent(project)}&areaPath=${encodeURIComponent(areaPath)}`)
        .then(res => res.json())
        .then(data => {
          if (data && data.id) {
            setCurrentParentEpic(data);
          }
          setIsLoadingParentEpic(false);
        })
        .catch(err => {
          console.error('Error fetching parent epic:', err);
          setIsLoadingParentEpic(false);
        });
    }
  }, [showLinkToEpic, workItem?.id, project, areaPath, currentParentEpic]);

  // Fetch due date change history for PBI/TBI
  useEffect(() => {
    if (!workItem) return;
    const shouldFetchChanges = 
      workItem.workItemType === 'Product Backlog Item' || 
      workItem.workItemType === 'Technical Backlog Item';

    if (shouldFetchChanges) {
      setIsLoadingChanges(true);
      fetch(`/api/workitems/${workItem.id}/due-date-changes?project=${encodeURIComponent(project)}`)
        .then(res => res.json())
        .then(data => {
          setDueDateChanges(data);
          setIsLoadingChanges(false);
        })
        .catch(err => {
          console.error('Error fetching due date changes:', err);
          setIsLoadingChanges(false);
        });
    } else {
      setDueDateChanges([]);
    }
  }, [workItem?.id, workItem?.workItemType, project]);

  // Fetch discussions/comments for all work items
  useEffect(() => {
    if (!workItem) return;
    setIsLoadingDiscussions(true);
    fetch(`/api/workitems/${workItem.id}/discussions?project=${encodeURIComponent(project)}`)
      .then(res => res.json())
      .then(data => {
        setDiscussions(data.discussions || '');
        setIsLoadingDiscussions(false);
      })
      .catch(err => {
        console.error('Error fetching discussions:', err);
        setIsLoadingDiscussions(false);
      });
  }, [workItem?.id, project]);

  // Load ADO team members for the Assigned To dropdown when allWorkItems isn't provided
  useEffect(() => {
    if (!project) {
      setTeamAssignees([]);
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const teamsRes = await fetch(
          `/api/projects/${encodeURIComponent(project)}/teams`,
          { credentials: 'include' },
        );
        if (!teamsRes.ok || cancelled) return;

        const teams: Array<{ id: string; name: string }> = await teamsRes.json();
        let teamsToQuery = teams;

        if (areaPath) {
          const leaf = areaPath.split('\\').pop()?.trim() ?? areaPath.trim();
          const matched = teams.filter(
            (t) =>
              t.name === leaf ||
              t.name === areaPath.trim() ||
              areaPath.endsWith(`\\${t.name}`) ||
              areaPath === t.name,
          );
          if (matched.length > 0) teamsToQuery = matched;
        }

        const memberSet = new Set<string>();
        await Promise.allSettled(
          teamsToQuery.map(async (team) => {
            const params = new URLSearchParams({ project, teamName: team.name });
            const res = await fetch(`/api/team-members?${params}`, { credentials: 'include' });
            if (res.ok) {
              const members: string[] = await res.json();
              members.forEach((m) => memberSet.add(m));
            }
          }),
        );

        if (!cancelled) {
          setTeamAssignees(Array.from(memberSet).sort());
        }
      } catch {
        if (!cancelled) setTeamAssignees([]);
      }
    })();

    return () => { cancelled = true; };
  }, [project, areaPath]);

  // Extract unique values for dropdowns
  const uniqueStates = useMemo(() => {
    const states = new Set(allWorkItems.map(item => item.state));
    // Add common states that may not be in current items
    states.add('New');
    states.add('Active');
    states.add('Resolved');
    states.add('Closed');
    states.add('Ready For Test');
    states.add('In Test');
    states.add('Removed');
    return Array.from(states).sort();
  }, [allWorkItems]);

  const uniqueAssignees = useMemo(() => {
    const assignees = new Set(
      allWorkItems.map((item) => item.assignedTo).filter((name): name is string => Boolean(name)),
    );
    teamAssignees.forEach((name) => assignees.add(name));
    if (workItem?.assignedTo) assignees.add(workItem.assignedTo);
    if (authenticatedUser?.name) assignees.add(authenticatedUser.name);
    return Array.from(assignees).sort();
  }, [allWorkItems, teamAssignees, workItem?.assignedTo, authenticatedUser?.name]);

  const uniqueIterations = useMemo(() => {
    const iterations = new Set(allWorkItems.map(item => item.iterationPath));
    return Array.from(iterations).sort();
  }, [allWorkItems]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing) return;
      
      const newWidth = window.innerWidth - e.clientX;
      // Min width: 300px, Max width: 70% of window
      const maxWidth = Math.floor(window.innerWidth * 0.7);
      if (newWidth >= 300 && newWidth <= maxWidth) {
        setPanelWidth(newWidth);
      }
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    if (isResizing) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing]);

  // All hooks are declared above this guard so hook order stays stable across renders.
  if (!workItem) return null;

  const adoOrg = env.VITE_ADO_ORG;
  const adoProject = env.VITE_ADO_PROJECT;
  const adoUrl = `https://dev.azure.com/${adoOrg}/${adoProject}/_workitems/edit/${workItem.id}`;

  const handleRemoveDueDate = async () => {
    await onUpdateDueDate(workItem.id, null);
    // Wait for the API request to complete
    await new Promise(resolve => setTimeout(resolve, 500));
  };

  const handleFieldChange = async (field: string, value: any) => {
    if (onUpdateField) {
      await onUpdateField(workItem.id, field, value);
      // Small delay to ensure better flow before UI reflects the change
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  };

  const handleAddTag = async () => {
    if (newTag.trim() && onUpdateField) {
      const currentTags = workItem.tags ? workItem.tags.split(';').map(t => t.trim()).filter(t => t) : [];
      const trimmedNewTag = newTag.trim();
      
      // Don't add duplicate tags
      if (!currentTags.includes(trimmedNewTag)) {
        const updatedTags = [...currentTags, trimmedNewTag].join('; ');
        await handleFieldChange('tags', updatedTags);
      }
      setNewTag('');
    }
  };

  const handleRemoveTag = async (tagToRemove: string) => {
    if (onUpdateField) {
      const currentTags = workItem.tags ? workItem.tags.split(';').map(t => t.trim()).filter(t => t) : [];
      const updatedTags = currentTags.filter(tag => tag !== tagToRemove).join('; ');
      await handleFieldChange('tags', updatedTags);
    }
  };

  const handleDueDateEdit = () => {
    setTempDueDate(workItem.dueDate || '');
    setDueDateReason('');
    setShowReasonInput(false);
    setIsEditingDueDate(true);
  };

  const handleDueDateSave = async () => {
    if (tempDueDate && tempDueDate !== workItem.dueDate) {
      // Show reason input before saving
      if (!showReasonInput) {
        setShowReasonInput(true);
        return;
      }
      
      // Save with reason
      const finalReason = dueDateReason === 'Other' ? customReason : dueDateReason;
      await onUpdateDueDate(workItem.id, tempDueDate, finalReason);
      // Wait for the API request to complete before closing edit mode
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    setIsEditingDueDate(false);
    setShowReasonInput(false);
    setDueDateReason('');
    setCustomReason('');
  };

  const handleDueDateCancel = () => {
    setIsEditingDueDate(false);
    setShowReasonInput(false);
    setTempDueDate('');
    setDueDateReason('');
    setCustomReason('');
  };

  const handleQADateEdit = () => {
    setTempQADate(workItem.qaCompleteDate || '');
    setIsEditingQADate(true);
  };

  const handleQADateSave = async () => {
    if (onUpdateField) {
      await onUpdateField(workItem.id, 'qaCompleteDate', tempQADate || undefined);
      // Wait for the API request to complete before closing edit mode
      await new Promise(resolve => setTimeout(resolve, 500));
      setIsEditingQADate(false);
    }
  };

  const handleQADateCancel = () => {
    setIsEditingQADate(false);
    setTempQADate('');
  };

  const handleRemoveQADate = async () => {
    if (onUpdateField) {
      await onUpdateField(workItem.id, 'qaCompleteDate', undefined);
    }
  };

  const handleTargetDateEdit = () => {
    setTempTargetDate(workItem.targetDate || '');
    setIsEditingTargetDate(true);
  };

  const handleTargetDateSave = async () => {
    if (onUpdateField) {
      await onUpdateField(workItem.id, 'targetDate', tempTargetDate || undefined);
      // Wait for the API request to complete before closing edit mode
      await new Promise(resolve => setTimeout(resolve, 500));
      setIsEditingTargetDate(false);
    }
  };

  const handleTargetDateCancel = () => {
    setIsEditingTargetDate(false);
    setTempTargetDate('');
  };

  const handleRemoveTargetDate = async () => {
    if (onUpdateField) {
      await onUpdateField(workItem.id, 'targetDate', undefined);
    }
  };

  const handleChildSelect = (child: WorkItem) => {
    // Add current work item to navigation history
    setNavigationHistory(prev => [...prev, workItem.id]);
    
    // Store the current Epic ID before navigating to child (for backward compatibility)
    if (workItem.workItemType === 'Epic') {
      setParentEpicId(workItem.id);
    }
    onSelectItem(child);
  };

  const handleRelatedItemSelect = (item: WorkItem) => {
    // Add current work item to navigation history
    setNavigationHistory(prev => [...prev, workItem.id]);
    onSelectItem(item);
  };

  const handleBackToPrevious = () => {
    if (navigationHistory.length > 0) {
      const previousId = navigationHistory[navigationHistory.length - 1];
      const previousItem = allWorkItems.find(item => item.id === previousId);
      
      if (previousItem) {
        // Remove the last item from history
        setNavigationHistory(prev => prev.slice(0, -1));
        onSelectItem(previousItem);
      }
    }
  };

  const handleBackToEpic = () => {
    if (parentEpicId) {
      const epicItem = allWorkItems.find(item => item.id === parentEpicId);
      if (epicItem) {
        setParentEpicId(null);
        onSelectItem(epicItem);
      }
    }
  };

  const handleLinkToReleaseEpic = async () => {
    if (!selectedEpicId) return;
    
    setIsLinkingToEpic(true);
    setLinkResultMessage(null);
    
    try {
      const response = await fetch(`/api/releases/${selectedEpicId}/link-related`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workItemIds: [workItem.id],
          project,
          areaPath,
        }),
      });

      if (response.ok) {
        setLinkResultMessage({
          type: 'success',
          message: `Successfully linked work item #${workItem.id} to release epic!`
        });
        setShowLinkConfirmModal(false);
        setSelectedEpicId(null);
        // Refresh current parent epic
        setCurrentParentEpic(null);
        setTimeout(() => setLinkResultMessage(null), 5000);
      } else {
        const error = await response.json();
        setLinkResultMessage({
          type: 'error',
          message: `Failed to link: ${error.error || 'Unknown error'}`
        });
        setShowLinkConfirmModal(false);
      }
    } catch (error) {
      console.error('Error linking to release epic:', error);
      setLinkResultMessage({
        type: 'error',
        message: 'Failed to link work item to release epic'
      });
      setShowLinkConfirmModal(false);
    } finally {
      setIsLinkingToEpic(false);
    }
  };

  const handleUnlinkFromReleaseEpic = async () => {
    if (!currentParentEpic) return;
    
    setIsUnlinking(true);
    setLinkResultMessage(null);
    
    try {
      const response = await fetch(`/api/releases/${currentParentEpic.id}/unlink-related`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workItemIds: [workItem.id],
          project,
          areaPath,
        }),
      });

      if (response.ok) {
        setLinkResultMessage({
          type: 'success',
          message: `Successfully unlinked work item #${workItem.id} from release epic!`
        });
        setShowUnlinkConfirmModal(false);
        setCurrentParentEpic(null);
        setTimeout(() => setLinkResultMessage(null), 5000);
      } else {
        const error = await response.json();
        setLinkResultMessage({
          type: 'error',
          message: `Failed to unlink: ${error.error || 'Unknown error'}`
        });
        setShowUnlinkConfirmModal(false);
      }
    } catch (error) {
      console.error('Error unlinking from release epic:', error);
      setLinkResultMessage({
        type: 'error',
        message: 'Failed to unlink work item from release epic'
      });
      setShowUnlinkConfirmModal(false);
    } finally {
      setIsUnlinking(false);
    }
  };

  const handleResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  };

  return (
    <div className="details-panel" style={{ width: `${panelWidth}px` }}>
      <div 
        className="details-resize-handle" 
        onMouseDown={handleResizeStart}
        style={{ cursor: isResizing ? 'ew-resize' : 'col-resize' }}
      />
      <div className="details-header">
        <h3>Work Item Details</h3>
        {isSaving && <span className="saving-badge">Saving...</span>}
        {navigationHistory.length > 0 && (
          <button onClick={handleBackToPrevious} className="back-to-epic-btn" title="Go back to previous work item" {...{ 'data-testid': 'details-panel-go-back-to-previous-work-item-btn' }}>
            Back
          </button>
        )}
        {parentEpicId && !navigationHistory.length && (
          <button onClick={handleBackToEpic} className="back-to-epic-btn" title="Back to Epic" {...{ 'data-testid': 'details-panel-back-to-epic-btn' }}>
            Back to Epic
          </button>
        )}
        {(assistantEnabled || isSuperAdmin) && can('calendar:view') && onOpenAssistant &&
          !(TERMINAL_WORK_ITEM_STATES as readonly string[]).includes(workItem.state) && (
          <button
            className="details-assistant-btn"
            onClick={() => onOpenAssistant(workItem.id, workItem.title)}
            title="Open Work-Item Assistant — AI-propose Description / Acceptance Criteria changes"
            aria-label="Open Work-Item Assistant"
           {...{ 'data-testid': 'details-panel-open-work-item-assistant-btn' }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
            </svg>
            Assistant
          </button>
        )}
        <button onClick={onClose} className="close-btn" {...{ 'data-testid': 'details-panel-close-btn' }}>
          ×
        </button>
      </div>
      <div className="details-content">
        <div className="detail-row">
          <span className="detail-label">ID:</span>
          <span className="detail-value">#{workItem.id}</span>
        </div>
        <div className="detail-row">
          <span className="detail-label">Title:</span>
          <span className="detail-value">{workItem.title}</span>
        </div>
        <div className="detail-row">
          <span className="detail-label">Tags:</span>
          <div className="detail-tags">
            {workItem.tags && workItem.tags.trim() !== '' ? (
              workItem.tags.split(';').map((tag, index) => (
                <span key={index} className="tag-badge">
                  {tag.trim()}
                  {onUpdateField && (
                    <button 
                      className="tag-remove-btn"
                      onClick={() => handleRemoveTag(tag.trim())}
                      title="Remove tag"
                     {...{ 'data-testid': 'details-panel-remove-tag-btn' }}>
                      ×
                    </button>
                  )}
                </span>
              ))
            ) : (
              <span className="detail-value-empty">No tags</span>
            )}
            {onUpdateField && (
              <div className="tag-input-container">
                <input
                  type="text"
                  className="tag-input"
                  placeholder="Add tag..."
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyPress={(e) => {
                    if (e.key === 'Enter') {
                      handleAddTag();
                    }
                  }}
                 {...{ 'data-testid': 'details-panel-add-tag-input' }} />
                <button 
                  className="tag-add-btn"
                  onClick={handleAddTag}
                  disabled={!newTag.trim()}
                 {...{ 'data-testid': 'details-panel-tag-add-btn' }}>
                  Add
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="detail-row">
          <span className="detail-label">Type:</span>
          <span className="detail-value" style={{
            fontWeight: workItem.workItemType === 'Epic' ? 700 : 'normal',
            color: workItem.workItemType === 'Epic' ? '#7B68EE' : 'inherit'
          }}>
            {workItem.workItemType === 'Epic' && '👑 '}
            {workItem.workItemType}
          </span>
        </div>
        <div className="detail-row">
          <span className="detail-label">State:</span>
          <select 
            className="detail-select"
            value={workItem.state}
            onChange={(e) => handleFieldChange('state', e.target.value)}
            disabled={!onUpdateField}
           {...{ 'data-testid': 'details-panel-detail-select' }}>
            {uniqueStates.map(state => (
              <option key={state} value={state}>{state}</option>
            ))}
          </select>
        </div>
        <div className="detail-row">
          <span className="detail-label">Assigned To:</span>
          <select 
            className="detail-select"
            value={workItem.assignedTo || ''}
            onChange={(e) => handleFieldChange('assignedTo', e.target.value || undefined)}
            disabled={!onUpdateField}
           {...{ 'data-testid': 'details-panel-detail-select-2' }}>
            <option value="">Unassigned</option>
            {uniqueAssignees.map(assignee => (
              <option key={assignee} value={assignee}>{assignee}</option>
            ))}
          </select>
        </div>
        {(workItem.workItemType === 'Product Backlog Item' || workItem.workItemType === 'Technical Backlog Item') && (
          <div className="detail-row">
            <span className="detail-label">Dev Due Date:</span>
            {isEditingDueDate ? (
              <div className="detail-date-edit-container">
                <div className="detail-date-edit">
                  <input 
                    type="date"
                    className="detail-date-input"
                    value={tempDueDate}
                    onChange={(e) => setTempDueDate(e.target.value)}
                   {...{ 'data-testid': 'details-panel-detail-date-input' }} />
                  <button onClick={handleDueDateSave} className="date-save-btn" {...{ 'data-testid': 'details-panel-date-save-btn' }}>✓</button>
                  <button onClick={handleDueDateCancel} className="date-cancel-btn" {...{ 'data-testid': 'details-panel-date-cancel-btn' }}>✕</button>
                </div>
                {showReasonInput && (
                  <div className="detail-reason-input">
                    <label className="reason-label">Reason for date change:</label>
                    <select 
                      className="reason-select"
                      value={dueDateReason}
                      onChange={(e) => setDueDateReason(e.target.value)}
                      autoFocus
                     {...{ 'data-testid': 'details-panel-reason-select' }}>
                      <option value="">Select a reason...</option>
                      <option value="Scope change">Scope change</option>
                      <option value="Dependencies">Dependencies</option>
                      <option value="Resource availability">Resource availability</option>
                      <option value="Technical complexity">Technical complexity</option>
                      <option value="Priority shift">Priority shift</option>
                      <option value="Customer request">Customer request</option>
                      <option value="Other">Other</option>
                    </select>
                    {dueDateReason === 'Other' && (
                      <textarea
                        className="reason-textarea"
                        placeholder="Please specify the reason..."
                        value={customReason}
                        onChange={(e) => setCustomReason(e.target.value)}
                        rows={3}
                       {...{ 'data-testid': 'details-panel-please-specify-the-reason-textarea' }} />
                    )}
                    <div className="reason-buttons">
                      <button 
                        onClick={handleDueDateSave} 
                        className="reason-confirm-btn"
                        disabled={!dueDateReason || (dueDateReason === 'Other' && !customReason.trim())}
                       {...{ 'data-testid': 'details-panel-reason-confirm-btn' }}>
                        Confirm Change
                      </button>
                      <button onClick={handleDueDateCancel} className="reason-cancel-btn" {...{ 'data-testid': 'details-panel-reason-cancel-btn' }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="detail-date-display">
                <span className="detail-value">{workItem.dueDate || 'Not set'}</span>
                <button onClick={handleDueDateEdit} className="date-edit-btn" {...{ 'data-testid': 'details-panel-date-edit-btn' }}>Edit</button>
                {workItem.dueDate && (
                  <button onClick={handleRemoveDueDate} className="date-remove-btn" {...{ 'data-testid': 'details-panel-date-remove-btn' }}>Remove</button>
                )}
              </div>
            )}
          </div>
        )}
        {(workItem.state === 'Ready For Test' || workItem.state === 'In Test') && (
          <div className="detail-row">
            <span className="detail-label">QA Complete Date:</span>
            {isEditingQADate ? (
              <div className="detail-date-edit">
                <input 
                  type="date"
                  className="detail-date-input"
                  value={tempQADate}
                  onChange={(e) => setTempQADate(e.target.value)}
                 {...{ 'data-testid': 'details-panel-detail-date-input-2' }} />
                <button onClick={handleQADateSave} className="date-save-btn" {...{ 'data-testid': 'details-panel-date-save-btn-2' }}>✓</button>
                <button onClick={handleQADateCancel} className="date-cancel-btn" {...{ 'data-testid': 'details-panel-date-cancel-btn-2' }}>✕</button>
              </div>
            ) : (
              <div className="detail-date-display">
                <span className="detail-value">{workItem.qaCompleteDate || 'Not set'}</span>
                <button onClick={handleQADateEdit} className="date-edit-btn" {...{ 'data-testid': 'details-panel-date-edit-btn-2' }}>Edit</button>
                {workItem.qaCompleteDate && (
                  <button onClick={handleRemoveQADate} className="date-remove-btn" {...{ 'data-testid': 'details-panel-date-remove-btn-2' }}>Remove</button>
                )}
              </div>
            )}
          </div>
        )}
        {(workItem.workItemType === 'Epic' || workItem.workItemType === 'Feature' || workItem.workItemType === 'Bug' || workItem.workItemType === 'Production Issue') && (
          <div className="detail-row">
            <span className="detail-label">Target Date:</span>
            {isEditingTargetDate ? (
              <div className="detail-date-edit">
                <input 
                  type="date"
                  className="detail-date-input"
                  value={tempTargetDate}
                  onChange={(e) => setTempTargetDate(e.target.value)}
                 {...{ 'data-testid': 'details-panel-detail-date-input-3' }} />
                <button onClick={handleTargetDateSave} className="date-save-btn" {...{ 'data-testid': 'details-panel-date-save-btn-3' }}>✓</button>
                <button onClick={handleTargetDateCancel} className="date-cancel-btn" {...{ 'data-testid': 'details-panel-date-cancel-btn-3' }}>✕</button>
              </div>
            ) : (
              <div className="detail-date-display">
                <span className="detail-value" style={{ 
                  color: workItem.workItemType === 'Epic' ? '#7B68EE' : 
                         workItem.workItemType === 'Feature' ? '#FFA500' : 
                         workItem.workItemType === 'Production Issue' ? '#B45309' : '#DC143C', 
                  fontWeight: 600 
                }}>
                  {workItem.targetDate || 'Not set'}
                </span>
                <button onClick={handleTargetDateEdit} className="date-edit-btn" {...{ 'data-testid': 'details-panel-date-edit-btn-3' }}>Edit</button>
                {workItem.targetDate && (
                  <button onClick={handleRemoveTargetDate} className="date-remove-btn" {...{ 'data-testid': 'details-panel-date-remove-btn-3' }}>Remove</button>
                )}
              </div>
            )}
          </div>
        )}
        {workItem.workItemType === 'Epic' && (
          <EpicProgress 
            epicId={workItem.id} 
            project={project} 
            areaPath={areaPath}
            onSelectChild={handleChildSelect}
          />
        )}
        {(workItem.workItemType === 'Product Backlog Item' || workItem.workItemType === 'Technical Backlog Item' || workItem.workItemType === 'Feature') && (
          <div className="related-items-section">
            <div 
              className="related-items-header"
              onClick={() => setShowRelatedItems(!showRelatedItems)}
             {...{ 'data-testid': 'details-panel-related-items-header' }}>
              <span className="related-items-title">
                {showRelatedItems ? '▼' : '▶'} Related Items ({relatedItems.length})
              </span>
            </div>
            {showRelatedItems && (
              <div className="related-items-content">
                {isLoadingRelations ? (
                  <div className="related-items-loading">Loading...</div>
                ) : relatedItems.length === 0 ? (
                  <div className="related-items-empty">No related items</div>
                ) : (
                  <ul className="related-items-list">
                    {relatedItems.map(item => (
                      <li 
                        key={item.id} 
                        className="related-item"
                        onClick={() => handleRelatedItemSelect(item)}
                       {...{ 'data-testid': `details-panel-related-item-${item.id}` }}>
                        <div className="related-item-header">
                          <span className="related-item-id">#{item.id}</span>
                          <span className="related-item-type">{item.workItemType}</span>
                          <span className={`related-item-state state-${item.state.toLowerCase().replace(/\s+/g, '-')}`}>
                            {item.state}
                          </span>
                        </div>
                        <div className="related-item-title">{item.title}</div>
                        {item.assignedTo && (
                          <div className="related-item-assignee">
                            Assigned to: {item.assignedTo}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Generated Test Cases Section */}
        {canViewTestCases && (
          <div className="related-items-section">
            <div
              className="related-items-header"
              onClick={() => setShowTestCases(!showTestCases)}
             {...{ 'data-testid': 'details-panel-test-cases-header' }}>
              <span className="related-items-title">
                {showTestCases ? '▼' : '▶'} Test Cases
                {showTestCases && testCaseData ? ` (${testCaseData.totalCases})` : ''}
              </span>
            </div>
            {showTestCases && (
              <div className="related-items-content">
                {isLoadingTestCases ? (
                  <div className="related-items-loading">Loading...</div>
                ) : isTestCaseError ? (
                  <div className="related-items-empty">Could not load test cases</div>
                ) : !testCaseData || testCaseData.totalCases === 0 ? (
                  <div className="related-items-empty">
                    No generated test cases linked to this work item
                  </div>
                ) : (
                  <>
                    {testCaseData.sources.map((source) => (
                      <div key={source.prdId} className="test-case-source">
                        From PRD <strong>{source.prdTitle}</strong> · matched at{' '}
                        {source.matchLevel} level
                      </div>
                    ))}
                    {testCaseData.suites.map((suite) => (
                      <div key={suite.pbiId} className="test-case-suite">
                        <div className="test-case-suite-header">
                          <span className="related-item-id">{suite.pbiId}</span>
                          <span className="test-case-suite-title">{suite.pbiTitle}</span>
                          <span className="related-item-type">
                            {suite.testCases.length}{' '}
                            {suite.testCases.length === 1 ? 'case' : 'cases'}
                          </span>
                        </div>
                        <ul className="related-items-list">
                          {suite.testCases.map((testCase) => {
                            const isExpanded = expandedTestCaseIds.has(testCase.id);
                            return (
                              <li
                                key={testCase.id}
                                className="related-item"
                                onClick={() =>
                                  setExpandedTestCaseIds((previous) => {
                                    const next = new Set(previous);
                                    if (next.has(testCase.id)) next.delete(testCase.id);
                                    else next.add(testCase.id);
                                    return next;
                                  })
                                }
                               {...{ 'data-testid': `details-panel-test-case-${testCase.id}` }}>
                                <div className="related-item-header">
                                  <span className="related-item-id">{testCase.id}</span>
                                  {testCase.tier && (
                                    <span className="related-item-type">{testCase.tier}</span>
                                  )}
                                  {testCase.persona && (
                                    <span className="related-item-type">{testCase.persona}</span>
                                  )}
                                </div>
                                <div className="related-item-title">{testCase.title}</div>
                                {isExpanded && (
                                  <div className="test-case-detail">
                                    {testCase.preconditions.length > 0 && (
                                      <>
                                        <div className="test-case-detail-label">Preconditions</div>
                                        <ul className="test-case-detail-list">
                                          {testCase.preconditions.map((precondition, index) => (
                                            <li key={`${testCase.id}-pre-${index}`}>{precondition}</li>
                                          ))}
                                        </ul>
                                      </>
                                    )}
                                    {testCase.steps.length > 0 && (
                                      <>
                                        <div className="test-case-detail-label">Steps</div>
                                        <ol className="test-case-detail-list">
                                          {testCase.steps.map((step) => (
                                            <li key={`${testCase.id}-step-${step.order}`}>
                                              {step.action}
                                              {step.expected && (
                                                <em className="test-case-expected">
                                                  {step.expected}
                                                </em>
                                              )}
                                            </li>
                                          ))}
                                        </ol>
                                      </>
                                    )}
                                    {testCase.expectedResult && (
                                      <>
                                        <div className="test-case-detail-label">
                                          Expected result
                                        </div>
                                        <div className="test-case-detail-text">
                                          {testCase.expectedResult}
                                        </div>
                                      </>
                                    )}
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {/* Due Date Changes Section */}
        {(workItem.workItemType === 'Product Backlog Item' || workItem.workItemType === 'Technical Backlog Item' || workItem.workItemType === 'Bug') && (
          <div className="related-items-section">
            <div 
              className="related-items-header"
              onClick={() => setShowDueDateChanges(!showDueDateChanges)}
             {...{ 'data-testid': 'details-panel-related-items-header-2' }}>
              <span className="related-items-title">
                {showDueDateChanges ? '▼' : '▶'} Due Date Changes ({dueDateChanges.length})
              </span>
            </div>
            {showDueDateChanges && (
              <div className="related-items-content">
                {isLoadingChanges ? (
                  <div className="related-items-loading">Loading...</div>
                ) : dueDateChanges.length === 0 ? (
                  <div className="related-items-empty">No due date changes found</div>
                ) : (
                  <ul className="related-items-list">
                    {dueDateChanges.map((change, index) => (
                      <li key={index} className="related-item">
                        <div className="related-item-header">
                          <span className="related-item-id">
                            {new Date(change.changedDate).toLocaleDateString()}
                          </span>
                          <span className="related-item-type">by {change.changedBy}</span>
                        </div>
                        <div className="related-item-title">
                          {change.oldDueDate ? new Date(change.oldDueDate).toLocaleDateString() : 'No Date'} → {change.newDueDate ? new Date(change.newDueDate).toLocaleDateString() : 'No Date'}
                        </div>
                        <div className="related-item-assignee">
                          Reason: {change.reason || 'No reason provided'}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Link to Release Epic */}
        <div className="link-to-release-section">
          <div 
            className="link-to-release-header"
            onClick={() => setShowLinkToEpic(!showLinkToEpic)}
           {...{ 'data-testid': 'details-panel-link-to-release-header' }}>
            <span className="link-to-release-title">
              {showLinkToEpic ? '▼' : '▶'} Link to Release Epic
            </span>
          </div>
          {showLinkToEpic && (
            <div className="link-to-release-content">
              {/* Show current parent epic if exists */}
              {isLoadingParentEpic ? (
                <div className="current-parent-loading">Loading current parent...</div>
              ) : currentParentEpic ? (
                <div className="current-parent-info">
                  <div className="current-parent-header">Currently Linked To:</div>
                  <div className="current-parent-details">
                    <div className="current-parent-text">
                      <span className="current-parent-id">#{currentParentEpic.id}</span>
                      <span className="current-parent-title">{currentParentEpic.version || currentParentEpic.title}</span>
                    </div>
                    <button
                      className="btn-unlink"
                      onClick={() => setShowUnlinkConfirmModal(true)}
                      title="Remove link to this release epic"
                     {...{ 'data-testid': 'details-panel-remove-link-to-this-release-epic-btn' }}>
                      🗑️
                    </button>
                  </div>
                </div>
              ) : (
                <div className="current-parent-info no-parent">
                  <span className="no-parent-icon">🔗</span>
                  <span className="no-parent-text">Not currently linked to any release epic</span>
                </div>
              )}

              {/* Result message */}
              {linkResultMessage && (
                <div className={`link-result-message ${linkResultMessage.type}`}>
                  {linkResultMessage.type === 'success' ? '✓' : '✕'} {linkResultMessage.message}
                </div>
              )}

              {isLoadingReleaseEpics ? (
                <div className="link-loading">Loading release epics...</div>
              ) : availableReleaseEpics.length === 0 ? (
                <div className="link-empty">No active release epics available</div>
              ) : (
                <div className="link-form">
                  <label className="link-label">Select Release Epic:</label>
                  <select
                    className="link-select"
                    value={selectedEpicId || ''}
                    onChange={(e) => setSelectedEpicId(e.target.value ? parseInt(e.target.value) : null)}
                    disabled={isLinkingToEpic}
                   {...{ 'data-testid': 'details-panel-link-select' }}>
                    <option value="">-- Select a release --</option>
                    {availableReleaseEpics.map(epic => (
                      <option key={epic.id} value={epic.id}>
                        {epic.version} ({epic.status})
                      </option>
                    ))}
                  </select>
                  <button
                    className="link-button"
                    onClick={() => setShowLinkConfirmModal(true)}
                    disabled={!selectedEpicId || isLinkingToEpic}
                   {...{ 'data-testid': 'details-panel-link-button-btn' }}>
                    Link to Release
                  </button>
                  <div className="link-info">
                    ℹ️ This will add this work item as a child of the selected release epic.
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Confirmation Modal */}
        {showLinkConfirmModal && selectedEpicId && (
          <div className="modal-overlay" onClick={() => setShowLinkConfirmModal(false)} {...{ 'data-testid': 'details-panel-modal-overlay' }}>
            <div className="modal-content" onClick={(e) => e.stopPropagation()} {...{ 'data-testid': 'details-panel-modal-content' }}>
              <div className="modal-header">
                <h3>Confirm Link to Release</h3>
                <button className="modal-close" onClick={() => setShowLinkConfirmModal(false)} {...{ 'data-testid': 'details-panel-modal-close-btn' }}>✕</button>
              </div>
              <div className="modal-body">
                <div className="modal-icon">🔗</div>
                <p className="modal-message">
                  Are you sure you want to link work item <strong>#{workItem.id}</strong> to release epic:
                </p>
                <div className="modal-epic-info">
                  <span className="modal-epic-version">
                    {availableReleaseEpics.find(e => e.id === selectedEpicId)?.version}
                  </span>
                  <span className="modal-epic-status">
                    {availableReleaseEpics.find(e => e.id === selectedEpicId)?.status}
                  </span>
                </div>
                {currentParentEpic && (
                  <div className="modal-warning">
                    ⚠️ This work item is currently linked to: <strong>{currentParentEpic.version || currentParentEpic.title}</strong>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button 
                  className="modal-btn modal-btn-cancel" 
                  onClick={() => setShowLinkConfirmModal(false)}
                  disabled={isLinkingToEpic}
                 {...{ 'data-testid': 'details-panel-modal-btn-cancel' }}>
                  Cancel
                </button>
                <button 
                  className="modal-btn modal-btn-confirm" 
                  onClick={handleLinkToReleaseEpic}
                  disabled={isLinkingToEpic}
                 {...{ 'data-testid': 'details-panel-modal-btn-confirm' }}>
                  {isLinkingToEpic ? 'Linking...' : 'Confirm Link'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Unlink Confirmation Modal */}
        {showUnlinkConfirmModal && currentParentEpic && (
          <div className="modal-overlay" onClick={() => setShowUnlinkConfirmModal(false)} {...{ 'data-testid': 'details-panel-modal-overlay-2' }}>
            <div className="modal-content" onClick={(e) => e.stopPropagation()} {...{ 'data-testid': 'details-panel-modal-content-2' }}>
              <div className="modal-header">
                <h3>Confirm Unlink from Release</h3>
                <button className="modal-close" onClick={() => setShowUnlinkConfirmModal(false)} {...{ 'data-testid': 'details-panel-modal-close-btn-2' }}>✕</button>
              </div>
              <div className="modal-body">
                <div className="modal-icon modal-icon-danger">🗑️</div>
                <p className="modal-message">
                  Are you sure you want to remove the link between work item <strong>#{workItem.id}</strong> and release epic:
                </p>
                <div className="modal-epic-info">
                  <span className="modal-epic-version">
                    {currentParentEpic.version || currentParentEpic.title}
                  </span>
                  <span className="modal-epic-id">
                    #{currentParentEpic.id}
                  </span>
                </div>
                <div className="modal-warning">
                  ⚠️ This will remove the hierarchical relationship. This action cannot be undone from here.
                </div>
              </div>
              <div className="modal-footer">
                <button 
                  className="modal-btn modal-btn-cancel" 
                  onClick={() => setShowUnlinkConfirmModal(false)}
                  disabled={isUnlinking}
                 {...{ 'data-testid': 'details-panel-modal-btn-cancel-2' }}>
                  Cancel
                </button>
                <button 
                  className="modal-btn modal-btn-danger" 
                  onClick={handleUnlinkFromReleaseEpic}
                  disabled={isUnlinking}
                 {...{ 'data-testid': 'details-panel-modal-btn-danger' }}>
                  {isUnlinking ? 'Unlinking...' : 'Remove Link'}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="detail-row">
          <span className="detail-label">Area Path:</span>
          <span className="detail-value">{workItem.areaPath}</span>
        </div>
        <div className="detail-row">
          <span className="detail-label">Iteration:</span>
          <select 
            className="detail-select"
            value={workItem.iterationPath}
            onChange={(e) => handleFieldChange('iterationPath', e.target.value)}
            disabled={!onUpdateField}
           {...{ 'data-testid': 'details-panel-detail-select-3' }}>
            {uniqueIterations.map(iteration => (
              <option key={iteration} value={iteration}>{iteration}</option>
            ))}
          </select>
        </div>

        {/* Work Item Type Specific Fields */}
        <div className="work-item-details-section">
          {/* PBI Fields: Description, Acceptance Criteria, Discussions */}
          {workItem.workItemType === 'Product Backlog Item' && (
            <>
              <RichTextField label="Description" content={workItem.description} defaultExpanded={true}  {...{ 'data-testid': 'details-panel-description-rich-text-field' }} />
              <RichTextField label="Acceptance Criteria" content={workItem.acceptanceCriteria}  {...{ 'data-testid': 'details-panel-acceptance-criteria-rich-text-field' }} />
              <RichTextField label="Discussions" content={isLoadingDiscussions ? 'Loading discussions...' : discussions}  {...{ 'data-testid': 'details-panel-discussions-rich-text-field' }} />
            </>
          )}

          {/* Bug Fields: Repro Steps, Discussion */}
          {(workItem.workItemType === 'Bug' || workItem.workItemType === 'Production Issue') && (
            <>
              <RichTextField label="Repro Steps" content={workItem.reproSteps} defaultExpanded={true}  {...{ 'data-testid': 'details-panel-repro-steps-rich-text-field' }} />
              <RichTextField label="Discussion" content={isLoadingDiscussions ? 'Loading discussions...' : discussions}  {...{ 'data-testid': 'details-panel-discussion-rich-text-field' }} />
            </>
          )}

          {/* TBI Fields: Description, Design, Discussion */}
          {workItem.workItemType === 'Technical Backlog Item' && (
            <>
              <RichTextField label="Description" content={workItem.description} defaultExpanded={true}  {...{ 'data-testid': 'details-panel-description-rich-text-field-2' }} />
              <RichTextField label="Design" content={workItem.design}  {...{ 'data-testid': 'details-panel-design-rich-text-field' }} />
              <RichTextField label="Discussion" content={isLoadingDiscussions ? 'Loading discussions...' : discussions}  {...{ 'data-testid': 'details-panel-discussion-rich-text-field-2' }} />
            </>
          )}

          {/* Epic Fields: Description, Acceptance Criteria, Discussions */}
          {workItem.workItemType === 'Epic' && (
            <>
              <RichTextField label="Description" content={workItem.description} defaultExpanded={true}  {...{ 'data-testid': 'details-panel-description-rich-text-field-3' }} />
              <RichTextField label="Acceptance Criteria" content={workItem.acceptanceCriteria}  {...{ 'data-testid': 'details-panel-acceptance-criteria-rich-text-field-2' }} />
              <RichTextField label="Discussions" content={isLoadingDiscussions ? 'Loading discussions...' : discussions}  {...{ 'data-testid': 'details-panel-discussions-rich-text-field-2' }} />
            </>
          )}

          {/* Feature Fields: Description, Acceptance Criteria */}
          {workItem.workItemType === 'Feature' && (
            <>
              <RichTextField label="Description" content={workItem.description} defaultExpanded={true}  {...{ 'data-testid': 'details-panel-description-rich-text-field-4' }} />
              <RichTextField label="Acceptance Criteria" content={workItem.acceptanceCriteria}  {...{ 'data-testid': 'details-panel-acceptance-criteria-rich-text-field-3' }} />
            </>
          )}
        </div>

        <div className="detail-row">
          <a
            href={adoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ado-link"
           {...{ 'data-testid': 'details-panel-ado-link' }}>
            Open in Azure DevOps →
          </a>
        </div>
      </div>
    </div>
  );
};
