# Godot MCP

Public MCP server so any AI agent (Muse, Claude, Craftable, Cybron) can create and run Godot 4 games.

- MCP endpoint: `POST /api/mcp` (streamable HTTP, JSON-RPC)
- Health: `GET /health`
- Auth for `tools/call`: header `x-api-key: <key>` or `Authorization: Bearer <key>` or `?key=<key>` (env `GODOT_MCP_KEY`)

## Tools
`godot_status`, `create_project`, `create_scene`, `write_script`, `run_project_headless`, `check_project`, `export_web`, `list_files`, `read_file`

Projects are sandboxed in `projects/`. Scripts with OS exec are blocked. One Godot job at a time, 60 req/min/IP.

## Connect (Claude)
Settings → Connectors → Add custom connector → URL `https://<host>/api/mcp?key=YOUR_KEY`
