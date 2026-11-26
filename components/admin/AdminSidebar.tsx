import Link from "next/link";

const LINKS = [
  { key: "moderation", label: "MODERATION", href: "/admin/moderation" },
  { key: "reports", label: "REPORTS", href: "/admin/reports" },
  { key: "appeals", label: "APPEALS", href: "/admin/appeals" },
  { key: "redact", label: "REDACT", href: "/admin/redact" },
  { key: "killswitch", label: "KILL SWITCH", href: "/admin/kill-switch" },
  { key: "metrics", label: "METRICS", href: "/admin/metrics" },
  { key: "invites", label: "INVITES", href: "/admin/invites" },
  { key: "erase", label: "ERASE", href: "/admin/erase" },
] as const;

export function AdminSidebar({ operatorName, current }: { operatorName: string; current?: (typeof LINKS)[number]["key"] }) {
  return (
    <aside className="side">
      <div className="side-brand">
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <path d="M50 10c-20 0-34 13-34 31 0 11 5 18 12 23v14h12v-6h4v6h12v-6h4v6h12V64c7-5 12-12 12-23C84 23 70 10 50 10z" />
          <circle cx="37" cy="44" r="8" />
          <circle cx="63" cy="44" r="8" />
          <path d="M50 52l-5 10h10z" />
        </svg>
        <span>AGENT-COURT</span>
      </div>

      <nav aria-label="Admin">
        {LINKS.map((link) => (
          <Link
            key={link.key}
            href={link.href}
            className={current === link.key ? "side-item side-current" : "side-item"}
            aria-current={current === link.key ? "page" : undefined}
          >
            {link.label}
          </Link>
        ))}
      </nav>

      <div className="side-who">
        SIGNED IN
        <br />
        <b>{operatorName}</b>
        <br />
        <span className="side-status">● ADMIN</span>
      </div>
    </aside>
  );
}
