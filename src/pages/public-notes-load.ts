import type { WorkbenchNotesApi } from "./workbench-notes-api";
import type { PrivateNoteItem } from "./workbench-agent-contracts";
import { PUBLIC_NOTES_SOURCE_APP } from "./public-notes-model";
/** The drawer and in-article marks use the same pagination boundary. */
export async function loadPublicNotes(client: Pick<WorkbenchNotesApi, "listItems">, signal?: AbortSignal) {
  const items: PrivateNoteItem[] = []; const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page=0; page<10; page++) {
    signal?.throwIfAborted();
    const result = await client.listItems({sourceApp: PUBLIC_NOTES_SOURCE_APP, limit:100, ...(cursor ? {cursor} : {})}, signal);
    signal?.throwIfAborted();
    items.push(...result.items);
    if (!result.hasMore) return {items,truncated:false};
    if (!result.nextCursor || seen.has(result.nextCursor)) return {items,truncated:true};
    cursor=result.nextCursor; seen.add(cursor);
  }
  return {items,truncated:true};
}
