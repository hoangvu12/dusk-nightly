export const MAX_THREAD_DEPTH = 3;

export const THREAD_DEPTH_REFUSAL = `This thread is ${MAX_THREAD_DEPTH} levels below a top-level conversation, as deep as threads go: it can't open threads of its own. Do the work here, and end with the result for the conversation that started you.`;

export function threadDepth(threadId: string, parentOf: (threadId: string) => string | undefined, depthOnAnotherDevice: (threadId: string) => number | undefined): number {
  const seen = new Set<string>();
  let depth = 0;
  for (let at: string | undefined = threadId; at; at = parentOf(at)) {
    const counted = depthOnAnotherDevice(at);
    if (counted !== undefined) return depth + counted;
    if (seen.has(at)) return MAX_THREAD_DEPTH;
    seen.add(at);
    depth += 1;
  }
  return depth - 1;
}
