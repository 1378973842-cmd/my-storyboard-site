import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { bindSelectMenu } from '../lib/selectMenu';

type DgSelectProps = {
  'aria-label': string;
  className?: string;
  title?: string;
  disabled?: boolean;
  value: string;
  options: readonly { id: string; label: string; disabled?: boolean }[];
  onChange: (value: string) => void;
};

export function DgSelect({ options, value, onChange, disabled, className, title, 'aria-label': label }: DgSelectProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find(option => option.id === value);
  const inactive = disabled || !options.some(option => !option.disabled);

  useLayoutEffect(() => {
    if (!open) return;
    if (inactive) return setOpen(false);
    return bindSelectMenu(trigger.current!, menu.current!, () => setOpen(false));
  }, [open, inactive, options, value]);

  return (
    <>
      <button
        ref={trigger} type="button" role="combobox" disabled={inactive}
        className={`dg-select-trigger ${className || ''}`} title={title || selected?.label}
        aria-label={label} aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? id : undefined}
        onClick={() => setOpen(previous => !previous)}
        onKeyDown={event => {
          if (!open && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
      >
        <span>{selected?.label ?? value}</span>
      </button>
      {open && createPortal(
        <div ref={menu} id={id} role="listbox" aria-label={label} className="dg-select-menu"
          onMouseDown={event => event.preventDefault()}>
          {options.map((option, index) => (
            <div key={option.id} id={`${id}-${index}`} role="option" className="dg-select-option"
              aria-selected={option.id === value} aria-disabled={!!option.disabled}
              onClick={event => {
                event.stopPropagation();
                if (option.disabled) return;
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
                if (option.id !== value) onChange(option.id);
              }}>
              <span>{option.label}</span>
            </div>
          ))}
        </div>, document.body,
      )}
    </>
  );
}
