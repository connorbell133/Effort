-- What rex-effort asks Rex, in one process and one connection (rexapi.locate and rexapi.blocks run it with rex do;
-- link.lua loads it with loadfile(path)("lib") and gets the function, for serve's snap requests).
--   name=N block=B session=S  ->  { sid = the session N (a label or a session id) names, its current label, here = the caller's session (B, else S) }
--   sid=ID                    ->  { view = session.view, blocks = { {block, status, process, screen, ports} per terminal } }
--   sid=ID only=BLOCK         ->  { blocks = { that one block, if it is a terminal } } (no view: serve patches one block)
--   a session that is gone    ->  { blocks = {}, gone = true }
--   name= with an unknown block ->  { sid = nil } (the caller reports no Rex session)
local function snap(a)
  if a.name then
    local me
    if (a.block or "") ~= "" or (a.session or "") ~= "" then
      local ctx = {}
      if (a.block or "") ~= "" then ctx.block_id = a.block end
      if (a.session or "") ~= "" then ctx.session_id = a.session end
      -- A block or session Rex does not know answers nil: no session, not a Lua error (EFT-263).
      local r = rex.call("target.resolve", { kinds = { "session" }, queries = { "" }, context = ctx })
      local t = type(r) == "table" and r.results and r.results[1] and r.results[1].target
      me = t and t.session_id or nil
    end
    local sid, label
    if a.name == "" or a.name:sub(1, 6) == "block:" then
      sid = me
    else
      -- An id names the session whatever its label is now, and only while Rex still has it (EFT-299).
      local by_id = a.name:sub(1, 8) == "session:"
      for _, s in ipairs(rex.call("session.list", {}).sessions or {}) do
        if (by_id and s.session_id or s.label) == a.name then sid, label = s.session_id, s.label break end
      end
    end
    return { sid = sid, here = me, label = label }
  end

  local sid = a.sid
  local out = {}
  -- A session that is gone (no sid, or Rex answers nothing for it) has no blocks: say so instead of failing every tick.
  local ok, listed = false, nil
  if sid then ok, listed = pcall(rex.call, "session.list_blocks", { session_id = sid }) end
  if not ok or type(listed) ~= "table" then return { blocks = out, gone = true } end
  for _, b in ipairs(listed.blocks or {}) do
    if b.creator_name == "com.superlogical.terminal" and (a.only == nil or a.only == b.block_id) then
      local function m(method, args)
        local ok, r = pcall(rex.call, "block.method", { session_id = sid, block_id = b.block_id, method = method, args = args or {} })
        return ok and r or nil
      end
      out[#out + 1] = { block = b, status = m("program_status"), process = m("process"),
        screen = not a.metadata_only and m("format", { scrollback = false }) or nil, ports = m("ports") }
    end
  end
  if a.only then return { blocks = out } end
  local ok, view = pcall(rex.call, "session.view", { session_id = sid })
  return { view = ok and view or nil, blocks = out }
end

if ... == "lib" then return snap end
return snap(rex.args)
