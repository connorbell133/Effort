-- rex-effort actions and hotkeys. Load from ~/.config/rex/init.lua with dofile("<this repo>/rex/effort.lua"). Reload: rex config reload
-- REX_EFFORT_BIN overrides the public CLI beside this file or on PATH.
local HOME = os.getenv("HOME")
local here = debug and debug.getinfo and (debug.getinfo(1, "S").source or ""):match("^@?(.*)/rex/[^/]+$")
local function present(path)
  local file = io.open(path, "rb")
  if not file then return false end
  local byte = file:read(1)
  file:close()
  return byte ~= nil
end

local function cli()
  local override = os.getenv("REX_EFFORT_BIN")
  if override and override ~= "" then return override end
  if here then
    local bundled = here .. "/cli/bin/rex-effort"
    if present(bundled) then return bundled end
    local sibling = here .. "/../../cli"
    if present(here .. "/engine-artifact.json") and present(sibling .. "/cli-artifact.json") then
      local entry = sibling .. "/bin/rex-effort"
      if present(entry) then return entry end
    end
    local source = here .. "/bin/rex-effort"
    if present(source) then return source end
  end
  return "rex-effort"
end

local BIN = cli()
local path = os.getenv("PATH")
local defaults = HOME .. "/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
local ENV = { PATH = path and path ~= "" and path .. ":" .. defaults or defaults, HOME = HOME }

rex.action{
  name  = "effort_inbox",
  title = "Effort: What Needs Me…",
  run   = function(ctx)
    local r, err = rex.exec({ BIN, "-e", ctx.session_id, "inbox" }, { env = ENV, timeout = 60 })
    if not r then error(err, 0) end
    if not r.ok then error(r.stderr, 0) end
    local items = rex.json.decode(r.stdout) or {}
    if #items == 0 then error("Nothing needs you", 0) end
    local id = rex.ui.pick{ title = "Needs you", placeholder = "Filter", items = items }
    if not id then return end
    if id:sub(1, 3) == "pr:" then
      rex.exec({ "rex", "open", id:sub(4) }, { env = ENV })
    else
      rex.session.focus_block{ block_id = id }
    end
  end,
}

rex.action{
  name  = "effort_board",
  title = "Effort: Go to Board (opens it if closed)",
  run   = function(ctx)
    local function find()
      local v = rex.call("session.view", { session_id = ctx.session_id }) or {}
      for _, w in ipairs(v.windows or {}) do
        if (w.label or ""):sub(1, 5) == "Board" then return w.window_id end
      end
    end
    local id = find()
    if not id then
      local r, err = rex.exec({ BIN, "-e", ctx.session_id, "open" }, { env = ENV, timeout = 60 })
      if not r then error(err, 0) end
      if not r.ok then error(r.stderr, 0) end
      id = find()
    end
    if id then rex.session.focus_window{ window_id = id } end
  end,
}

rex.action{
  name  = "effort_new",
  title = "Effort: New Effort…",
  run   = function(ctx)
    local name = rex.ui.input{ title = "Effort name (becomes the session label)" }
    if not name or name == "" then return end
    local repo = rex.ui.input{ title = "Repo checkout for the orchestrator", placeholder = os.getenv("HOME") .. "/Development/repos/" }
    if not repo or repo == "" then return end
    local agent = rex.ui.pick{ title = "Orchestrator", items = { { id = "claude", title = "Claude Code" }, { id = "codex", title = "Codex" } } }
    if not agent then return end
    local r, err = rex.exec({ BIN, "new", name, "--repo", repo, "--agent", agent }, { env = ENV, timeout = 60 })
    if not r then error(err, 0) end
    if not r.ok then error(r.stderr, 0) end
  end,
}

rex.bind("alt+cmd+a", "effort_inbox")
rex.bind("alt+cmd+s", "effort_board")
