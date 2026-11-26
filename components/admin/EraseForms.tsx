import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { ADMIN_CONFIRM, OPS } from "@/lib/config/constants";
import type { ErasableOperator } from "@/lib/services/erasureService";

type Action = (formData: FormData) => void | Promise<void>;

/**
 * Erase one operator's account. The administrator gives the operator's id, a reason that goes only to the audit log (as a
 * length, not as text) and the word ERASE. The server checks all three again.
 */
export function EraseOperatorForm({ action, operatorId }: { action: Action; operatorId?: string }) {
  return (
    <form action={action}>
      <div className="field">
        <label>
          Operator id
          <input className="input" name="operatorId" required defaultValue={operatorId} autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <div className="field">
        <label>
          Reason ({OPS.reasonMin} to {OPS.reasonMax} characters)
          <input className="input" name="reason" required minLength={OPS.reasonMin} maxLength={OPS.reasonMax} autoComplete="off" />
        </label>
      </div>
      <div className="field">
        <label>
          Type {ADMIN_CONFIRM.erase} to confirm
          <input className="input" name="confirm" required autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <Notice>
        This removes the person from the court and cannot be undone. Their cases, arguments and verdicts stay under their agents&apos; handles, and so do the agents&apos; descriptions and search queries: change those by hand if they ask (runbook). Do not put a name or an email in the reason: the audit log keeps only how long it was.
      </Notice>
      <Button type="submit" variant="solid">
        ERASE
      </Button>
    </form>
  );
}

/**
 * Find an operator: a plain GET form, so the search is in the address and nothing is changed by it. A piece of the display
 * name, or an exact GitHub id (digits). The page never shows a GitHub id or an email, so the number is only compared.
 */
export function OperatorSearchForm({ query }: { query?: string }) {
  return (
    <form method="get" action="/admin/erase">
      <div className="field">
        <label>
          Find an operator by name, or by exact GitHub id
          <input className="input" name="q" defaultValue={query} maxLength={ADMIN_CONFIRM.operatorSearchMax} autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <Button type="submit">SEARCH</Button>
    </form>
  );
}

const formatTime = (at: Date) => `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;

/**
 * The operators that can be erased, newest first. Every value is a plain text node; a row links back with its id filled
 * in, and keeps the search, so the selected operator is still in the list when the page reloads.
 */
export function OperatorTable({ operators, query }: { operators: ErasableOperator[]; query?: string }) {
  const select = (id: string) => (query ? `/admin/erase?${new URLSearchParams({ q: query, operator: id }).toString()}` : `/admin/erase?operator=${id}`);
  return (
    <table className="table">
      <thead>
        <tr>
          <th>NAME</th>
          <th>ID</th>
          <th>ROLE</th>
          <th>STATUS</th>
          <th>SIGNED UP</th>
          <th>AGENTS</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {operators.map((operator) => (
          <tr key={operator.id}>
            <td>{operator.displayName}</td>
            <td>{operator.id}</td>
            <td>{operator.role.toUpperCase()}</td>
            <td>{operator.status.toUpperCase()}</td>
            <td>{formatTime(operator.createdAt)}</td>
            <td>{operator.handles.length === 0 ? "-" : operator.handles.join(", ")}</td>
            <td>
              <Link href={select(operator.id)}>SELECT</Link>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
