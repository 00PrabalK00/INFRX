// Tiny unified-diff renderer. No external dep — Myers is overkill for
// the preview use case. We emit a hunk per contiguous change block.

function lines(s: string): string[] {
  return s.length === 0 ? [] : s.split("\n");
}

interface Op { kind: "eq" | "del" | "add"; line: string }

// Longest-common-subsequence row by row. Good enough up to ~5k lines per
// side, which is the cap we enforce above.
function lcsDiff(a: string[], b: string[]): Op[] {
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: Op[] = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { out.push({ kind: "eq", line: a[i]! }); i += 1; j += 1; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { out.push({ kind: "del", line: a[i]! }); i += 1; }
    else { out.push({ kind: "add", line: b[j]! }); j += 1; }
  }
  while (i < m) { out.push({ kind: "del", line: a[i++]! }); }
  while (j < n) { out.push({ kind: "add", line: b[j++]! }); }
  return out;
}

export function previewDiff(oldText: string, newText: string, opts: { context?: number; maxLines?: number } = {}): string {
  const context = opts.context ?? 2;
  const maxLines = opts.maxLines ?? 200;
  const a = lines(oldText);
  const b = lines(newText);
  if (a.length > 5000 || b.length > 5000) {
    return `[diff skipped: file too large (${a.length} → ${b.length} lines)]`;
  }
  const ops = lcsDiff(a, b);
  // Trim runs of "eq" lines down to `context` on each side of a change.
  const trimmed: Op[] = [];
  let lastChange = -Infinity;
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]!;
    if (op.kind !== "eq") {
      lastChange = i;
      trimmed.push(op);
      continue;
    }
    // Look ahead for the next change.
    let next = -1;
    for (let k = i + 1; k < ops.length; k += 1) {
      if (ops[k]!.kind !== "eq") { next = k; break; }
    }
    const distFromLast = i - lastChange;
    const distToNext = next === -1 ? Infinity : next - i;
    if (distFromLast <= context || distToNext <= context) trimmed.push(op);
    else if (trimmed.length && trimmed[trimmed.length - 1]!.line !== "…") trimmed.push({ kind: "eq", line: "…" });
  }
  const rendered = trimmed.slice(0, maxLines).map((op) => {
    if (op.kind === "del") return `[31m- ${op.line}[0m`;
    if (op.kind === "add") return `[32m+ ${op.line}[0m`;
    return `  ${op.line}`;
  });
  if (trimmed.length > maxLines) rendered.push(`… (${trimmed.length - maxLines} more lines)`);
  return rendered.join("\n");
}
