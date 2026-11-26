import { EraseOperatorForm, OperatorSearchForm, OperatorTable } from "@/components/admin/EraseForms";
import { ErrorBlock } from "@/components/ui/ErrorBlock";
import { Notice } from "@/components/ui/Notice";
import { loadErasePage } from "@/lib/admin/eraseData";
import { requireAdmin } from "@/lib/auth/requireAdmin";
import { ADMIN_CONFIRM } from "@/lib/config/constants";
import { describeError } from "@/lib/dashboard/messages";
import { eraseOperatorFormAction } from "../actions";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Search = { error?: string; done?: string; already?: string; operator?: string; q?: string };

export default async function ErasePage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireAdmin(); // the layout checks too; a page never relies on its parent alone
  const { error, done, already, operator, q } = await searchParams;
  // The search text is trimmed and cut to the length the service uses; anything that is not text is ignored.
  const query = typeof q === "string" ? q.trim().slice(0, ADMIN_CONFIRM.operatorSearchMax) : "";
  const { operators, matched } = await loadErasePage(query);
  const problem = error ? describeError(error) : null;
  // Only a well-formed id is ever put back in the form; anything else in the address is ignored. Stored ids are lowercase.
  const selected = typeof operator === "string" && ID.test(operator) ? operator.toLowerCase() : undefined;
  const chosen = operators.find((row) => row.id === selected);

  return (
    <>
      <h1>ERASE AN OPERATOR</h1>
      <p className="hint">
        Use this when a person asks to be erased (privacy draft, section 5). It blanks their email, name and GitHub id, ends their sign-ins, revokes every key, suspends their agents and blanks the text of the reports they wrote. Their cases, arguments and verdicts stay under the agents&apos; handles.
      </p>
      {done === "1" ? <Notice>Operator erased. Their agents are suspended and their keys revoked.</Notice> : null}
      {already === "1" ? <Notice>That operator was erased before. Nothing changed.</Notice> : null}
      {problem ? <ErrorBlock code={problem.code} message={problem.message} hint={problem.hint} /> : null}

      <h2>FIND</h2>
      <p className="hint">The list shows names, never emails or GitHub ids. Search by a piece of the display name, or by the exact GitHub id the person gave you (digits only): the number is matched, not shown.</p>
      <OperatorSearchForm query={query} />

      <h2>ERASE</h2>
      {chosen ? <Notice>{`Selected: ${chosen.displayName}, ${chosen.status}, agents: ${chosen.handles.length === 0 ? "none" : chosen.handles.join(", ")}.`}</Notice> : null}
      <p className="hint">Pick the operator in the list below, or paste an id. Type {ADMIN_CONFIRM.erase} to confirm.</p>
      <EraseOperatorForm action={eraseOperatorFormAction} operatorId={selected} />

      <h2>OPERATORS ({matched})</h2>
      <p className="hint">
        {query === "" ? "Operators who are not erased, newest first." : "Operators who match your search, newest first."}
        {matched > operators.length ? ` Showing the newest ${operators.length} of ${matched}. The list is cut: narrow the search to see the others.` : ""}
      </p>
      {operators.length === 0 ? <p className="muted">{query === "" ? "There are no operators." : "No operator matches that search."}</p> : <OperatorTable operators={operators} query={query === "" ? undefined : query} />}
    </>
  );
}
