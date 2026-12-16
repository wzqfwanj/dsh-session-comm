/**
 * Host-half smoke test: tool definitions, per-step gating, the toggle command,
 * durable switch state, the session catalog, and message injection against fake
 * Host services.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The plugin reads DSH_HOME at import time; point it at a throwaway directory.
const TEMP_HOME = mkdtempSync(join(tmpdir(), 'dsh-session-comm-test-'));
process.env.DSH_HOME = TEMP_HOME;
const STATE_FILE = join(TEMP_HOME, 'session-comm', 'tools-enabled.json');

const { apply, inject } = await import(new URL('../index.js', import.meta.url).href);

const LIST_TOOL = 'session_comm_list';
const ENSURE_TOOL = 'session_comm_ensure';
const SEND_TOOL = 'session_comm_send';
const DELETE_TOOL = 'session_comm_delete';
const RENAME_TOOL = 'session_comm_rename';
const FORK_TOOL = 'session_comm_fork';
const WORKSPACE_TOOL = 'session_comm_workspace_create';
const WORKSPACE_RENAME_TOOL = 'session_comm_workspace_rename';
const WORKSPACE_DELETE_TOOL = 'session_comm_workspace_delete';
const REORDER_TOOL = 'session_comm_reorder_session';
const DETACH_TOOL = 'session_comm_detach_session';
const INTERRUPT_TOOL = 'session_comm_interrupt';

/** Minimal structural validation of the declared tool output schema. */
function validateAgainstSchema(schema, value, path = 'value') {
  const problems = [];
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${path} is not an object`];
    const properties = schema.properties || {};
    for (const key of Object.keys(value)) {
      if (properties[key] === undefined) {
        if (schema.additionalProperties === false) problems.push(`${path}.${key} is not a declared property`);
      } else {
        problems.push(...validateAgainstSchema(properties[key], value[key], `${path}.${key}`));
      }
    }
    for (const key of schema.required || []) if (!(key in value)) problems.push(`${path}.${key} is required`);
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${path} is not an array`];
    value.forEach((item, index) => problems.push(...validateAgainstSchema(schema.items || {}, item, `${path}[${index}]`)));
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') problems.push(`${path} is not a string`);
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(value)) problems.push(`${path} is not an integer`);
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') problems.push(`${path} is not a boolean`);
  }
  return problems;
}

const catalogItems = [
  { sessionId: 's1', cwd: 'C:\\w1', updatedAt: 30, running: true, blank: false, projections: { values: { title: '开发' } } },
  { sessionId: 's2', cwd: 'C:\\w1', updatedAt: 20, running: false, blank: false, projections: { values: { title: '部署' } } },
  { sessionId: 'sub', cwd: 'C:\\w1', updatedAt: 10, running: false, blank: false, origin: 'subagent' },
  { sessionId: 'blank1', cwd: 'C:\\w1', updatedAt: 5, running: false, blank: true },
  { sessionId: 'arch1', cwd: 'C:\\w1', updatedAt: 15, running: false, blank: false, projections: { values: { title: '旧会话' } } },
];

const writeTestSessionStorage = (sessionId) => {
  const dir = join(TEMP_HOME, 'sessions', 'test-bucket', sessionId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), 'test', 'utf8');
};

/** Build one fake Host context with fresh registries and call log. */
function createHost(options = {}) {
  const tools = [];
  const commands = [];
  const promptCalls = [];
  const listeners = new Map();
  const liveAgents = [];
  const scopedRegistered = [];
  const scopedDisposed = [];
  const sessionState = { cursor: 100, running: true, active: true, queue: null, pendingInput: [] };
  const sessionEvents = { records: [] };
  const createCalls = [];
  const renameCalls = [];
  const cancelCalls = [];
  const queueRemoved = [];
  let forkCounter = 0;
  let workspaceCounter = 0;
  const archivedSessionIds = ['arch1'];
  const workspaces = [
    {
      id: 'w1',
      title: '工作区A',
      path: 'C:\\w1',
      sessionIds: ['s1', 's2', 'arch1'],
      attachSession(id) {
        if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
      },
      detachSession(id) {
        this.sessionIds = this.sessionIds.filter((candidate) => candidate !== id);
      },
    },
    {
      id: 'w-generic',
      title: '通用',
      path: TEMP_HOME,
      sessionIds: [],
      attachSession(id) {
        if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
      },
      detachSession(id) {
        this.sessionIds = this.sessionIds.filter((candidate) => candidate !== id);
      },
    },
    {
      id: 'w-order',
      title: '排序测试',
      path: TEMP_HOME,
      sessionIds: ['o1', 'o2', 'o3'],
      attachSession(id) {
        if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
      },
      detachSession(id) {
        this.sessionIds = this.sessionIds.filter((candidate) => candidate !== id);
      },
    },
  ];
  const findItem = (sessionId) => catalogItems.find((item) => item.sessionId === sessionId);
  const makeAgent = (id) => ({
    id,
    ctx: {
      tools: {
        register(definition) {
          scopedRegistered.push({ sessionId: String(id), name: definition.name });
          return () => {
            scopedDisposed.push({ sessionId: String(id), name: definition.name });
          };
        },
      },
    },
  });
  const ensureSessionDir = (id) => {
    const dir = join(TEMP_HOME, 'sessions', 'test-bucket', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session.v4.jsonl.zstd'), 'test', 'utf8');
  };
  for (const item of catalogItems) ensureSessionDir(item.sessionId);
  for (const id of options.agentIds ?? []) liveAgents.push(makeAgent(id));
  const services = {
    sessionController: {
      list: async () => ({ items: catalogItems }),
      prompt: async (request, signal) => {
        promptCalls.push({ request, signal });
        if (sessionState.autoStartOnPrompt === true) sessionState.running = true;
        return { accepted: true };
      },
      state: async () => sessionState,
      events: async () => sessionEvents,
      cancel: async ({ sessionId }) => {
        cancelCalls.push(sessionId);
        sessionState.running = false;
        return { accepted: true };
      },
      updateQueue: async ({ itemId }) => {
        queueRemoved.push(itemId);
        if (Array.isArray(sessionState.queue)) sessionState.queue = sessionState.queue.filter((item) => item.id !== itemId);
        return { accepted: true };
      },
      wait: async () => ({ reason: 'idle', state: sessionState }),
      sessionState,
      sessionEvents,
      create: async (request) => {
        createCalls.push(request);
        const workspace = request.workspaceId === undefined ? undefined : workspaces.find((entry) => String(entry.id) === String(request.workspaceId));
        const cwd = workspace !== undefined ? workspace.path : request.cwd;
        const sessionId = 'created-' + createCalls.length;
        catalogItems.push({ sessionId, cwd, updatedAt: 100 + createCalls.length, running: false, blank: true, projections: { values: {} } });
        ensureSessionDir(sessionId);
        if (workspace !== undefined) workspace.sessionIds.push(sessionId);
        return { sessionId };
      },
      rename: async (request) => {
        renameCalls.push(request);
        const item = findItem(request.sessionId);
        if (item === undefined) throw new Error('session not found');
        item.projections = { values: { title: String(request.title) } };
        return { title: String(request.title), seq: 1 };
      },
      fork: async (request) => {
        if (request.sessionId === 'forkfail') throw new Error('session/fork-unavailable source has no completed turn');
        const source = findItem(request.sessionId);
        if (source === undefined) throw new Error('session/not-found');
        forkCounter += 1;
        const sessionId = 'forked-' + forkCounter;
        catalogItems.push({
          ...source,
          sessionId,
          updatedAt: 300 + forkCounter,
          projections: { values: { ...(source.projections && source.projections.values ? source.projections.values : {}) } },
        });
        ensureSessionDir(sessionId);
        for (const workspace of workspaces) {
          if (workspace.sessionIds.includes(request.sessionId) && !workspace.sessionIds.includes(sessionId)) {
            workspace.sessionIds.push(sessionId);
          }
        }
        return { sessionId };
      },
    },
    workspaceRegistry: {
      list: () => workspaces,
      get: (id) => workspaces.find((workspace) => String(workspace.id) === String(id)),
      archivedSessionIds,
    },
    workspaceController: {
      archiveSession: async ({ sessionId }) => {
        if (!archivedSessionIds.includes(sessionId)) archivedSessionIds.push(sessionId);
        return { archivedSessionIds: [...archivedSessionIds] };
      },
      create: async ({ path: createdPath }) => {
        const key = String(createdPath).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
        const existing = workspaces.find((workspace) => String(workspace.path).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase() === key);
        if (existing !== undefined) {
          return { workspace: { workspaceId: existing.id, path: existing.path, title: existing.title }, created: false };
        }
        workspaceCounter += 1;
        const id = 'ws-created-' + workspaceCounter;
        const title = String(createdPath).split(/[\\/]/).filter(Boolean).pop() || 'workspace';
        workspaces.push({ id, title, path: createdPath, sessionIds: [] });
        return { workspace: { workspaceId: id, path: createdPath, title, sessionIds: [] }, created: true };
      },
      rename: async ({ workspaceId, title }) => {
        const workspace = workspaces.find((candidate) => String(candidate.id) === String(workspaceId));
        if (workspace === undefined) throw new Error('workspace not found');
        if (workspaces.some((candidate) => candidate !== workspace && candidate.title === title)) throw new Error('Workspace name is already in use');
        workspace.title = title;
        return { workspace: { workspaceId: workspace.id, path: workspace.path, title, sessionIds: workspace.sessionIds } };
      },
      delete: async ({ workspaceId }) => {
        const index = workspaces.findIndex((candidate) => String(candidate.id) === String(workspaceId));
        if (index === -1) throw new Error('workspace/not-found');
        workspaces.splice(index, 1);
        return { deleted: true };
      },
      insertSessionBefore: async ({ workspaceId, sessionId, beforeSessionId }) => {
        const workspace = workspaces.find((candidate) => String(candidate.id) === String(workspaceId));
        if (workspace === undefined) throw new Error('workspace/not-found');
        if (!workspace.sessionIds.includes(sessionId)) throw new Error('workspace/move-invalid');
        const next = workspace.sessionIds.filter((id) => id !== sessionId);
        if (beforeSessionId === undefined) next.push(sessionId);
        else {
          const index = next.indexOf(beforeSessionId);
          if (index < 0) throw new Error('workspace/move-invalid');
          next.splice(index, 0, sessionId);
        }
        workspace.sessionIds = next;
        return { workspace: { workspaceId: workspace.id, path: workspace.path, title: workspace.title, sessionIds: [...next] } };
      },
    },
    sessionQuery: { listSessions: async () => [] },
    agents: {
      list: () => [...liveAgents],
      get: (id) => liveAgents.find((agent) => String(agent.id) === String(id)),
    },
  };
  const ctx = {
    effect(callback) {
      const disposer = callback();
      return () => {
        if (typeof disposer === 'function') disposer();
      };
    },
    on(name, listener) {
      const list = listeners.get(name) ?? [];
      list.push(listener);
      listeners.set(name, list);
      return () => {};
    },
    tools: {
      register(definition, options) {
        tools.push({ definition, options });
        return () => {};
      },
    },
    commands: {
      register(definition) {
        commands.push(definition);
        return () => {};
      },
    },
    get(name) {
      return services[name];
    },
  };
  apply(ctx);
  const emit = (name, payload) => {
    for (const listener of listeners.get(name) ?? []) listener(payload);
  };
  const listTool = tools.find((entry) => entry.definition.name === LIST_TOOL);
  const ensureTool = tools.find((entry) => entry.definition.name === ENSURE_TOOL);
  const sendTool = tools.find((entry) => entry.definition.name === SEND_TOOL);
  const deleteTool = tools.find((entry) => entry.definition.name === DELETE_TOOL);
  const renameTool = tools.find((entry) => entry.definition.name === RENAME_TOOL);
  const forkTool = tools.find((entry) => entry.definition.name === FORK_TOOL);
  const workspaceTool = tools.find((entry) => entry.definition.name === WORKSPACE_TOOL);
  const workspaceRenameTool = tools.find((entry) => entry.definition.name === WORKSPACE_RENAME_TOOL);
  const workspaceDeleteTool = tools.find((entry) => entry.definition.name === WORKSPACE_DELETE_TOOL);
  const reorderTool = tools.find((entry) => entry.definition.name === REORDER_TOOL);
  const detachTool = tools.find((entry) => entry.definition.name === DETACH_TOOL);
  const interruptTool = tools.find((entry) => entry.definition.name === INTERRUPT_TOOL);
  return {
    ctx,
    tools,
    commands,
    promptCalls,
    services,
    listTool,
    ensureTool,
    sendTool,
    deleteTool,
    renameTool,
    forkTool,
    workspaceTool,
    workspaceRenameTool,
    workspaceDeleteTool,
    reorderTool,
    detachTool,
    interruptTool,
    listeners,
    emit,
    liveAgents,
    makeAgent,
    scopedRegistered,
    scopedDisposed,
    createCalls,
    renameCalls,
    cancelCalls,
    queueRemoved,
    workspaces,
  };
}

// --- registration ----------------------------------------------------------
assert.ok(inject.includes('tools') && inject.includes('commands'), 'host injects tools and commands');
const host = createHost();
assert.deepEqual(
  host.tools.map((entry) => entry.definition.name).sort(),
  [LIST_TOOL, ENSURE_TOOL, SEND_TOOL, DELETE_TOOL, RENAME_TOOL, FORK_TOOL, WORKSPACE_TOOL, WORKSPACE_RENAME_TOOL, WORKSPACE_DELETE_TOOL, REORDER_TOOL, DETACH_TOOL, INTERRUPT_TOOL].sort(),
  'all Session tools registered',
);
assert.equal(typeof host.listTool.options.when, 'function', 'tools are step-gated');
assert.equal(typeof host.ensureTool.options.when, 'function');
assert.equal(typeof host.sendTool.options.when, 'function');
assert.equal(typeof host.renameTool.options.when, 'function');
assert.equal(typeof host.forkTool.options.when, 'function');
assert.equal(typeof host.workspaceTool.options.when, 'function');
assert.equal(typeof host.workspaceRenameTool.options.when, 'function');
assert.equal(typeof host.workspaceDeleteTool.options.when, 'function');
assert.equal(host.commands.length, 1, 'toggle command registered');
assert.equal(host.commands[0].name, 'sessioncomm');
assert.equal(typeof host.commands[0].handler, 'function');

// --- gating ----------------------------------------------------------------
const agent = { id: 's1' };
assert.equal(host.listTool.options.when({ agent }), true, 'root Sessions have the tools by default');
assert.equal(host.ensureTool.options.when({ agent }), true);
assert.equal(host.sendTool.options.when({ agent }), true);
assert.equal(host.commands[0].handler({ agent, rawInput: 'status' }).text, 'sessioncomm:on', 'status reports the default on');
assert.deepEqual(host.commands[0].handler({ agent, rawInput: 'off' }), { kind: 'success', text: 'sessioncomm:off' });
assert.equal(host.listTool.options.when({ agent }), false, 'switch turns the tools off');

// Subagent-owned Sessions default off and can be switched on explicitly.
const subAgent = { id: 'sub1', session: { header: { origin: 'subagent' } } };
assert.equal(host.listTool.options.when({ agent: subAgent }), false, 'subagent Sessions default off');
host.commands[0].handler({ agent: subAgent, rawInput: 'on' });
assert.equal(host.listTool.options.when({ agent: subAgent }), true, 'subagent Session can be enabled explicitly');

// --- durable switch overrides ----------------------------------------------
assert.ok(existsSync(STATE_FILE), 'switch state persisted to disk');
const persistedOff = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
assert.equal(persistedOff.version, 2);
assert.deepEqual(persistedOff.disabledSessionIds, ['s1']);
assert.deepEqual(persistedOff.enabledSessionIds, ['sub1']);
const reloadedOff = createHost();
assert.equal(reloadedOff.listTool.options.when({ agent }), false, 'a plugin reload keeps the explicit off');
assert.equal(reloadedOff.listTool.options.when({ agent: subAgent }), true, 'a plugin reload keeps the explicit on');
assert.equal(reloadedOff.listTool.options.when({ agent: { id: 's2' } }), true, 'other root Sessions stay default-on');
host.commands[0].handler({ agent, rawInput: 'on' });
assert.equal(host.listTool.options.when({ agent }), true);
host.commands[0].handler({ agent: subAgent, rawInput: 'off' });

// --- existing-agent refresh: scoped registration emits tools/change ---------
// Default-on root Sessions are installed at plugin load for live agents.
const startupHost = createHost({ agentIds: ['s1'] });
assert.deepEqual(
  startupHost.scopedRegistered.map((entry) => entry.sessionId + ':' + entry.name).sort(),
  ['s1:session_comm_delete', 's1:session_comm_detach_session', 's1:session_comm_ensure', 's1:session_comm_fork', 's1:session_comm_interrupt', 's1:session_comm_list', 's1:session_comm_rename', 's1:session_comm_reorder_session', 's1:session_comm_send', 's1:session_comm_workspace_create', 's1:session_comm_workspace_delete', 's1:session_comm_workspace_rename'],
  'plugin load installs scoped tools for a default-on live agent',
);

// Toggling off/on a live agent refreshes its scoped tools immediately.
const scopedHost = createHost({ agentIds: ['s2'] });
const liveS2 = scopedHost.liveAgents.find((value) => String(value.id) === 's2');
assert.equal(scopedHost.scopedRegistered.length, 12, 'default-on live agent gets scoped tools at load');
scopedHost.commands[0].handler({ agent: liveS2, rawInput: 'off' });
assert.equal(scopedHost.scopedDisposed.length, 12, 'turning the switch off removes the scoped tools');
scopedHost.commands[0].handler({ agent: liveS2, rawInput: 'on' });
assert.equal(scopedHost.scopedRegistered.length, 24, 'turning the switch on re-registers the scoped tools');
assert.deepEqual(
  scopedHost.scopedRegistered.slice(-12).map((entry) => entry.name).sort(),
  [LIST_TOOL, ENSURE_TOOL, SEND_TOOL, DELETE_TOOL, RENAME_TOOL, FORK_TOOL, WORKSPACE_TOOL, WORKSPACE_RENAME_TOOL, WORKSPACE_DELETE_TOOL, REORDER_TOOL, DETACH_TOOL, INTERRUPT_TOOL].sort(),
);
scopedHost.commands[0].handler({ agent: liveS2, rawInput: 'off' });

// A default-on Session whose agent is created later gets scoped tools on agent/created.
const lateHost = createHost();
const lateAgent = lateHost.makeAgent('s3');
lateHost.liveAgents.push(lateAgent);
lateHost.emit('agent/created', { agent: lateAgent });
assert.deepEqual(
  lateHost.scopedRegistered.filter((entry) => entry.sessionId === 's3').map((entry) => entry.name).sort(),
  [LIST_TOOL, ENSURE_TOOL, SEND_TOOL, DELETE_TOOL, RENAME_TOOL, FORK_TOOL, WORKSPACE_TOOL, WORKSPACE_RENAME_TOOL, WORKSPACE_DELETE_TOOL, REORDER_TOOL, DETACH_TOOL, INTERRUPT_TOOL].sort(),
  'agent/created installs scoped tools for a default-on Session',
);
lateHost.emit('agent/disposed', { agent: lateAgent });
assert.equal(lateHost.scopedDisposed.filter((entry) => entry.sessionId === 's3').length, 12, 'agent disposal removes scoped tools');

const exec = { agent, signal: new AbortController().signal };

// --- list tool -------------------------------------------------------------
const all = await host.listTool.definition.execute({}, exec);
assert.equal(all.total, 4, 'blank Sessions are excluded by default; archived Sessions stay listed');
assert.equal(all.excludedBlank, 1, 'the excluded blank count is reported');
assert.deepEqual(
  all.sessions.map((row) => row.sessionId),
  ['s1', 's2', 'arch1', 'sub'],
  'rows are newest-first',
);
const withBlanks = await host.listTool.definition.execute({ include_blank: true }, exec);
assert.equal(withBlanks.total, 5, 'include_blank lists blank Sessions');
assert.equal(withBlanks.excludedBlank, 0);
assert.ok(
  withBlanks.sessions.some((row) => row.sessionId === 'blank1' && row.blank === true),
  'blank Session is flagged when included',
);
const s2Row = all.sessions.find((row) => row.sessionId === 's2');
assert.equal(s2Row.label, '工作区A / 部署', 'row label is Workspace / title');
assert.equal(s2Row.injectable, true);
const subRow = all.sessions.find((row) => row.sessionId === 'sub');
assert.equal(subRow.injectable, false, 'subagent-owned Session is marked non-injectable');
assert.equal(subRow.reason, 'subagent');
const archRow = all.sessions.find((row) => row.sessionId === 'arch1');
assert.equal(archRow.archived, true, 'archived flag comes from workspaceRegistry.archivedSessionIds');
assert.equal(archRow.injectable, false, 'archived Session is not injectable');
assert.equal(archRow.reason, 'archived');
assert.deepEqual(validateAgainstSchema(host.listTool.definition.output.schema, all), [], 'list output matches its declared schema');
assert.equal(all.sessions[0].updatedAt, 30, 'updatedAt is part of the declared output');
assert.ok(host.listTool.definition.output.render({}, all)[0].text.includes('不可注入:archived'), 'render marks archived Sessions');

const filtered = await host.listTool.definition.execute({ query: '部署' }, exec);
assert.deepEqual(filtered.sessions.map((row) => row.sessionId), ['s2']);
const limited = await host.listTool.definition.execute({ limit: 1 }, exec);
assert.equal(limited.returned, 1);
assert.equal(limited.total, 4);
assert.ok(host.listTool.definition.output.render({}, all)[0].text.includes('工作区A / 部署'), 'render lists full labels');

// --- send tool -------------------------------------------------------------
const sent = await host.sendTool.definition.execute({ session: 's2', message: '将 https://app.acme.com 上线' }, exec);
assert.deepEqual(sent, {
  sessionId: 's2',
  label: '工作区A / 部署',
  title: '部署',
  cwd: 'C:\\w1',
  created: false,
  accepted: true,
  withContext: false,
  started: true,
  turnStarted: true,
  originSessionId: 's1',
});
assert.equal(host.promptCalls.length, 1);
assert.equal(host.promptCalls[0].request.sessionId, 's2');
assert.equal(host.promptCalls[0].request.mode, 'queue');
assert.deepEqual(host.promptCalls[0].request.content, [{ type: 'text', text: '将 https://app.acme.com 上线' }]);
assert.equal(typeof host.promptCalls[0].signal.throwIfAborted, 'function', 'prompt receives a real AbortSignal, not a source object');
assert.ok(host.sendTool.definition.output.render({}, sent)[0].text.includes('工作区A / 部署'));
assert.ok(host.sendTool.definition.output.render({}, sent)[0].text.includes('已确认目标会话启动 turn'));
assert.deepEqual(validateAgainstSchema(host.sendTool.definition.output.schema, sent), [], 'send output matches its declared schema');

// label resolution
host.promptCalls.length = 0;
await host.sendTool.definition.execute({ session: '工作区A / 部署', message: '继续' }, exec);
assert.equal(host.promptCalls[0].request.sessionId, 's2', 'unique Workspace / title resolves to the Session');

// blank Sessions are refused unless explicitly allowed
await assert.rejects(
  () => host.sendTool.definition.execute({ session: 'blank1', message: '新建文件夹 aaa' }, exec),
  /空白会话/,
  'blank target is refused by default',
);
host.promptCalls.length = 0;
const blankSent = await host.sendTool.definition.execute({ session: 'blank1', message: '新建文件夹 aaa', allow_blank: true }, exec);
assert.equal(blankSent.sessionId, 'blank1');
assert.equal(host.promptCalls.length, 1, 'allow_blank: true permits the blank target');

// archived Sessions are refused before any prompt is admitted
await assert.rejects(() => host.sendTool.definition.execute({ session: 'arch1', message: 'x' }, exec), /已归档/, 'archived target is refused');
assert.equal(host.promptCalls.length, 1, 'no prompt is admitted for an archived target');

// blocked turns are surfaced instead of reporting success
host.services.sessionController.sessionState.cursor = 100;
host.services.sessionController.sessionState.running = false;
host.services.sessionController.sessionState.active = false;
host.services.sessionController.sessionEvents.records = [
  { type: 'event', event: { type: 'turn/start', seq: 105, time: 1, data: {} } },
  { type: 'event', event: { type: 'turn/end', seq: 106, time: 2, data: { reason: { kind: 'blocked' } } } },
];
host.promptCalls.length = 0;
await assert.rejects(
  () => host.sendTool.definition.execute({ session: 's2', message: 'x' }, exec),
  /blocked/,
  'a turn blocked by the host is surfaced as an error',
);
host.services.sessionController.sessionState.running = true;
host.services.sessionController.sessionState.active = true;
host.services.sessionController.sessionEvents.records = [];

// confirm_start: false means fire-and-forget with an explicit note
host.promptCalls.length = 0;
const fireAndForget = await host.sendTool.definition.execute({ session: 's2', message: 'x', confirm_start: false }, exec);
assert.equal(fireAndForget.started, false);
assert.match(fireAndForget.note, /fire-and-forget/);

// native @session context of the calling Session
host.promptCalls.length = 0;
const withContext = await host.sendTool.definition.execute({ session: 's2', message: '上线', include_context: true }, exec);
assert.equal(withContext.withContext, true);
const contextText = host.promptCalls[0].request.content[0].text;
const encodedCaller = Buffer.from(JSON.stringify('s1'), 'utf8').toString('base64url');
assert.ok(contextText.startsWith('上线'));
assert.ok(contextText.includes(`@[开发](dsh-session:${encodedCaller})`), 'caller Session reference attached');

// rejections
await assert.rejects(() => host.sendTool.definition.execute({ session: 's1', message: 'x', include_context: true }, exec), /当前会话本身/);
await assert.rejects(() => host.sendTool.definition.execute({ session: 'sub', message: 'x' }, exec), /不可注入/);
await assert.rejects(() => host.sendTool.definition.execute({ session: '不存在', message: 'x' }, exec), /找不到会话/);
await assert.rejects(() => host.sendTool.definition.execute({ session: 's2', message: '  ' }, exec), /message 参数必填/);

// --- ensure tool -----------------------------------------------------------
const ensured = await host.ensureTool.definition.execute({ workspace: '通用', title: '关闭应用' }, exec);
assert.equal(ensured.created, true, 'ensure creates a missing titled Session');
assert.equal(ensured.title, '关闭应用');
assert.equal(ensured.workspace, '通用');
assert.equal(ensured.cwd, TEMP_HOME);
const ensuredAgain = await host.ensureTool.definition.execute({ workspace: '通用', title: '关闭应用' }, exec);
assert.equal(ensuredAgain.created, false, 'ensure is idempotent');
assert.equal(ensuredAgain.sessionId, ensured.sessionId);
assert.equal(host.renameCalls.at(-1).title, '关闭应用', 'title is pinned through the user rename');
assert.deepEqual(validateAgainstSchema(host.ensureTool.definition.output.schema, ensured), [], 'ensure output matches schema');

// cwd-based ensure, directory must already exist
const cwdEnsure = await host.ensureTool.definition.execute({ cwd: TEMP_HOME, title: '目录任务' }, exec);
assert.equal(cwdEnsure.created, true);
assert.equal(cwdEnsure.cwd, TEMP_HOME);
assert.equal(cwdEnsure.workspace, '通用', 'a cwd matching a registered Workspace attaches the Session to it');
const cwdList = await host.listTool.definition.execute({ title: '目录任务' }, exec);
assert.equal(cwdList.sessions.length, 1);
assert.equal(cwdList.sessions[0].workspace, '通用');
assert.equal(cwdList.sessions[0].label, '通用 / 目录任务');
assert.equal(cwdList.sessions[0].status, 'idle');
assert.equal(cwdList.sessions[0].blank, false, 'a named ensure Session is not reported as blank');
host.promptCalls.length = 0;
const namedSend = await host.sendTool.definition.execute({ session: cwdEnsure.sessionId, message: '命名会话注入' }, exec);
assert.equal(namedSend.sessionId, cwdEnsure.sessionId, 'a named ensure Session is injectable without allow_blank');
assert.equal(host.promptCalls.at(-1).request.sessionId, cwdEnsure.sessionId);

// An older cwd-created orphan with the same title is adopted instead of duplicated.
catalogItems.push({ sessionId: 'orphan1', cwd: TEMP_HOME, updatedAt: 90, running: false, blank: true, projections: { values: { title: '孤儿任务' } } });
writeTestSessionStorage('orphan1');
const adopted = await host.ensureTool.definition.execute({ cwd: TEMP_HOME, title: '孤儿任务' }, exec);
assert.equal(adopted.created, false, 'an existing orphan is reused instead of duplicated');
assert.equal(adopted.sessionId, 'orphan1');
assert.equal(adopted.workspace, '通用');
assert.ok(host.workspaces.find((workspace) => workspace.id === 'w-generic').sessionIds.includes('orphan1'), 'adoption attaches the Session');
const adoptedList = await host.listTool.definition.execute({ title: '孤儿任务' }, exec);
assert.equal(adoptedList.sessions[0].label, '通用 / 孤儿任务');

// With both an attached Session and an orphan of the same title, the attached one wins.
const dup = await host.ensureTool.definition.execute({ workspace: '通用', title: '重复任务' }, exec);
catalogItems.push({ sessionId: 'orphan2', cwd: TEMP_HOME, updatedAt: 91, running: false, blank: true, projections: { values: { title: '重复任务' } } });
writeTestSessionStorage('orphan2');
const dupAgain = await host.ensureTool.definition.execute({ workspace: '通用', title: '重复任务' }, exec);
assert.equal(dupAgain.created, false);
assert.equal(dupAgain.sessionId, dup.sessionId, 'the attached match is preferred');
assert.deepEqual(dupAgain.orphans, ['orphan2'], 'orphan duplicates are reported for cleanup');

// A plain directory outside any registered Workspace stays an orphan, but remains usable.
mkdirSync(join(TEMP_HOME, 'plain-dir'), { recursive: true });
const plain = await host.ensureTool.definition.execute({ cwd: join(TEMP_HOME, 'plain-dir'), title: '裸目录会话' }, exec);
assert.equal(plain.created, true);
assert.equal(plain.workspace, '');
const plainList = await host.listTool.definition.execute({ title: '裸目录会话' }, exec);
assert.equal(plainList.sessions[0].workspace, '');
assert.equal(plainList.sessions[0].label, '裸目录会话');
const plainSend = await host.sendTool.definition.execute({ session: plain.sessionId, message: '孤儿直接注入' }, exec);
assert.equal(plainSend.sessionId, plain.sessionId, 'a named orphan Session is injectable without allow_blank');
const orphanOnlyList = await host.listTool.definition.execute({ orphanOnly: true }, exec);
assert.ok(orphanOnlyList.sessions.every((row) => row.workspace === ''), 'orphanOnly returns only 无工作区 Sessions');
assert.ok(host.listTool.definition.output.render({}, orphanOnlyList)[0].text.includes('无工作区'), 'render marks 无工作区');
await assert.rejects(
  () => host.ensureTool.definition.execute({ cwd: join(TEMP_HOME, 'missing-dir'), title: 'x' }, exec),
  /cwd 不存在/,
  'a missing cwd is rejected instead of being created',
);

// 20 concurrent ensures of the same (workspace,title) create exactly one Session
const beforeCreates = host.createCalls.length;
const concurrent = await Promise.all(
  Array.from({ length: 20 }, () => host.ensureTool.definition.execute({ workspace: '通用', title: '并发任务' }, exec)),
);
assert.equal(new Set(concurrent.map((value) => value.sessionId)).size, 1, 'concurrent ensures converge on one Session');
assert.equal(host.createCalls.length - beforeCreates, 1, 'exactly one Session is created');

// archived same-title conflict is explicit
await assert.rejects(
  () => host.ensureTool.definition.execute({ workspace: '工作区A', title: '旧会话' }, exec),
  /归档/,
  'an archived same-title Session is reported instead of being silently reused',
);

// --- list filters and pagination -------------------------------------------
const generic = await host.listTool.definition.execute({ workspace: '通用', include_blank: true }, exec);
assert.ok(generic.total >= 2, 'workspace filter matches Sessions in 通用');
assert.ok(generic.sessions.every((row) => row.workspace === '通用'));
assert.ok(generic.sessions.some((row) => row.title === '关闭应用' && row.cwd === TEMP_HOME));
assert.ok(generic.sessions.every((row) => typeof row.cwd === 'string' && typeof row.injectable === 'boolean'));

const blankOnly = await host.listTool.definition.execute({ blankOnly: true }, exec);
assert.ok(blankOnly.sessions.length > 0 && blankOnly.sessions.every((row) => row.blank === true), 'blankOnly returns only blank Sessions');

const injectableOnly = await host.listTool.definition.execute({ injectableOnly: true }, exec);
assert.ok(injectableOnly.sessions.every((row) => row.injectable === true), 'injectableOnly filters non-injectable Sessions');

const firstPage = await host.listTool.definition.execute({ limit: 2 }, exec);
assert.equal(firstPage.returned, 2);
assert.ok(typeof firstPage.nextCursor === 'string');
const secondPage = await host.listTool.definition.execute({ limit: 2, cursor: firstPage.nextCursor }, exec);
assert.equal(secondPage.returned, 2);
assert.notEqual(secondPage.sessions[0].sessionId, firstPage.sessions[0].sessionId);

// --- send by workspace/cwd + title -----------------------------------------
host.promptCalls.length = 0;
const sentByTitle = await host.sendTool.definition.execute(
  { workspace: '通用', title: '关闭应用', message: '在桌面新建文件夹 bbb', taskId: 'task-42' },
  exec,
);
assert.equal(sentByTitle.sessionId, ensured.sessionId, 'send resolves the ensured titled Session');
assert.equal(sentByTitle.title, '关闭应用');
assert.equal(sentByTitle.taskId, 'task-42');
assert.equal(sentByTitle.originSessionId, 's1');
assert.equal(sentByTitle.turnStarted, true);
assert.match(host.promptCalls[0].request.content[0].text, /taskId：task-42/, 'taskId is attached to the injected message');
assert.match(host.promptCalls[0].request.content[0].text, /任务来源会话：s1/);
assert.deepEqual(validateAgainstSchema(host.sendTool.definition.output.schema, sentByTitle), [], 'send output matches its declared schema');

const sentWithCreate = await host.sendTool.definition.execute(
  { workspace: '通用', title: '新建任务', message: '继续', create_if_missing: true },
  exec,
);
assert.equal(sentWithCreate.created, true, 'create_if_missing ensures the target first');
assert.equal(host.promptCalls.at(-1).request.sessionId, sentWithCreate.sessionId);

// title stays pinned after injection
const afterSend = await host.ensureTool.definition.execute({ workspace: '通用', title: '关闭应用' }, exec);
assert.equal(afterSend.sessionId, ensured.sessionId, 'title addressing stays stable after injection');
assert.equal(afterSend.created, false);

// --- taskFamily routing (v1.3.0) ------------------------------------------
const CONFIG_FILE = join(TEMP_HOME, 'session-comm.config.json');
const sleep = (ms) => new Promise((acceptSleep) => setTimeout(acceptSleep, ms));
const writeFamilies = (families) => writeFileSync(CONFIG_FILE, JSON.stringify({ families }), 'utf8');

writeFamilies({
  环境探测: { workspace: '通用', title: '环境探测' },
  文件操作: { workspace: '通用', title: '文件操作' },
});
await sleep(20);
host.promptCalls.length = 0;
const envSend = await host.sendTool.definition.execute({ taskFamily: '环境探测', message: '探测本机环境', taskId: 'task-env-1' }, exec);
assert.equal(envSend.taskFamily, '环境探测', 'send reports the routed family');
assert.equal(envSend.title, '环境探测');
assert.equal(envSend.created, true, 'an unmapped family session is created on first use');
assert.match(host.promptCalls[0].request.content[0].text, /taskId：task-env-1/);
const envAgain = await host.sendTool.definition.execute({ taskFamily: '环境探测', message: '再探测一次' }, exec);
assert.equal(envAgain.created, false, 'the same family reuses its session');
assert.equal(envAgain.sessionId, envSend.sessionId);
const envList = await host.listTool.definition.execute({ taskFamily: '环境探测', include_blank: true }, exec);
assert.equal(envList.total, 1, 'list can filter by taskFamily');
assert.equal(envList.sessions[0].taskFamily, '环境探测', 'list labels the matched session');
assert.equal(envList.sessions[0].sessionId, envSend.sessionId);
assert.deepEqual(validateAgainstSchema(host.listTool.definition.output.schema, envList), [], 'list labels match the declared schema');

await assert.rejects(
  () => host.sendTool.definition.execute({ taskFamily: '不存在', message: 'x' }, exec),
  (error) => /unknown-family/.test(String(error.message)) && String(error.message).includes('环境探测'),
  'unknown family reports the available families',
);
await assert.rejects(
  () => host.sendTool.definition.execute({ session: 's2', taskFamily: '环境探测', message: 'x' }, exec),
  /conflicting-target/,
  'session + taskFamily is rejected',
);
await assert.rejects(
  () => host.sendTool.definition.execute({ workspace: '通用', title: 'x', taskFamily: '环境探测', message: 'x' }, exec),
  /conflicting-target/,
  'workspace/title + taskFamily is rejected',
);
await assert.rejects(
  () => host.sendTool.definition.execute({ title: 'x', taskFamily: '环境探测', message: 'x' }, exec),
  /conflicting-target/,
  'a bare title + taskFamily is rejected',
);

// Hot reload: a config edit is visible without reloading the plugin.
writeFamilies({
  环境探测: { workspace: '通用', title: '环境探测' },
  云资源: { workspace: '通用', title: '云资源' },
});
await sleep(20);
const cloudSend = await host.sendTool.definition.execute({ taskFamily: '云资源', message: '检查云资源' }, exec);
assert.equal(cloudSend.created, true);
assert.equal(cloudSend.taskFamily, '云资源');
assert.equal(cloudSend.title, '云资源');

// A malformed config degrades to "no families" instead of crashing.
writeFileSync(CONFIG_FILE, '{ this is not json', 'utf8');
await sleep(20);
await assert.rejects(() => host.sendTool.definition.execute({ taskFamily: '环境探测', message: 'x' }, exec), /unknown-family/);

// No config at all: v1.2.0 behavior is unchanged for the legacy selectors.
rmSync(CONFIG_FILE, { force: true });
await sleep(20);
await assert.rejects(() => host.sendTool.definition.execute({ taskFamily: '环境探测', message: 'x' }, exec), /unknown-family/);
host.promptCalls.length = 0;
await host.sendTool.definition.execute({ session: 's2', message: '无配置兼容' }, exec);
assert.equal(host.promptCalls.at(-1).request.sessionId, 's2', 'legacy send works without a config file');

// The shipped example carries only project-level family mappings.
const example = JSON.parse(readFileSync(new URL('../session-comm.config.example.json', import.meta.url), 'utf8'));
assert.deepEqual(Object.keys(example.families), ['云资源'], 'example config keeps project families only');
assert.equal(example.families['云资源'].workspace, '阿里云资源管理', 'example maps 云资源 to 阿里云资源管理');
assert.equal(example.families['云资源'].title, '开发', 'example maps 云资源 to the 开发 session');

// --- delete tool: archive / permanent delete with safety guards -------------
const makeSessionDir = (id) => {
  const dir = join(TEMP_HOME, 'sessions', 'ws-test', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), 'x', 'utf8');
  return dir;
};
const CLEANUP_LOG = join(TEMP_HOME, 'session-comm', 'cleanup.log');
catalogItems.push(
  { sessionId: 'clean1', cwd: TEMP_HOME, updatedAt: 80, running: false, projections: { values: { title: '清理一号' } } },
  { sessionId: 'clean2', cwd: TEMP_HOME, updatedAt: 81, running: false, projections: { values: { title: '清理二号' } } },
  { sessionId: 'run1', cwd: TEMP_HOME, updatedAt: 82, running: true, projections: { values: { title: '运行中清理' } } },
  { sessionId: 'subdel', cwd: TEMP_HOME, updatedAt: 83, running: false, origin: 'subagent', projections: { values: { title: '子代理清理' } } },
);
const cleanupDirs = {
  clean1: makeSessionDir('clean1'),
  clean2: makeSessionDir('clean2'),
  run1: makeSessionDir('run1'),
  subdel: makeSessionDir('subdel'),
};

const archived = await host.deleteTool.definition.execute({ session: 'clean1', mode: 'archive' }, exec);
assert.equal(archived.count, 1);
assert.equal(archived.results[0].ok, true);
assert.ok(host.services.workspaceRegistry.archivedSessionIds.includes('clean1'), 'archive registers in the archive set');
assert.ok(existsSync(cleanupDirs.clean1), 'archive keeps the Session files');
assert.ok(readFileSync(CLEANUP_LOG, 'utf8').includes('"sessionId":"clean1"'), 'archive writes the audit log');
assert.deepEqual(validateAgainstSchema(host.deleteTool.definition.output.schema, archived), [], 'delete output matches its declared schema');
const archivedList = await host.listTool.definition.execute({ title: '清理一号', include_blank: true }, exec);
assert.equal(archivedList.sessions[0].archived, true);

const defaultMode = await host.deleteTool.definition.execute({ session: 'clean2' }, exec);
assert.equal(defaultMode.results[0].mode, 'archive', 'mode defaults to archive (recoverable cleanup)');
assert.equal(defaultMode.results[0].ok, true);

await assert.rejects(
  () => host.deleteTool.definition.execute({ session: 'clean2', mode: 'delete' }, exec),
  /confirm-required/,
  'permanent delete requires confirm: true',
);
const selfDelete = await host.deleteTool.definition.execute({ session: 's1', mode: 'archive' }, exec);
assert.equal(selfDelete.results[0].ok, false);
assert.match(selfDelete.results[0].error, /self-protected/);
const runningDelete = await host.deleteTool.definition.execute({ session: 'run1', mode: 'archive' }, exec);
assert.equal(runningDelete.results[0].ok, false);
assert.match(runningDelete.results[0].error, /session-running/);
const forced = await host.deleteTool.definition.execute({ session: 'run1', mode: 'archive', force: true }, exec);
assert.equal(forced.results[0].ok, true, 'force allows an archive of a running Session');
const subDelete = await host.deleteTool.definition.execute({ session: 'subdel', mode: 'archive' }, exec);
assert.match(subDelete.results[0].error, /subagent-protected/);
const subDeleteOk = await host.deleteTool.definition.execute({ session: 'subdel', mode: 'archive', allow_subagent: true }, exec);
assert.equal(subDeleteOk.results[0].ok, true);

const deleted = await host.deleteTool.definition.execute({ session: 'clean1', mode: 'delete', confirm: true }, exec);
assert.equal(deleted.results[0].ok, true, 'archived Sessions can be permanently deleted');
assert.equal(existsSync(cleanupDirs.clean1), false, 'delete removes the Session directory');

const batch = await host.deleteTool.definition.execute({ ids: ['clean2', 'missing-x', 's1'], mode: 'archive' }, exec);
assert.equal(batch.results.length, 3);
assert.equal(batch.count, 1, 'batch count counts successful items only');
assert.equal(batch.results[0].ok, true);
assert.equal(batch.results[1].ok, false);
assert.match(batch.results[1].error, /not-found/);
assert.match(batch.results[2].error, /self-protected/);
assert.ok(existsSync(cleanupDirs.clean2), 'batch archive keeps files');

const auditLength = existsSync(CLEANUP_LOG) ? readFileSync(CLEANUP_LOG, 'utf8').length : 0;
const dryDeleted = await host.deleteTool.definition.execute({ ids: ['clean2'], mode: 'delete', confirm: true, dryRun: true }, exec);
assert.equal(dryDeleted.results[0].ok, true);
assert.equal(dryDeleted.dryRun, true);
assert.ok(existsSync(cleanupDirs.clean2), 'dryRun does not delete files');
assert.equal(existsSync(CLEANUP_LOG) ? readFileSync(CLEANUP_LOG, 'utf8').length : 0, auditLength, 'dryRun writes no audit entry');

const auditText = readFileSync(CLEANUP_LOG, 'utf8');
assert.ok(auditText.includes('"callerSessionId":"s1"'));
assert.ok(auditText.includes('"mode":"archive"'));
assert.ok(auditText.includes('"mode":"delete"'));

// --- storage health: missing store, tombstones, residue cleanup ------------
catalogItems.push({ sessionId: 'ghost1', cwd: TEMP_HOME, updatedAt: 84, running: false, projections: { values: { title: '幽灵会话' } } });
const ghostList = await host.listTool.definition.execute({ title: '幽灵会话' }, exec);
assert.equal(ghostList.sessions[0].storage, 'missing');
assert.equal(ghostList.sessions[0].injectable, false);
assert.equal(ghostList.sessions[0].reason, 'storage-missing');
await assert.rejects(
  () => host.sendTool.definition.execute({ session: 'ghost1', message: 'x' }, exec),
  /session-storage-missing/,
  'send refuses a Session whose storage is missing',
);
await assert.rejects(
  () => host.ensureTool.definition.execute({ cwd: TEMP_HOME, title: '幽灵会话' }, exec),
  /session-storage-missing/,
  'ensure refuses to reuse an empty shell',
);
const ghostRecreated = await host.ensureTool.definition.execute({ cwd: TEMP_HOME, title: '幽灵会话', on_missing: 'create' }, exec);
assert.equal(ghostRecreated.created, true, 'on_missing:create creates instead of reusing the empty shell');
assert.notEqual(ghostRecreated.sessionId, 'ghost1');

// Permanent delete: archive first, tombstone, projcache + workspace index cleanup.
catalogItems.push({ sessionId: 'del2', cwd: TEMP_HOME, updatedAt: 85, running: false, projections: { values: { title: '删除重建' } } });
writeTestSessionStorage('del2');
mkdirSync(join(TEMP_HOME, 'storages', 'session_projcache', 'sessions'), { recursive: true });
writeFileSync(join(TEMP_HOME, 'storages', 'session_projcache', 'sessions', 'del2.json'), '{}', 'utf8');
host.workspaces.push({
  id: 'w-del',
  title: '删除测试',
  path: TEMP_HOME,
  sessionIds: ['del2'],
  attachSession(id) {
    if (!this.sessionIds.includes(id)) this.sessionIds.push(id);
  },
  detachSession(id) {
    this.sessionIds = this.sessionIds.filter((candidate) => candidate !== id);
  },
});
const deletedResidue = await host.deleteTool.definition.execute({ session: 'del2', mode: 'delete', confirm: true }, exec);
assert.equal(deletedResidue.results[0].ok, true);
const tombstones = JSON.parse(readFileSync(join(TEMP_HOME, 'session-comm', 'tombstones.json'), 'utf8'));
assert.ok(tombstones.ids.includes('del2'), 'deleted Session id is tombstoned');
assert.equal(existsSync(join(TEMP_HOME, 'storages', 'session_projcache', 'sessions', 'del2.json')), false, 'projcache is removed');
assert.equal(host.workspaces.find((workspace) => workspace.id === 'w-del').sessionIds.includes('del2'), false, 'delete detaches the id from its Workspace');
const deletedList = await host.listTool.definition.execute({ title: '删除重建' }, exec);
assert.equal(deletedList.total, 0, 'tombstoned Sessions are hidden from list');
const recreatedAfterDelete = await host.ensureTool.definition.execute({ cwd: TEMP_HOME, title: '删除重建' }, exec);
assert.equal(recreatedAfterDelete.created, true, 'a tombstoned id is not reused by ensure');
assert.notEqual(recreatedAfterDelete.sessionId, 'del2');

// --- rename / fork tools ---------------------------------------------------
catalogItems.push(
  { sessionId: 'ren1', cwd: TEMP_HOME, updatedAt: 95, running: false, projections: { values: { title: '改名对象' } } },
  { sessionId: 'forkfail', cwd: TEMP_HOME, updatedAt: 96, running: false, projections: { values: { title: '无法分支' } } },
);
makeSessionDir('ren1');
makeSessionDir('forkfail');

const renamed = await host.renameTool.definition.execute({ session: '改名对象', title: '改名后的标题' }, exec);
assert.equal(renamed.sessionId, 'ren1');
assert.equal(renamed.title, '改名后的标题');
assert.equal(renamed.seq, 1);
assert.deepEqual(validateAgainstSchema(host.renameTool.definition.output.schema, renamed), [], 'rename output matches its declared schema');
const renamedList = await host.listTool.definition.execute({ query: '改名后的标题' }, exec);
assert.equal(renamedList.sessions[0].sessionId, 'ren1', 'list shows the new title');
assert.equal(renamedList.sessions[0].title, '改名后的标题');
await assert.rejects(() => host.renameTool.definition.execute({ session: '不存在的会话', title: 'x' }, exec), /session-not-found/);
await assert.rejects(() => host.renameTool.definition.execute({ session: 'ren1', title: '   ' }, exec), /title-invalid/);

const forked = await host.forkTool.definition.execute({ session: 'ren1', title: '分支标题' }, exec);
assert.equal(forked.sourceSessionId, 'ren1');
assert.ok(forked.newSessionId.startsWith('forked-'), 'fork returns the new session id');
assert.equal(forked.title, '分支标题');
assert.deepEqual(validateAgainstSchema(host.forkTool.definition.output.schema, forked), [], 'fork output matches its declared schema');
const sourceAfterFork = await host.listTool.definition.execute({ query: '改名后的标题' }, exec);
assert.equal(sourceAfterFork.sessions[0].sessionId, 'ren1', 'the source Session keeps its title');
const forkRow = await host.listTool.definition.execute({ query: '分支标题' }, exec);
assert.equal(forkRow.sessions[0].sessionId, forked.newSessionId, 'the forked Session is listed under the new title');
assert.equal(forkRow.sessions[0].title, '分支标题');
await assert.rejects(() => host.forkTool.definition.execute({ session: 'forkfail', title: 'x' }, exec), /fork-unavailable/);
await assert.rejects(() => host.forkTool.definition.execute({ session: 'ren1', title: 'x', atSeq: -1 }, exec), /invalid-arguments/);

// --- workspace create tool -------------------------------------------------
mkdirSync(join(TEMP_HOME, 'ws-new'), { recursive: true });
mkdirSync(join(TEMP_HOME, 'ws-other'), { recursive: true });
const workspaceCountBefore = host.workspaces.length;
const dryWorkspace = await host.workspaceTool.definition.execute({ name: '新工作区', path: join(TEMP_HOME, 'ws-new'), dryRun: true }, exec);
assert.equal(dryWorkspace.dryRun, true);
assert.equal(dryWorkspace.created, false);
assert.equal(dryWorkspace.workspaceId, '');
assert.equal(host.workspaces.length, workspaceCountBefore, 'dryRun writes nothing');

const createdWorkspace = await host.workspaceTool.definition.execute({ name: '新工作区', path: join(TEMP_HOME, 'ws-new') }, exec);
assert.equal(createdWorkspace.created, true);
assert.equal(createdWorkspace.name, '新工作区');
assert.ok(createdWorkspace.workspaceId.startsWith('ws-created-'));
assert.ok(host.workspaces.some((workspace) => workspace.title === '新工作区'));
assert.deepEqual(validateAgainstSchema(host.workspaceTool.definition.output.schema, createdWorkspace), [], 'workspace output matches its declared schema');

const sameWorkspace = await host.workspaceTool.definition.execute({ name: '新工作区', path: join(TEMP_HOME, 'ws-new') }, exec);
assert.equal(sameWorkspace.created, false, 'same name + same path is idempotent');
assert.equal(sameWorkspace.workspaceId, createdWorkspace.workspaceId);
await assert.rejects(
  () => host.workspaceTool.definition.execute({ name: '新工作区', path: join(TEMP_HOME, 'ws-other') }, exec),
  /workspace-conflict/,
  'same name + different path conflicts',
);
await assert.rejects(
  () => host.workspaceTool.definition.execute({ name: '另一个工作区', path: join(TEMP_HOME, 'ws-new') }, exec),
  /workspace-conflict/,
  'an occupied path conflicts instead of renaming the existing Workspace',
);
await assert.rejects(
  () => host.workspaceTool.definition.execute({ name: '缺失目录', path: join(TEMP_HOME, 'missing-ws') }, exec),
  /path-not-found/,
  'a missing path is rejected (never auto-created)',
);
const wsSession = await host.ensureTool.definition.execute({ workspace: '新工作区', title: '工作区会话' }, exec);
assert.equal(wsSession.created, true, 'ensure can create a Session inside the new Workspace');
const wsList = await host.listTool.definition.execute({ workspace: '新工作区' }, exec);
assert.equal(wsList.sessions[0].workspace, '新工作区');

// --- workspace rename / delete --------------------------------------------
const wsRenamed = await host.workspaceRenameTool.definition.execute({ workspace: '新工作区', newName: '改名工作区' }, exec);
assert.equal(wsRenamed.workspaceId, createdWorkspace.workspaceId);
assert.equal(wsRenamed.name, '改名工作区');
assert.ok(host.workspaces.some((workspace) => workspace.title === '改名工作区'));
assert.deepEqual(validateAgainstSchema(host.workspaceRenameTool.definition.output.schema, wsRenamed), [], 'workspace rename output matches its declared schema');
await assert.rejects(
  () => host.workspaceRenameTool.definition.execute({ workspace: '改名工作区', newName: '通用' }, exec),
  /workspace-conflict/,
  'renaming to an existing Workspace name conflicts',
);
await assert.rejects(
  () => host.workspaceRenameTool.definition.execute({ workspace: '不存在的ws', newName: 'x' }, exec),
  /workspace-not-found/,
);

await assert.rejects(
  () => host.workspaceDeleteTool.definition.execute({ workspace: '改名工作区' }, exec),
  /confirm-required/,
  'deleting a Workspace that still owns Sessions requires confirm',
);
const wsMember = catalogItems.find((item) => item.sessionId === wsSession.sessionId);
wsMember.running = true;
await assert.rejects(
  () => host.workspaceDeleteTool.definition.execute({ workspace: '改名工作区', confirm: true }, exec),
  /workspace-active/,
  'a Workspace with a running Session is refused',
);
wsMember.running = false;
const wsDeleted = await host.workspaceDeleteTool.definition.execute({ workspace: '改名工作区', confirm: true }, exec);
assert.equal(wsDeleted.deleted, true);
assert.equal(host.workspaces.some((workspace) => workspace.title === '改名工作区'), false);
assert.ok(existsSync(join(TEMP_HOME, 'ws-new')), 'workspace directory is preserved');
assert.deepEqual(validateAgainstSchema(host.workspaceDeleteTool.definition.output.schema, wsDeleted), [], 'workspace delete output matches its declared schema');
await assert.rejects(
  () => host.workspaceDeleteTool.definition.execute({ workspace: '不存在的ws' }, exec),
  /workspace-not-found/,
);

// --- reorder tool: workspace manual order ---------------------------------
catalogItems.push(
  { sessionId: 'o1', cwd: TEMP_HOME, updatedAt: 1, running: false, projections: { values: { title: '排序一' } } },
  { sessionId: 'o2', cwd: TEMP_HOME, updatedAt: 2, running: false, projections: { values: { title: '排序二' } } },
  { sessionId: 'o3', cwd: TEMP_HOME, updatedAt: 3, running: false, projections: { values: { title: '排序三' } } },
);
writeTestSessionStorage('o1');
writeTestSessionStorage('o2');
writeTestSessionStorage('o3');
const orderWorkspace = host.workspaces.find((workspace) => workspace.id === 'w-order');
const otherWorkspaceBefore = [...host.workspaces.find((workspace) => workspace.id === 'w1').sessionIds];

const initialOrder = await host.listTool.definition.execute({ workspace: '排序测试' }, exec);
assert.deepEqual(initialOrder.sessions.map((row) => row.sessionId), ['o1', 'o2', 'o3'], 'workspace-filtered list follows manual order');

const movedTop = await host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o3', position: 'top' }, exec);
assert.deepEqual(movedTop, { workspaceId: 'w-order', sessionId: 'o3', position: 'top' });
assert.deepEqual(orderWorkspace.sessionIds, ['o3', 'o1', 'o2']);
assert.equal((await host.listTool.definition.execute({ workspace: '排序测试' }, exec)).sessions[0].sessionId, 'o3');

await host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o1', position: 'bottom' }, exec);
assert.deepEqual(orderWorkspace.sessionIds, ['o3', 'o2', 'o1'], 'bottom appends');
assert.equal((await host.listTool.definition.execute({ workspace: '排序测试' }, exec)).sessions.at(-1).sessionId, 'o1');

await host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o1', position: 'before', relativeTo: 'o2' }, exec);
assert.deepEqual(orderWorkspace.sessionIds, ['o3', 'o1', 'o2'], 'before anchors');
await host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o3', position: 'after', relativeTo: 'o2' }, exec);
assert.deepEqual(orderWorkspace.sessionIds, ['o1', 'o2', 'o3'], 'after the last anchor appends');
assert.deepEqual(host.workspaces.find((workspace) => workspace.id === 'w1').sessionIds, otherWorkspaceBefore, 'other Workspaces are untouched');

await assert.rejects(
  () => host.reorderTool.definition.execute({ workspace: '排序测试', session: 's1', position: 'top' }, exec),
  /session-not-member/,
  'a Session from another Workspace is rejected',
);
await assert.rejects(
  () => host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o1', position: 'before' }, exec),
  /relative-required/,
  'before/after requires relativeTo',
);
await assert.rejects(
  () => host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o1', position: 'before', relativeTo: 's1' }, exec),
  /session-not-member/,
  'relativeTo from another Workspace is rejected',
);
await assert.rejects(
  () => host.reorderTool.definition.execute({ workspace: '排序测试', session: 'o1', position: 'middle' }, exec),
  /invalid-position/,
);
assert.deepEqual(validateAgainstSchema(host.reorderTool.definition.output.schema, movedTop), [], 'reorder output matches its declared schema');

// --- detach tool / delete membership cleanup ------------------------------
host.workspaces.find((workspace) => workspace.id === 'w-order').sessionIds.push('ghostmember');
const detachedGhost = await host.detachTool.definition.execute({ workspace: '排序测试', session: 'ghostmember' }, exec);
assert.deepEqual(detachedGhost, { workspaceId: 'w-order', sessionId: 'ghostmember', detached: true });
assert.equal(host.workspaces.find((workspace) => workspace.id === 'w-order').sessionIds.includes('ghostmember'), false, 'ghost member is detached');
assert.deepEqual(validateAgainstSchema(host.detachTool.definition.output.schema, detachedGhost), [], 'detach output matches its declared schema');
await assert.rejects(
  () => host.detachTool.definition.execute({ workspace: '排序测试', session: 's1' }, exec),
  /session-not-member/,
  'detach refuses a Session from another Workspace',
);
await assert.rejects(
  () => host.detachTool.definition.execute({ workspace: '排序测试', session: 'missing-ghost' }, exec),
  /session-not-found/,
);

catalogItems.push({ sessionId: 'mem1', cwd: TEMP_HOME, updatedAt: 86, running: false, projections: { values: { title: '成员删除' } } });
writeTestSessionStorage('mem1');
host.workspaces.find((workspace) => workspace.id === 'w-order').sessionIds.push('mem1');
const deletedMember = await host.deleteTool.definition.execute({ session: 'mem1', mode: 'delete', confirm: true }, exec);
assert.equal(deletedMember.results[0].ok, true);
assert.equal(host.workspaces.find((workspace) => workspace.id === 'w-order').sessionIds.includes('mem1'), false, 'delete detaches the member from its Workspace');
const detachedDeleted = await host.detachTool.definition.execute({ workspace: '排序测试', session: 'mem1' }, exec);
assert.equal(detachedDeleted.detached, false, 'deleting then detaching is idempotent');

// --- interrupt tool / send interrupt:true ----------------------------------
const sc = host.services.sessionController;
const sessionState = sc.sessionState;
sessionState.running = false;
sessionState.queue = null;
host.cancelCalls.length = 0;
const idleInterrupt = await host.interruptTool.definition.execute({ session: 's2' }, exec);
assert.equal(idleInterrupt.interrupted, false, 'idle Session reports not interrupted');
assert.equal(idleInterrupt.running, false);
assert.equal(host.cancelCalls.length, 0, 'idle Session never calls cancel');
assert.deepEqual(validateAgainstSchema(host.interruptTool.definition.output.schema, idleInterrupt), [], 'interrupt output matches its declared schema');

sessionState.running = true;
host.cancelCalls.length = 0;
const runningInterrupt = await host.interruptTool.definition.execute({ session: 's2', reason: '覆盖指令' }, exec);
assert.equal(runningInterrupt.interrupted, true, 'running Session is interrupted');
assert.equal(runningInterrupt.running, false);
assert.equal(runningInterrupt.reason, '覆盖指令');
assert.deepEqual(host.cancelCalls, ['s2'], 'interrupt calls sessionController.cancel');
assert.deepEqual(validateAgainstSchema(host.interruptTool.definition.output.schema, runningInterrupt), []);

await assert.rejects(() => host.interruptTool.definition.execute({ session: 's1' }, exec), /self-protected/, 'interrupt refuses the caller Session');
await assert.rejects(() => host.interruptTool.definition.execute({ session: '不存在的会话', reason: 'x' }, exec), /session-not-found/);

sessionState.running = true;
sessionState.queue = [{ id: 'q1', placement: 'queued', content: [] }];
sessionState.autoStartOnPrompt = true;
host.cancelCalls.length = 0;
host.queueRemoved.length = 0;
host.promptCalls.length = 0;
const overridden = await host.sendTool.definition.execute({ session: 's2', message: '覆盖指令', interrupt: true }, exec);
assert.equal(overridden.interrupted, true, 'send interrupt reports that it cancelled the old turn');
assert.equal(overridden.started, true);
assert.ok(host.cancelCalls.includes('s2'), 'send interrupt calls cancel');
assert.deepEqual(host.queueRemoved, ['q1'], 'send interrupt clears queued items');
assert.equal(host.promptCalls.at(-1).request.content[0].text, '覆盖指令');
assert.deepEqual(validateAgainstSchema(host.sendTool.definition.output.schema, overridden), [], 'send interrupt output matches its declared schema');

sessionState.running = false;
sessionState.queue = null;
host.cancelCalls.length = 0;
host.promptCalls.length = 0;
const noInterrupt = await host.sendTool.definition.execute({ session: 's2', message: '空闲注入', interrupt: true }, exec);
assert.equal(noInterrupt.interrupted, false, 'send interrupt on an idle Session does not cancel');
assert.equal(host.cancelCalls.length, 0);
sessionState.autoStartOnPrompt = false;
await assert.rejects(
  () => host.sendTool.definition.execute({ session: 's1', message: 'x', interrupt: true }, exec),
  /self-protected/,
  'send interrupt refuses the caller Session',
);

// switch back off: tools hidden again that instance
host.commands[0].handler({ agent, rawInput: 'off' });
assert.equal(host.sendTool.options.when({ agent }), false);

rmSync(TEMP_HOME, { recursive: true, force: true });
console.log('session-comm host smoke test: OK');
