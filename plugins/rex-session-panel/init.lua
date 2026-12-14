-- Session panel: one key opens `rex-pack view` in a layer over the window.
-- The panel lists this Rex session's workers by checkout, with PR and CI state,
-- and closes when you press q. It only reads; instructions still go through the Owner.
--
-- Install: add one line to ~/.config/rex/init.lua
--   dofile("/path/to/owner-stack/plugins/rex-session-panel/init.lua").setup()
-- Options, all optional:
--   key        the shortcut (default "shift+cmd+j")
--   materials  list a whole folder if any file in it mentions a job, with
--              matches first (default { ".owner-mode/*" } below each main repo)
--   bin        the rex-pack command as a list, to run another build
--              (default: ~/.local/bin/rex-pack on the machine the session runs on)

local M = {}

local SHELL = "com.superlogical.terminal.shell"
-- An old rex-pack has no `view`, and a layer closes with its program: keep the error on screen.
local FAILED = [[
printf '\nrex-pack view failed. It needs a rex-pack build that has the view command.\n'
printf 'Press enter to close.'; read -r _
]]
local RUN_GIVEN = '"$@" && exit 0\n' .. FAILED
local RUN_INSTALLED = '"$HOME/.local/bin/rex-pack" "$@" && exit 0\n' .. FAILED

function M.setup(opts)
  opts = opts or {}
  local materials = opts.materials or { ".owner-mode/*" }

  local function command(ctx)
    local out = { "sh", "-c", opts.bin and RUN_GIVEN or RUN_INSTALLED, "rex-pack" }
    for _, part in ipairs(opts.bin or {}) do out[#out + 1] = part end
    out[#out + 1] = "view"
    if ctx.block_id then
      out[#out + 1] = "--from"
      out[#out + 1] = ctx.block_id
    end
    for _, glob in ipairs(materials) do
      out[#out + 1] = "--materials"
      out[#out + 1] = glob
    end
    return out
  end

  rex.action{
    name = "session_panel",
    title = "Session Panel: Workers of This Session",
    description = "Workers by checkout with PR and CI state, their tasks, reports and shared material. Read-only.",
    category = "rex-pack",
    keywords = "rex-pack owner workers jobs agents panel worktree pr mr ci report",
    run = function(ctx)
      local _, err = rex.session.new_layer{
        bounds = { 0.06, 0.05, 0.88, 0.9 },
        focus = true,
        layout = { block = { flavor = SHELL, label = "workers", options = { command = command(ctx) } } },
      }
      if err ~= nil then error("session panel: couldn't open the layer: " .. tostring(err), 0) end
    end,
  }

  rex.bind(opts.key or "shift+cmd+j", "session_panel")
end

return M
