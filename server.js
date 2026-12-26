// Godot MCP — any AI agent can create/run Godot 4 games.
// Zero-dependency Node, streamable HTTP MCP: POST /api/mcp, GET /health.
// Auth for tools/call: x-api-key / Authorization: Bearer / ?key= (env GODOT_MCP_KEY)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = process.env.PORT || 7860;
const KEY = process.env.GODOT_MCP_KEY || '';
const ROOT = path.join(__dirname, '..', 'projects');
const GODOT = process.env.GODOT_BIN || (fs.existsSync('/usr/local/bin/godot') ? '/usr/local/bin/godot'
  : path.join(process.env.HOME || '', 'workspace/godot/Godot_v4.8-stable_linux.x86_64'));
fs.mkdirSync(ROOT, { recursive: true });
const rate = new Map();
let running = false;

const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9-_]/g, '-').replace(/-+/g, '-').slice(0, 60);
function projDir(name) {
  const s = slug(name); if (!s) throw new Error('project name required');
  const d = path.join(ROOT, s);
  if (!d.startsWith(ROOT)) throw new Error('bad path');
  return { slug: s, dir: d };
}
function safeFile(project, rel) {
  const { dir } = projDir(project);
  const clean = String(rel || '').replace(/^res:\/\//, '').replace(/\\/g, '/');
  if (!clean || clean.includes('..') || path.isAbsolute(clean)) throw new Error('bad file path');
  const full = path.join(dir, clean);
  if (!full.startsWith(dir)) throw new Error('path traversal blocked');
  return full;
}
const NODE_TYPES = ['Node','Node2D','Node3D','Control','Label','Button','Sprite2D','CharacterBody2D','CharacterBody3D','RigidBody2D','RigidBody3D','StaticBody2D','StaticBody3D','CollisionShape2D','CollisionShape3D','MeshInstance3D','Camera2D','Camera3D','DirectionalLight3D','OmniLight3D','WorldEnvironment','CanvasLayer','Timer','AudioStreamPlayer','Area2D','Area3D','Polygon2D','ColorRect','Panel','VBoxContainer','HBoxContainer'];
const cleanName = s => String(s || 'Node').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60) || 'Node';
function propVal(v) {
  if (typeof v === 'number' && isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'string') {
    if (/^(Vector2|Vector3|Color|Rect2)\([\d\s.,-]+\)$/.test(v)) return v;
    return JSON.stringify(v.slice(0, 500));
  }
  if (Array.isArray(v) && v.length <= 4 && v.every(x => typeof x === 'number')) return `Vector${v.length}(${v.join(', ')})`;
  return null;
}
function sceneText(rootType, rootName, nodes, scriptPath) {
  let out = `[gd_scene load_steps=${scriptPath ? 2 : 1} format=3]\n\n`;
  if (scriptPath) out += `[ext_resource type="Script" path="res://${scriptPath}" id="1"]\n\n`;
  out += `[node name="${cleanName(rootName)}" type="${rootType}"]\n`;
  if (scriptPath) out += `script = ExtResource("1")\n`;
  for (const n of (nodes || []).slice(0, 200)) {
    if (!NODE_TYPES.includes(n.type)) throw new Error('node type not allowed: ' + n.type);
    const parent = n.parent ? cleanName(n.parent) : '.';
    out += `\n[node name="${cleanName(n.name)}" type="${n.type}" parent="${parent}"]\n`;
    for (const [k, v] of Object.entries(n.properties || {})) {
      if (!/^[a-z_][a-z0-9_/]*$/.test(k)) continue;
      const pv = propVal(v); if (pv !== null) out += `${k} = ${pv}\n`;
    }
  }
  return out;
}
function runGodot(args, timeoutMs) {
  return new Promise(resolve => {
    if (running) return resolve({ ok: false, error: 'another Godot job running, retry shortly' });
    running = true;
    const p = spawn(GODOT, args, { env: { ...process.env, HOME: '/tmp' } });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); }, timeoutMs);
    p.stdout.on('data', d => { out = (out + d).slice(-20000); });
    p.stderr.on('data', d => { err = (err + d).slice(-20000); });
    p.on('error', e => { clearTimeout(t); running = false; resolve({ ok: false, error: String(e) }); });
    p.on('close', code => { clearTimeout(t); running = false; resolve({ ok: code === 0, exit_code: code, stdout: out, stderr: err }); });
  });
}
const BLOCKED = [/OS\s*\.\s*(execute|shell|kill|create_process)/, /DirAccess\s*\.\s*remove/, /FileAccess\s*\.\s*open\s*\(\s*["']\/(?!tmp)/, /JavaScriptBridge/, /eval\s*\(/];

const TOOLS = [
  { name: 'godot_status', description: 'Godot version, binary, projects list', inputSchema: { type: 'object', properties: {} } },
  { name: 'create_project', description: 'Create Godot project with main scene+script. dimension 2d|3d', inputSchema: { type: 'object', properties: { name: { type: 'string' }, dimension: { type: 'string', enum: ['2d', '3d'] } }, required: ['name'] } },
  { name: 'create_scene', description: 'Create .tscn scene in project. nodes: [{name,type,parent,properties}]', inputSchema: { type: 'object', properties: { project: { type: 'string' }, scene_name: { type: 'string' }, root_type: { type: 'string' }, nodes: { type: 'array' }, script: { type: 'string' } }, required: ['project', 'scene_name'] } },
  { name: 'write_script', description: 'Write GDScript file in project (sandboxed, OS exec blocked)', inputSchema: { type: 'object', properties: { project: { type: 'string' }, path: { type: 'string' }, code: { type: 'string' } }, required: ['project', 'path', 'code'] } },
  { name: 'run_project_headless', description: 'Run project headless, return logs. seconds max 30', inputSchema: { type: 'object', properties: { project: { type: 'string' }, seconds: { type: 'number' } }, required: ['project'] } },
  { name: 'check_project', description: 'Import/check project with Godot editor headless, return errors', inputSchema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'] } },
  { name: 'export_web', description: 'Try web export (needs export templates; reports honestly if missing)', inputSchema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'] } },
  { name: 'list_files', description: 'List files in project', inputSchema: { type: 'object', properties: { project: { type: 'string' } }, required: ['project'] } },
  { name: 'read_file', description: 'Read text file in project', inputSchema: { type: 'object', properties: { project: { type: 'string' }, path: { type: 'string' } }, required: ['project', 'path'] } },
];

async function callTool(name, a = {}) {
  switch (name) {
    case 'godot_status': {
      const v = await runGodot(['--version'], 15000);
      return { ok: true, server: 'godot-mcp', version: '1.0.0', godot: (v.stdout || '').trim(), binary_exists: fs.existsSync(GODOT), projects: fs.readdirSync(ROOT) };
    }
    case 'create_project': {
      const { slug: s, dir } = projDir(a.name);
      fs.mkdirSync(dir, { recursive: true });
      const is3d = a.dimension !== '2d';
      const rootType = is3d ? 'Node3D' : 'Node2D';
      fs.writeFileSync(path.join(dir, 'project.godot'),
        `; Engine configuration file.\nconfig_version=5\n\n[application]\nconfig/name="${s}"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.8", "GL Compatibility")\n\n[rendering]\nrenderer/rendering_method="gl_compatibility"\n`);
      fs.writeFileSync(path.join(dir, 'main.gd'),
        `extends ${rootType}\n\nfunc _ready() -> void:\n\tprint("Hello from ${s} - Godot MCP works!")\n\tget_tree().quit()\n`);
      const nodes = is3d
        ? [{ name: 'Camera3D', type: 'Camera3D', properties: { position: [0, 2, 6] } },
           { name: 'Sun', type: 'DirectionalLight3D', properties: { rotation: [-0.9, -0.5, 0] } },
           { name: 'Cube', type: 'MeshInstance3D' }]
        : [{ name: 'Label', type: 'Label', properties: { text: s } }];
      fs.writeFileSync(path.join(dir, 'main.tscn'), sceneText(rootType, 'Main', nodes, 'main.gd'));
      return { created: s, dimension: is3d ? '3d' : '2d', files: ['project.godot', 'main.tscn', 'main.gd'] };
    }
    case 'create_scene': {
      const rootType = NODE_TYPES.includes(a.root_type) ? a.root_type : 'Node3D';
      const file = safeFile(a.project, slug(a.scene_name) + '.tscn');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, sceneText(rootType, a.scene_name, a.nodes, a.script ? String(a.script).replace(/^res:\/\//, '') : null));
      return { created: path.basename(file), root_type: rootType, nodes: (a.nodes || []).length };
    }
    case 'write_script': {
      const code = String(a.code || '').slice(0, 100000);
      for (const re of BLOCKED) if (re.test(code)) throw new Error('blocked pattern in script: ' + re);
      const file = safeFile(a.project, a.path.endsWith('.gd') ? a.path : a.path + '.gd');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, code);
      return { written: path.basename(file), bytes: code.length };
    }
    case 'run_project_headless': {
      const { dir } = projDir(a.project);
      if (!fs.existsSync(path.join(dir, 'project.godot'))) throw new Error('project not found');
      const secs = Math.min(30, Math.max(2, Number(a.seconds || 10)));
      return runGodot(['--headless', '--path', dir], secs * 1000);
    }
    case 'check_project': {
      const { dir } = projDir(a.project);
      if (!fs.existsSync(path.join(dir, 'project.godot'))) throw new Error('project not found');
      return runGodot(['--headless', '--editor', '--quit', '--path', dir], 60000);
    }
    case 'export_web': {
      const { dir } = projDir(a.project);
      const out = path.join(dir, 'export-web'); fs.mkdirSync(out, { recursive: true });
      const r = await runGodot(['--headless', '--path', dir, '--export-release', 'Web', path.join(out, 'index.html')], 90000);
      return { ...r, note: r.ok ? 'exported' : 'web export needs export_presets.cfg + templates installed; see stderr' };
    }
    case 'list_files': {
      const { dir } = projDir(a.project); const out = [];
      (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (out.length > 500) return; const r = rel ? rel + '/' + e.name : e.name; if (e.isDirectory()) walk(path.join(d, e.name), r); else out.push(r); } })(dir, '');
      return { files: out };
    }
    case 'read_file': {
      const file = safeFile(a.project, a.path);
      return { path: a.path, content: fs.readFileSync(file, 'utf8').slice(0, 50000) };
    }
    default: throw new Error('unknown tool ' + name);
  }
}

function authed(req, url) {
  if (!KEY) return false;
  const given = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('key') || '';
  const a = Buffer.from(String(given)), b = Buffer.from(KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const ip = req.socket.remoteAddress || '?';
  const now = Date.now(); const hits = (rate.get(ip) || []).filter(t => now - t < 60000);
  if (hits.length > 60) return send(429, { error: 'rate limit' });
  hits.push(now); rate.set(ip, hits);
  if (req.method === 'GET' && url.pathname === '/health')
    return send(200, { ok: true, server: 'godot-mcp', version: '1.0.0', tools: TOOLS.length, godot_binary: fs.existsSync(GODOT), auth: KEY ? 'key-required' : 'no-key-set' });
  if (req.method === 'GET' && url.pathname === '/')
    return send(200, { server: 'godot-mcp', mcp: 'POST /api/mcp', tools: TOOLS.map(t => t.name) });
  if (req.method === 'POST' && url.pathname === '/api/mcp') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 512000) req.destroy(); });
    req.on('end', async () => {
      let msg; try { msg = JSON.parse(body); } catch { return send(400, { error: 'bad json' }); }
      const id = msg.id ?? null;
      if (msg.method === 'initialize')
        return send(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'godot-mcp', version: '1.0.0' } } });
      if (msg.method === 'notifications/initialized') return send(202, {});
      if (msg.method === 'tools/list') return send(200, { jsonrpc: '2.0', id, result: { tools: TOOLS } });
      if (msg.method === 'tools/call') {
        if (!authed(req, url)) return send(401, { jsonrpc: '2.0', id, error: { code: -32001, message: 'unauthorized: x-api-key required' } });
        try {
          const result = await callTool(msg.params?.name, msg.params?.arguments || {});
          return send(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result } });
        } catch (e) {
          return send(200, { jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: 'Error: ' + e.message }] } });
        }
      }
      return send(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
    });
    return;
  }
  send(404, { error: 'not found' });
});
server.listen(PORT, () => console.log('godot-mcp listening on', PORT, 'godot:', GODOT));
