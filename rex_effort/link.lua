-- rex-effort serve's one link to Rex: rex do --all link.lua, with args fifo=PATH snap=PATH (rex_effort/serve.py).
-- Out, one JSON line each on stdout:
--   {"event": NAME, "session": ID, "block": ID}   every real event (never a client join / leave); block may be absent
--   {"id": N, "result": ...} | {"id": N, "error": TEXT}   the answer to request N (no result key: nil)
-- In, one JSON line each on the FIFO (a script can't read its stdin while it listens, so `cat FIFO` reads it for us):
--   {"id": N, "op": "call", "method": M, "args": {...}}   any Rex API call
--   {"id": N, "op": "block", "block": ID, "method": M, "args": {...}}   a block's method (process, format...)
--   {"id": N, "op": "snap", "args": {...}}               what `rex do snap.lua --args ...` returns
--   {"id": N, "op": "screen", "block": ID, "bytes": B}   the last B bytes of the block's screen and scrollback (trimmed, unwrapped)
-- Stops when the FIFO's writer goes away (serve exited).

local function out(t)
  print(rex.json.encode(t))
  io.stdout:flush()
end

-- rex.call returns nil and the error instead of raising: raise, so a request answers with it.
local function call(method, args)
  local r, err = rex.call(method, args)
  if r == nil and err then error(err, 0) end
  return r
end

-- A block's own method, by block id alone: block.method wants its session too.
local function block_method(block, method, args)
  local r = call("target.resolve", { kinds = { "session" }, queries = { "" }, context = { block_id = block } })
  local t = r.results and r.results[1] and r.results[1].target
  if not (t and t.session_id) then error("no block " .. block, 0) end
  return call("block.method", { session_id = t.session_id, block_id = block, method = method, args = args or {} })
end

local function screen(block, bytes)
  local function m(method, args) return block_method(block, method, args) end
  -- format counts from the start of the scrollback: ask for 1 byte to learn the total, then read the tail.
  local head = m("format", { trim = true, unwrap = true, max_bytes = 1 })
  if not head.id then return head.content or "" end
  local parts, offset = {}, math.max(0, head.total - bytes)
  repeat
    local r = m("blob_read", { id = head.id, offset = offset, max_bytes = 983040 })
    parts[#parts + 1] = r.data or ""
    offset = offset + #(r.data or "")
  until r.eof or (r.data or "") == ""
  return table.concat(parts)
end

-- A one-shot tail and an events-only listener for the headless read engine.
if rex.args.screen then return { text = screen(rex.args.screen, 65536) } end

local EVENTS = { "terminal.program_status_changed", "terminal.program_status_removed", "terminal.process_changed",
  "terminal.ports_changed", "terminal.child_exited", "terminal.title_changed", "terminal.pwd_changed",
  "terminal.desktop_notification", "block_created", "block_closed", "block_label_changed", "window_created",
  "window_closed", "window_label_changed", "session_label_changed", "session_view_changed", "session_created",
  "session_destroyed" }
for _, n in ipairs(EVENTS) do
  pcall(rex.on, n, function(ctx)
    local e = { event = n, session = ctx.session_id, block = ctx.block_id }
    out(rex.args.events_only and { event = e } or e)
  end)
end

if rex.args.events_only then
  out({ link = "up" })
  return
end

local snap = loadfile(rex.args.snap)("lib")
local OPS = {
  call = function(q) return call(q.method, q.args or {}) end,
  block = function(q) return block_method(q.block, q.method, q.args) end,
  snap = function(q) return snap(q.args or {}) end,
  screen = function(q) return screen(q.block, q.bytes or 65536) end,
}

local function handle(line)
  local ok, q = pcall(rex.json.decode, line)
  if not ok or type(q) ~= "table" then return end
  local op = OPS[q.op]
  if not op then return out({ id = q.id, error = "unknown op " .. tostring(q.op) }) end
  local done, r = pcall(op, q)
  if done then out({ id = q.id, result = r }) else out({ id = q.id, error = tostring(r) }) end
end

local buf = ""
local reader = rex.exec.start({ "cat", rex.args.fifo }, { detach = true, stdout = function(piece)
  buf = buf .. piece
  while true do
    local i = buf:find("\n", 1, true)
    if not i then break end
    local line = buf:sub(1, i - 1)
    buf = buf:sub(i + 1)
    handle(line)
  end
end })
if not reader then error("cannot read " .. rex.args.fifo) end
rex.every(0.5, function() if not reader:running() then rex.stop(0) end end)
