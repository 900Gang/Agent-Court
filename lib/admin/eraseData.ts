import "server-only";
import { getDb } from "@/db/client";
import { listErasableOperators, type ErasableOperator } from "@/lib/services/erasureService";

export type ErasePageData = { operators: ErasableOperator[]; matched: number };

/** Everything /admin/erase shows, from the real database, for an optional search text. Pages go through here instead of importing the database. */
export async function loadErasePage(search?: string): Promise<ErasePageData> {
  return listErasableOperators(getDb(), { search });
}
