"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode, type Ref } from "react";

// The panels a workflow's page opens over itself (#135): Info, the details
// the side panel once held, and Change, how to save the next version. Which
// is open is the address's fragment, #info or #change, so a link can open
// one, and only one is open at a time.
export type PanelName = "info" | "change";

export const panelIn = (hash: string): PanelName | null => (hash === "#info" ? "info" : hash === "#change" ? "change" : null);

// A panel opened or closed here changes the address without a hashchange, so
// it says so itself.
const CHANGED = "panelchange";

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener(CHANGED, onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener(CHANGED, onChange);
  };
}

// The panel open, null on the server, which has no fragment, so a page always
// comes closed and opens once it runs.
function useShown() {
  return useSyncExternalStore(
    subscribe,
    () => panelIn(window.location.hash),
    () => null,
  );
}

// Opens a panel, or closes the one open, keeping the rest of the address and
// adding nothing to the history.
function show(name: PanelName | null) {
  const { pathname, search } = window.location;
  window.history.replaceState(window.history.state, "", name ? `#${name}` : pathname + search);
  window.dispatchEvent(new Event(CHANGED));
}

// The header's button for a panel, pressed while it is open.
export function PanelButton({ name, className, children }: { name: PanelName; className: string; children: ReactNode }) {
  const open = useShown() === name;
  return (
    <button
      type="button"
      id={`${name}-button`}
      className={className}
      aria-pressed={open}
      aria-controls={`${name}-panel`}
      onClick={() => show(open ? null : name)}
    >
      {children}
    </button>
  );
}

// A panel, hidden until its button or the address opens it. The focus moves
// into it as it opens, and back to its button as it closes; Close or Escape
// closes it, but an Escape a dialog or a part's menu has is theirs.
export function HashPanel({ name, heading, children }: { name: PanelName; heading: string; children: ReactNode }) {
  const open = useShown() === name;
  const box = useRef<HTMLElement>(null);
  const was = useRef(open);
  useEffect(() => {
    if (open && !was.current) box.current?.focus();
    if (!open && was.current && panelIn(window.location.hash) === null) document.getElementById(`${name}-button`)?.focus();
    was.current = open;
  }, [open, name]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const at = e.target as Element | null;
      if (e.key !== "Escape" || e.defaultPrevented || at?.closest?.("dialog, .part-menu")) return;
      show(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <PanelBox name={name} heading={heading} open={open} onClose={() => show(null)} box={box}>
      {children}
    </PanelBox>
  );
}

// The panel as it is drawn: its heading and Close button, then what it holds,
// which scrolls inside it.
export function PanelBox({
  name,
  heading,
  open,
  onClose,
  box,
  children,
}: {
  name: PanelName;
  heading: string;
  open: boolean;
  onClose: () => void;
  box?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <aside id={`${name}-panel`} aria-label={heading} className={`panel ${name}-panel`} tabIndex={-1} hidden={!open} ref={box}>
      <div className="panel-head">
        <h2>{heading}</h2>
        <button type="button" aria-label="Close" className="panel-close" onClick={onClose}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3 L13 13 M13 3 L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <div className="panel-body">{children}</div>
    </aside>
  );
}
