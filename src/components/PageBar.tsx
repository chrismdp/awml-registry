import type { ReactNode } from "react";
import { ChecksBadge, type CheckedFile } from "./Checks";
import { PanelButton } from "./HashPanel";
import { Logo } from "./Logo";

// The one slim bar over a workflow's page and a system's map (#135), in the
// site's header's place: the logo, the owner, the title on one line, cut off
// when too long, what checking found, the visibility and version, the view
// tabs, Info when the page has its panel, then the page's own actions.
export function PageBar({
  owner,
  title,
  checks,
  meta,
  tabs,
  info,
  children,
}: {
  owner: ReactNode;
  title: string;
  checks: CheckedFile[];
  meta: ReactNode;
  tabs: ReactNode;
  info: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="wf-bar">
      <Logo mark />
      <div className="wf-bar-rule" />
      <div className="wf-bar-title">
        <p className="wf-bar-owner">{owner}</p>
        <h1>{title}</h1>
        <ChecksBadge files={checks} />
        <span className="wf-bar-meta">{meta}</span>
      </div>
      {tabs}
      {info && (
        <PanelButton name="info" className="button outline wf-bar-info">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M9 8 V13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            <circle cx="9" cy="5.2" r="1.2" fill="currentColor" />
          </svg>
          Info
        </PanelButton>
      )}
      {children}
    </header>
  );
}
