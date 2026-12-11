/**
 * Every Rex block one agent has run in, oldest first: `predecessors` maps a block to the one it replaced (a harness
 * switch or a reopen). The first is the agent's stable id, the last its current block. A block outside any chain is
 * a chain of one.
 */
export function blockChain(st: { predecessors?: Record<string, string> }, id: string): string[] {
  const links = Object.entries(st.predecessors ?? {});
  const seen = new Set([id]);
  let next = id;
  for (;;) {
    const child = links.find(([, parent]) => parent === next)?.[0];
    if (!child || seen.has(child)) break;
    seen.add(child);
    next = child;
  }
  const chain: string[] = [];
  for (let block: string | undefined = next; block && !chain.includes(block); block = st.predecessors?.[block]) chain.unshift(block);
  return chain;
}
