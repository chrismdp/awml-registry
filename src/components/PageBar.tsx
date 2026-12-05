import type { ReactNode } from "react";
import { ChecksBadge, type CheckedFile } from "./Checks";
import { PanelButton } from "./HashPanel";

// The bar under the site header on a workflow's page and a system's map
// (#135): the owner and the title, cut off when too long, what checking found,
// the visibility and version, the view tabs, Info when the page has its panel,
// then the page's own actions. On a wide screen it is one line; narrower, the
// tabs take a line of their own under the rest; on a phone the title, the
// actions and the tabs take a line each (site.css).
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
      <div className="wf-bar-title">
        <div className="wf-bar-name">
          <p className="wf-bar-owner">{owner}</p>
          <h1>{title}</h1>
        </div>
        <div className="wf-bar-status">
          <ChecksBadge files={checks} />
          <span className="wf-bar-meta">{meta}</span>
        </div>
      </div>
      {tabs}
      <div className="wf-bar-actions">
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
      </div>
    </header>
  );
}
