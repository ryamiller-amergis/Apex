import React, { useEffect, useRef, useState } from 'react';
import styles from './IncidentTriageMultiSelect.module.css';

export interface MultiSelectOption {
  value: string;
  label: string;
}

interface MultiSelectOptionProps {
  label: string;
  emptyLabel: string;
  options: readonly MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  testIdPrefix: string;
  'data-testid'?: string;
}

export const IncidentTriageMultiSelect: React.FC<MultiSelectOptionProps> = ({
  label,
  emptyLabel,
  options,
  selected,
  onChange,
  testIdPrefix,
  'data-testid': dataTestId,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const toggle = (value: string) => {
    if (selected.includes(value)) {
      onChange(selected.filter((item) => item !== value));
    } else {
      onChange([...selected, value]);
    }
  };

  const summary =
    selected.length === 0
      ? emptyLabel
      : selected.length === 1
        ? options.find((opt) => opt.value === selected[0])?.label ?? selected[0]
        : `${selected.length} selected`;

  return (
    <div ref={rootRef} className={styles.root} {...{ 'data-testid': dataTestId ?? testIdPrefix }}>
      <span className={styles.label}>{label}</span>
      <button
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={`${label}: ${summary}`}
        onClick={() => setOpen((prev) => !prev)}
        {...{ 'data-testid': `${testIdPrefix}-trigger` }}
      >
        <span className={styles.summary}>{summary}</span>
        <span className={styles.caret} aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div
          className={styles.menu}
          role="listbox"
          aria-multiselectable="true"
          aria-label={label}
          {...{ 'data-testid': `${testIdPrefix}-menu` }}
        >
          {selected.length > 0 ? (
            <div className={styles.menuHeader}>
              <button
                type="button"
                className={styles.clearButton}
                onClick={() => onChange([])}
                {...{ 'data-testid': `${testIdPrefix}-clear` }}
              >
                Clear ({selected.length})
              </button>
            </div>
          ) : null}
          {options.length === 0 ? (
            <p className={styles.emptyOptions}>No options available</p>
          ) : (
            options.map((option) => {
              const checked = selected.includes(option.value);
              const safeId = option.value.replace(/[^a-z0-9_-]/gi, '_');
              return (
                <label key={option.value} className={styles.option}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(option.value)}
                    {...{ 'data-testid': `${testIdPrefix}-option-${safeId}` }}
                  />
                  <span>{option.label}</span>
                </label>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
};
