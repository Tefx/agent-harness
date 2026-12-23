/**
 * Nunc working-memory branch projection for the btw extension.
 */

export function stripControlAndAnsi(text) {
  return String(text ?? "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripAnsiKeepNewlines(text) {
  return String(text ?? "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "")
    .trim();
}

function objectRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * Project the active selected-branch Nunc working-memory slots across both
 * `compaction` checkpoints and manual `nunc.memory` entries.
 *
 * Returns `{ status: "ok" | "empty" | "unavailable", slots: Array<{ id: string, text: string }> }`.
 */
export function extractNuncMemoryFromBranch(entries) {
  if (!Array.isArray(entries)) {
    return { status: "unavailable", slots: [] };
  }
  let rawSlots = [];
  let corrupt = false;
  for (const value of entries) {
    const entry = objectRecord(value);
    if (entry.type === "compaction") {
      const nunc = objectRecord(objectRecord(entry.details).nunc);
      if (Array.isArray(nunc.slots)) {
        rawSlots = nunc.slots;
        corrupt = false;
      } else {
        const summary = typeof entry.summary === "string" ? entry.summary.trim() : "";
        rawSlots = [];
        corrupt = false;
        if (summary.startsWith("Nunc working memory (session-local")) {
          try {
            const newline = summary.indexOf("\n");
            const parsed = newline >= 0 ? JSON.parse(summary.slice(newline + 1)) : null;
            if (Array.isArray(parsed)) {
              rawSlots = parsed;
            } else {
              corrupt = true;
            }
          } catch {
            // A corrupt checkpoint must not retain slots from an older branch checkpoint.
            corrupt = true;
          }
        } else if (summary) {
          rawSlots = [{ id: "legacy", text: summary }];
        }
      }
    } else if (entry.type === "custom" && entry.customType === "nunc.memory") {
      const nunc = objectRecord(objectRecord(entry.data).nunc);
      rawSlots = Array.isArray(nunc.slots) ? nunc.slots : [];
      corrupt = false;
    }
  }
  const slots = rawSlots.flatMap((value) => {
    const slot = objectRecord(value);
    if (typeof slot.id !== "string" || typeof slot.text !== "string") return [];
    const id = stripControlAndAnsi(slot.id);
    const text = stripAnsiKeepNewlines(slot.text);
    return id && text ? [{ id, text }] : [];
  });
  return {
    status: corrupt ? "unavailable" : slots.length > 0 ? "ok" : "empty",
    slots,
  };
}
