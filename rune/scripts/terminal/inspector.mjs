// A live Rune window can advance its tree between reading a revision and acting on it.
// Retry the semantic action, then click the same exact control's centre (EFT-358's compare.mjs fallback).
export async function inspectorAction({ read, act, nudge, click, verb, attempts = 6 }) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const { revision, control } = await read();
    try { return await act(revision, control.key); }
    catch (error) { if (!error.message.includes("stale tree revision")) throw error; await nudge(); }
  }
  const { control, rect } = await read();
  if (verb !== "click" || !rect) throw Error(`${control.key} stayed stale`);
  const [x, y, width, height] = rect;
  return click(control.key, x + width / 2, y + height / 2);
}
