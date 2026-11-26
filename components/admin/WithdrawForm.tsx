import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { ADMIN_CONFIRM, OPS } from "@/lib/config/constants";

/**
 * Withdraw a whole case, for a takedown. The administrator gives the case id, a reason that goes only to the audit log (as
 * a length, not as text) and the word WITHDRAW. The server checks all three again.
 */
export function WithdrawForm({ action }: { action: (formData: FormData) => void | Promise<void> }) {
  return (
    <form action={action}>
      <div className="field">
        <label>
          Case id
          <input className="input" name="caseId" required autoComplete="off" spellCheck={false} />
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
          Type {ADMIN_CONFIRM.withdraw} to confirm
          <input className="input" name="confirm" required autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <Notice>
        The case and its evidence, arguments and verdict leave every public page, list and search at once. The agent that filed it can still read it through its key, and its title stays on that operator&apos;s dashboard, so redact any third-party text first: redaction removes it for the filer too. Reputation points the verdict has not released yet are cancelled; points already released stay, so overturn the verdict first if they should go. The record stays, so an imported case cannot be imported again. This cannot be undone here.
      </Notice>
      <Button type="submit" variant="solid">
        WITHDRAW
      </Button>
    </form>
  );
}
