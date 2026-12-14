// Fixture client for the public Board stream. Depends on wire shapes only.
export function createFixtureBoardPeer() {
  const boards = new Map();
  const summaries = new Map();
  const key = (host, effort) => JSON.stringify([host, effort]);
  const read = (host, effort) => boards.get(key(host, effort))?.board;

  function snapshot(host, effort, board, fromLegacyReconnect = false) {
    const scope = key(host, effort);
    const previous = boards.get(scope);
    const old = previous?.board.revision;
    const next = board.revision;
    const retired = new Set(previous?.retired);
    if (board.host !== host || board.name !== effort) return "ignore";
    if (next && (next.host !== host || retired.has(next.epoch))) return "ignore";
    if (old) {
      if (!next && !fromLegacyReconnect) return "ignore";
      if (next?.epoch === old.epoch && next.sequence <= old.sequence) return "ignore";
      if (next?.epoch !== old.epoch) retired.add(old.epoch);
    }
    boards.set(scope, { board, retired });
    return "apply";
  }

  function receive(host, effort, { patch }) {
    const scope = key(host, effort);
    const current = boards.get(scope);
    const old = current?.board.revision;
    if ("summary" in patch) {
      const { summary, boardRevision } = patch;
      if (summary.host !== host || summary.name !== effort) return "ignore";
      summaries.set(scope, summary);
      if (!current || !boardRevision || boardRevision.host !== host || current.retired.has(boardRevision.epoch)) return "ignore";
      return old?.epoch === boardRevision.epoch && old.sequence >= boardRevision.sequence ? "ignore" : "refresh";
    }

    const next = patch.revision;
    if (patch.effort !== effort || (next && next.host !== host)) return "ignore";
    if (!current) return "refresh";
    if (next) {
      if (current.retired.has(next.epoch)) return "ignore";
      if (old?.epoch !== next.epoch) return "refresh";
      if (next.sequence <= old.sequence) return "ignore";
      if (next.sequence > old.sequence + 1) return "refresh";
    } else if (old) {
      return "refresh";
    }

    let board = current.board;
    if ("home" in patch) {
      if (patch.home.host !== host || patch.home.name !== effort) return "ignore";
      board = patch.home;
    } else if ("block" in patch) {
      const index = board.blocks.findIndex(row => row.id === patch.block);
      if (index === -1 || (patch.fields.id !== undefined && patch.fields.id !== patch.block)) return "refresh";
      const block = { ...board.blocks[index], ...patch.fields };
      board = { ...board, blocks: board.blocks.with(index, block) };
    } else if ("prs" in patch) {
      board = { ...board, prs: patch.prs };
    } else {
      board = { ...board, ...patch.fields, host, name: effort };
    }
    boards.set(scope, { board: next ? { ...board, revision: next } : board, retired: current.retired });
    return next ? "apply" : "legacy";
  }

  function render(host, effort) {
    const board = read(host, effort);
    return [
      `${board.session} @ ${board.host}`,
      ...board.blocks.map(row => `${row.name} [${row.state}] ${row.now}`),
      ...board.inbox.map(row => `${row.title}: ${row.text}`),
      ...board.prs.map(row => `${row.repo}#${row.n} [${row.state}; CI ${row.ci ?? "unknown"}] ${row.title}`),
      ...board.tickets.map(row => `${row.id} [${row.state}] ${row.title}`),
      ...(board.checkouts ?? []).map(row => `${row.path} (writer ${row.writer ?? "unassigned"})`),
      ...(board.queue ?? []).map(row => `${row.position}. ${row.name} [${row.status}] after ${row.after_name}`),
      ...(board.actions ?? []).map(row => `${row.at} ${row.action}`),
    ];
  }

  return { snapshot, receive, read, render, readSummary: (host, effort) => summaries.get(key(host, effort)) };
}
