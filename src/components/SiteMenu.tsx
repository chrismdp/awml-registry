"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

// The comparison a compare page's address names (#141), /{owner}/{slug}/compare/{m}...{n}:
// the workflow's address and the two versions, m before n. Null on any other page.
export function comparisonIn(path: string): { base: string; from: number; to: number } | null {
  const m = /^(\/[^/]+\/[^/]+)\/compare\/([1-9]\d{0,8})\.\.\.([1-9]\d{0,8})$/.exec(path);
  return m && Number(m[2]) < Number(m[3]) ? { base: m[1], from: Number(m[2]), to: Number(m[3]) } : null;
}

// The site header on a phone (#141): a burger button that opens a menu of
// what the header holds wider, the main links then the account or Sign in,
// with first, on a compare page, "This comparison", opening either version,
// so Open version leaves the page's own bar. The address can't say whether
// the page found the comparison, so the stylesheet shows that section only
// beside a compare page's own view, never on a 404. A <details>, so it opens
// without scripts too; it closes again on the next page.
export function SiteMenu({ links, account }: { links: { href: string; label: string }[]; account: { href: string; label: string } }) {
  const path = usePathname();
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [path]);
  const comparison = comparisonIn(path);
  return (
    <details className="site-menu" ref={menu}>
      <summary aria-label="Menu">
        <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
          <path d="M3 6 H19 M3 11 H19 M3 16 H19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </summary>
      <nav className="site-menu-list" aria-label="Menu">
        {comparison && (
          <section className="site-menu-comparison">
            <h2>This comparison</h2>
            <Link href={`${comparison.base}/v/${comparison.to}`}>Open version {comparison.to}</Link>
            <Link href={`${comparison.base}/v/${comparison.from}`}>Open version {comparison.from}</Link>
          </section>
        )}
        <section>
          {links.map((l) => (
            <Link key={l.label} href={l.href}>
              {l.label}
            </Link>
          ))}
          <Link href={account.href}>{account.label}</Link>
        </section>
      </nav>
    </details>
  );
}
