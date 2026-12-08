-- Prints one JSON line per terminal status change, exit or layout change in a session.
-- The TUI runs: rex do -s SESSION watch.lua  (rex events --json does not carry status changes).
local function emit(kind, ctx)
  print(rex.json.encode({ kind = kind, block_id = ctx.block_id }))
  io.stdout:flush()
end
rex.on("terminal.program_status_changed", function(ctx) emit("status", ctx) end)
rex.on("terminal.child_exited", function(ctx) emit("exited", ctx) end)
rex.on("block_created", function(ctx) emit("layout", ctx) end)
rex.on("block_closed", function(ctx) emit("layout", ctx) end)
