/**
 * Node smoke test for the session-comm client bundle.
 *
 * Runs the real client.js through stubbed `window.__ModuleLoader__` / `react`
 * / DOM so the factory body, the exported plugin shape, `apply()` and the pure
 * helpers are exercised without a browser. Beyond the pure helpers it drives
 * the two Remote operation paths and a small hook runtime that renders the
 * registered components, so a render-time crash or a wrong prompt request is
 * caught before installation.
 */
import assert from 'node:assert/strict';

const registered = [];
let factory;

globalThis.window = {
  location: { origin: 'http://127.0.0.1:53069' },
  addEventListener() {},
  removeEventListener() {},
  __ModuleLoader__: {
    load(registration) {
      factory = registration.factory;
    },
  },
};

globalThis.document = {
  head: { appendChild() {} },
  addEventListener() {},
  removeEventListener() {},
  createElement() {
    return { dataset: {}, textContent: '', remove() {} };
  },
};

await import(new URL('../client.js', import.meta.url).href);

assert.equal(typeof factory, 'function', 'client bundle registers a factory');

// --- minimal React runtime ------------------------------------------------
let hookRuntime = null;
const reactStub = {
  Fragment: 'Fragment',
  createElement(type, props, ...children) {
    return { type, props: props || {}, children };
  },
  useState(initial) {
    return hookRuntime.useState(initial);
  },
  useEffect(fn, deps) {
    return hookRuntime.useEffect(fn, deps);
  },
  useCallback(fn, deps) {
    return hookRuntime.useCallback(fn, deps);
  },
  useRef(initial) {
    return hookRuntime.useRef(initial);
  },
};

const mod = factory((id) => {
  if (id === 'react') return reactStub;
  throw new Error('unexpected require: ' + id);
});

assert.equal(typeof mod.apply, 'function', 'plugin exports apply');
assert.deepEqual(mod.inject.slice().sort(), ['locale', 'remote', 'remote.commands', 'remote.session', 'sessions', 'slots'].sort());

const {
  extractLatestUrl,
  extractSessionLinks,
  readSessionLinkCandidates,
  buildBringOnlinePrompt,
  unwrapRemote,
  sessionTitleOf,
  cwdName,
  trimUrl,
  groupTargetRows,
  textsFromEvent,
  injectPrompt,
  canonicalSessionMention,
  buildInjectedMessage,
} = mod.__internals;

// --- URL extraction: system-link scoring ---------------------------------
const assistantMessage = (text) => ({ type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } } });
const userMessage = (text) => ({ type: 'event', event: { type: 'user/message', data: { content: [{ type: 'text', text }] } } });
const toolResult = (text, toolCallId) => ({ type: 'event', event: { type: 'tool/result', data: { message: { toolCallId, content: [{ type: 'text', text }] } } } });
const toolCall = (callId, args) => ({ type: 'event', event: { type: 'tool/call', data: { callId, name: 'bash', arguments: args } } });

// a publicly reachable system link is what "上线" needs; a loopback URL is not
assert.equal(
  extractLatestUrl([userMessage('帮我做一个官网'), assistantMessage('开发完成，运行在 http://127.0.0.1:3000 。'), assistantMessage('公网访问地址：https://demo.acme.com/app')]),
  'https://demo.acme.com/app',
);
assert.equal(extractLatestUrl([assistantMessage('本地预览 http://127.0.0.1:8082')]), undefined, 'loopback is never auto-filled');
assert.equal(extractLatestUrl([assistantMessage('LAN 地址 http://192.168.1.8:3000')]), undefined, 'LAN is never auto-filled');

// code-hosting receipts (releases/packages) are not the developed system
const receiptEntries = [assistantMessage('发布记录见 https://github.com/acme/app/releases/tag/v1.0.0')];
assert.equal(extractLatestUrl(receiptEntries), undefined);
assert.equal(extractSessionLinks(receiptEntries).length, 1, 'the receipt link stays a low-confidence candidate');

// dev-server output: a public tunnel URL beats the loopback one it prints next to
const serverEntries = [
  assistantMessage('仓库：https://github.com/acme/app'),
  toolCall('call-1', 'npm run dev'),
  toolResult('VITE ready\n  Local:   http://localhost:5173/\n  Network: https://abc123.ngrok.io', 'call-1'),
];
assert.equal(extractLatestUrl(serverEntries), 'https://abc123.ngrok.io');
assert.equal(extractSessionLinks(serverEntries)[0].source, 'tool');

// a loopback-only dev-server output must not be auto-filled as the system link
const loopbackOnly = [toolCall('call-2', 'npm run dev'), toolResult('VITE ready\n  Local:   http://localhost:5173/', 'call-2')];
assert.equal(extractLatestUrl(loopbackOnly), undefined);

// regression: tool dumps full of infra/config URLs must not beat the assistant's
// delivered entry ("入口：https://wkeeli.cn/lst/"); monitoring endpoints are penalized
const infraDumpEntries = [
  assistantMessage('已部署完成，公网入口：<https://wkeeli.cn/lst/>（全站 Basic Auth）'),
  toolResult(
    'DEV_METRICS_URL = "http://180.76.180.249:9100/metrics"\n' +
      '{"url": "https://wkeeli.cn/paotui/"}\n{"url": "https://wkeeli.cn/vgame/"}\n{"url": "https://dsh.wkeeli.cn/"}',
    'call-3',
  ),
];
assert.equal(extractLatestUrl(infraDumpEntries), 'https://wkeeli.cn/lst/');
assert.ok(
  extractSessionLinks(infraDumpEntries).findIndex((candidate) => candidate.url.includes(':9100/metrics')) > -1 &&
    extractSessionLinks(infraDumpEntries).find((candidate) => candidate.url.includes(':9100/metrics')).score < 0,
  'monitoring endpoint is not a plausible system link',
);

// the announced entry page beats a sub-resource/API path in the same summary
assert.equal(
  extractLatestUrl([assistantMessage('入口：<https://wkeeli.cn/lst/>，API：https://wkeeli.cn/lst/api/services')]),
  'https://wkeeli.cn/lst/',
);

// harness GUI origin is never the developed system (localhost and 127.0.0.1 are one origin)
assert.equal(extractLatestUrl([assistantMessage('打开 http://localhost:53069 处理')]), undefined);
assert.equal(extractLatestUrl([userMessage('把 http://127.0.0.1:53069 刷新一下')]), undefined);

// markdown-wrapped link, trailing punctuation trimmed
assert.equal(trimUrl('https://a.example.com/x).'), 'https://a.example.com/x)');

// no link
assert.equal(extractLatestUrl([]), undefined);
assert.equal(extractLatestUrl([userMessage('')]), undefined);

// event text shapes
assert.deepEqual(textsFromEvent({ type: 'user/message', data: { content: [{ type: 'text', text: 'a' }] } }), ['a']);
assert.deepEqual(textsFromEvent({ type: 'tool/call', data: { arguments: '{}' } }), []);

// --- prompt template ------------------------------------------------------
assert.equal(buildBringOnlinePrompt('https://xxxx'), '将https://xxxx上线');

// --- native cross-session context mention ---------------------------------
{
  const encoded = Buffer.from(JSON.stringify('s1'), 'utf8').toString('base64url');
  const mention = canonicalSessionMention('s1', '官网开发');
  assert.equal(mention, `@[官网开发](dsh-session:${encoded})`, 'canonical DSH session-reference mention');
  // labels cannot break the Markdown mention syntax
  assert.ok(canonicalSessionMention('s1', 'a]b\nc').startsWith('@[a b c](dsh-session:'));
  // non-ascii / quote-bearing ids round-trip through JSON + base64url
  const oddId = 'session-中文"x';
  assert.equal(canonicalSessionMention(oddId, 'x'), `@[x](dsh-session:${Buffer.from(JSON.stringify(oddId), 'utf8').toString('base64url')})`);

  // prompt + context: the task stays first, the reference is attached
  const combined = buildInjectedMessage('将https://app.acme.com上线', mention);
  assert.ok(combined.startsWith('将https://app.acme.com上线'));
  assert.ok(combined.includes(mention));

  // context only: a readable instruction carrying the reference
  const contextOnly = buildInjectedMessage('', mention);
  assert.ok(contextOnly.startsWith('请先阅读'));
  assert.ok(contextOnly.includes(mention));

  // no mention means the plain prompt is untouched
  assert.equal(buildInjectedMessage('  hello  ', undefined), 'hello');
}

// --- remote envelope ------------------------------------------------------
assert.equal(unwrapRemote({ ok: true, value: 42 }), 42);
assert.throws(() => unwrapRemote({ ok: false, error: { code: 'x', message: 'boom' } }), /boom/);
assert.equal(unwrapRemote('plain'), 'plain');

// --- session label helpers ------------------------------------------------
assert.equal(sessionTitleOf({ projections: { values: { title: '官网开发' } } }), '官网开发');
assert.equal(sessionTitleOf({ projections: { values: {} } }), '');
assert.equal(sessionTitleOf({}), '');
assert.equal(cwdName('C:\\Users\\x\\Desktop\\会话通信插件'), '会话通信插件');
assert.equal(cwdName(''), '');

// --- target grouping by Workspace ("workspace / session") ------------------
{
  const rows = [
    { id: 's1', title: '官网开发', cwd: 'C:\\work\\web' },
    { id: 's2', title: '', cwd: 'C:\\work\\ops' },
    { id: 's5', title: '散会话', cwd: 'C:\\work\\misc' },
    { id: 's6', title: '无目录会话', cwd: '' },
  ];
  const snapshot = {
    items: [
      { workspaceId: 'w2', title: '运维工作区', sessionIds: ['s2'] },
      { workspaceId: 'w1', title: '官网工作区', sessionIds: ['s1'] },
    ],
  };
  const groups = groupTargetRows(rows, snapshot, '其他会话');
  assert.deepEqual(
    groups.slice(0, 2).map((group) => group.title),
    ['运维工作区', '官网工作区'],
    'workspace registry order first',
  );
  assert.deepEqual(
    groups.slice(2).map((group) => group.title).sort(),
    ['misc', '其他会话'].sort(),
    'Sessions outside Workspaces group by folder, with the ungrouped label for no cwd',
  );
  assert.deepEqual(groups[0].rows.map((row) => row.id), ['s2']);
  assert.deepEqual(groups[1].rows.map((row) => row.id), ['s1']);
  // without Workspace data the picker still groups by folder
  const folderGroups = groupTargetRows(rows, undefined, '其他会话');
  assert.ok(folderGroups.some((group) => group.title === 'ops' && group.rows[0].id === 's2'));
  assert.ok(folderGroups.some((group) => group.title === '其他会话' && group.rows[0].id === 's6'));
  assert.equal(folderGroups.find((group) => group.title === 'ops').key, 'folder:ops');
}

// --- apply() registration wiring -----------------------------------------
const effects = [];
const registerCtx = {
  effect(callback, label) {
    const dispose = callback();
    effects.push([label, dispose]);
    return () => {};
  },
  locale: { register: () => () => {} },
  slots: {
    inject(key, callback) {
      callback();
      return () => {};
    },
    register(options, component) {
      registered.push({ options, component });
      return () => {};
    },
  },
};
mod.apply(registerCtx);

assert.equal(registered.length, 3, 'three slot contributions');
assert.equal(registered[0].options.name, 'conversation.input.left');
assert.equal(registered[0].options.id, 'session-comm');
assert.equal(typeof registered[0].component, 'function');
assert.equal(registered[1].options.name, 'shell.overlay');
assert.equal(typeof registered[1].component, 'function');
assert.equal(registered[2].options.name, 'conversation.chat.commandview');
assert.equal(registered[2].options.key, 'sessioncomm', 'the /sessioncomm command rows are hidden by key');
assert.equal(registered[2].component(), null, 'the keyed renderer renders nothing');
assert.equal(effects.length, 2, 'stylesheet and dictionaries effects installed');
for (const [, dispose] of effects) {
  if (typeof dispose === 'function') dispose();
}

const Trigger = registered[0].component;
const Panel = registered[1].component;

// --- Remote operation paths with a fake Client context --------------------
const promptCalls = [];
const commandCalls = [];
const opCtx = {
  effect: () => () => {},
  locale: { register: () => () => {}, getLocale: () => ({ active: 'zh', locales: [], revision: 1 }) },
  slots: { inject: () => () => {}, register: () => () => {} },
  remote: {
    commands: {
      execute: async (sessionId, line) => {
        commandCalls.push({ sessionId, line });
        const normalized = String(line || '').trim();
        const text = normalized.endsWith(' on') ? 'sessioncomm:on' : normalized.endsWith(' off') ? 'sessioncomm:off' : 'sessioncomm:off';
        return { ok: true, value: { commandId: 'cmd-1', result: { kind: 'success', text } } };
      },
    },
    session: {
      list: async () => ({
        ok: true,
        value: {
          items: [
            { sessionId: 's1', cwd: 'C:\\work\\web', running: false, blank: false, agentAvailable: true, projections: { values: { title: '官网开发' } } },
            { sessionId: 's2', cwd: 'C:\\work\\ops', running: true, blank: false, agentAvailable: true },
            { sessionId: 's3', cwd: 'C:\\work\\web', running: false, blank: false, agentAvailable: true, origin: 'subagent' },
            { sessionId: 's4', cwd: 'C:\\work\\old', running: false, blank: false, agentAvailable: false },
          ],
        },
      }),
      prompt: async (request) => {
        promptCalls.push(request);
        return { ok: true, value: { accepted: true } };
      },
    },
  },
  sessions: {
    using: async (target, options, operation) =>
      operation({
        ready: Promise.resolve(),
        binding: {
          eventSource: {
            getSnapshot: () => ({ entries: [{ type: 'event', event: { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已上线到 https://app.acme.com' }] } } } }] }),
          },
        },
      }),
  },
};
mod.apply(opCtx);

const opLinks = await readSessionLinkCandidates('s1');
assert.equal(opLinks[0].url, 'https://app.acme.com');

// --- backward history walk -------------------------------------------------
// The current round only carries a release receipt; the public system link lives
// on an older page, so the search must load older history and find it.
{
  const olderPage = [assistantMessage('系统已部署：https://app.acme.com')];
  let currentEntries = [assistantMessage('最新发布：https://github.com/acme/app/releases/tag/v2.0.0')];
  let hasMore = true;
  let loadOlderCalls = 0;
  const historyCtx = {
    ...opCtx,
    sessions: {
      using: async (target, options, operation) =>
        operation({
          ready: Promise.resolve(),
          binding: {
            session: {
              getSnapshot: () => ({ hasMore, loadingOlder: false }),
              loadOlder: async () => {
                loadOlderCalls += 1;
                currentEntries = [...olderPage, ...currentEntries];
                hasMore = false;
              },
            },
            eventSource: { getSnapshot: () => ({ entries: currentEntries }) },
          },
        }),
    },
  };
  mod.apply(historyCtx);
  const walked = await readSessionLinkCandidates('s1');
  assert.equal(loadOlderCalls, 1, 'older history page requested exactly once');
  assert.equal(walked[0].url, 'https://app.acme.com', 'public link from the older page wins');
  assert.ok(
    walked.some((candidate) => candidate.url.includes('github.com')),
    'repo receipt remains a low-confidence candidate',
  );
  mod.apply(opCtx);
}

await injectPrompt('s2', '将https://app.acme.com上线');
assert.equal(promptCalls.length, 1, 'one prompt admitted');
const sent = promptCalls[0];
assert.equal(typeof sent.requestId, 'string');
assert.equal(sent.sessionId, 's2');
assert.equal(sent.mode, 'queue');
assert.deepEqual(sent.content, [{ type: 'text', text: '将https://app.acme.com上线' }]);

// a Client context that denies the namespace property must fail with the explicit
// "unavailable" error rather than leaking the injected-property guard error
mod.apply({
  ...opCtx,
  remote: new Proxy({}, { get() { throw new Error('cannot get property "remote.session" without inject'); } }),
});
await assert.rejects(() => injectPrompt('s2', 'x'), /session remote unavailable/);
mod.apply(opCtx);

// --- rendered component smoke test ---------------------------------------
/** Hook runtime with per-index cells, dependency fallback, and effect flush. */
function createHookRuntime() {
  const cells = [];
  let cursor = 0;
  const pendingEffects = [];
  let dirty = false;
  const runtime = {
    beginPass() {
      cursor = 0;
      pendingEffects.length = 0;
    },
    useState(initial) {
      const index = cursor++;
      if (!(index in cells)) {
        cells[index] = { kind: 'state', value: typeof initial === 'function' ? initial() : initial };
      }
      const cell = cells[index];
      return [
        cell.value,
        (next) => {
          cell.value = typeof next === 'function' ? next(cell.value) : next;
          dirty = true;
        },
      ];
    },
    useEffect(fn, deps) {
      const index = cursor++;
      const previous = cells[index];
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((value, i) => value !== previous.deps[i]);
      if (changed) {
        cells[index] = { kind: 'effect', deps };
        pendingEffects.push(fn);
      }
    },
    useCallback(fn, deps) {
      const index = cursor++;
      const previous = cells[index];
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((value, i) => value !== previous.deps[i]);
      if (changed) cells[index] = { kind: 'callback', deps, fn };
      return cells[index].fn;
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = { kind: 'ref', current: initial };
      return cells[index];
    },
    takeEffects() {
      return pendingEffects.slice();
    },
    takeDirty() {
      const value = dirty;
      dirty = false;
      return value;
    },
  };
  return runtime;
}

/** Mount a component against its own hook runtime; render and flush effects. */
function mount(Component, props) {
  const runtime = createHookRuntime();
  const cleanups = [];
  return {
    async render(passes = 8) {
      let tree;
      for (let pass = 0; pass < passes; pass += 1) {
        hookRuntime = runtime;
        runtime.beginPass();
        tree = Component(props);
        for (const effect of runtime.takeEffects()) {
          const cleanup = effect();
          if (typeof cleanup === 'function') cleanups.push(cleanup);
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (!runtime.takeDirty() && pass > 0) break;
      }
      return tree;
    },
    dispose() {
      for (const cleanup of cleanups) cleanup();
      cleanups.length = 0;
    },
  };
}

/** Depth-first search through the stub element tree. */
function findNode(tree, predicate) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (!tree || typeof tree !== 'object') return undefined;
  if (predicate(tree)) return tree;
  return findNode(tree.children, predicate);
}

/** Concatenated text of a stub element tree. */
function textOf(tree) {
  if (Array.isArray(tree)) return tree.map(textOf).join('');
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (!tree || typeof tree !== 'object') return '';
  return textOf(tree.children);
}

/** Every node of a stub element tree matching a predicate. */
function collectNodes(tree, predicate) {
  const found = [];
  (function walk(node) {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (predicate(node)) found.push(node);
    walk(node.children);
  })(tree);
  return found;
}

// trigger renders an accessible button
const triggerTree = await mount(Trigger, { sessionId: 's1' }).render();
const triggerButton = findNode(triggerTree, (node) => node.type === 'button' && node.props['data-session-comm-trigger'] !== undefined);
assert.ok(triggerButton, 'trigger renders a button');
assert.equal(triggerButton.props['aria-label'], '会话通信：把提示词注入到指定会话', 'trigger aria-label comes from the Chinese dictionary fallback');

// the panel is hidden until the trigger opens the shared store
const closedTree = await mount(Panel, {}).render();
assert.equal(closedTree, null, 'panel starts closed');

triggerButton.props.onClick();
globalThis.window.location.origin = 'http://127.0.0.1:53069';
const workspaceSnapshot = {
  items: [{ workspaceId: 'w1', title: '官网工作区', sessionIds: ['s1', 's2'] }],
  archivedSessionIds: [],
  pinnedSessionIds: [],
  state: 'ready',
  phase: 'ready',
  error: null,
};
const openedTree = await mount(Panel, { useWorkspaces: (selector) => selector(workspaceSnapshot) }).render();
assert.ok(openedTree, 'panel opens');

// execute the panel body (the wrapper returns a PanelDialog element)
const dialogElement = openedTree;
assert.equal(typeof dialogElement.type, 'function', 'panel renders the dialog component');
const panelHandle = mount(dialogElement.type, dialogElement.props);
let dialogTree = await panelHandle.render();

// --- Session-tools switch (client ← /sessioncomm command) -------------------
const toolsCheckbox = findNode(dialogTree, (node) => node.type === 'input' && node.props['data-session-comm-tools'] !== undefined);
assert.ok(toolsCheckbox, 'Session-tools switch rendered');
assert.equal(toolsCheckbox.props.checked, false, 'Session tools start disabled');
assert.ok(
  commandCalls.some((call) => call.sessionId === 's1' && call.line === '/sessioncomm status'),
  'panel syncs the switch from the Host command',
);
toolsCheckbox.props.onChange({ target: { checked: true } });
await new Promise((resolve) => setTimeout(resolve, 0));
dialogTree = await panelHandle.render();
assert.ok(commandCalls.some((call) => call.line === '/sessioncomm on'), 'turning the switch on calls /sessioncomm on');
assert.equal(
  findNode(dialogTree, (node) => node.type === 'input' && node.props['data-session-comm-tools'] !== undefined).props.checked,
  true,
  'switch reflects the enabled Host state',
);
// switch off again
const toolsOnCheckbox = findNode(dialogTree, (node) => node.type === 'input' && node.props['data-session-comm-tools'] !== undefined);
toolsOnCheckbox.props.onChange({ target: { checked: false } });
await new Promise((resolve) => setTimeout(resolve, 0));
dialogTree = await panelHandle.render();
assert.ok(commandCalls.some((call) => call.line === '/sessioncomm off'), 'turning the switch off calls /sessioncomm off');

const linkInput = findNode(dialogTree, (node) => node.type === 'input' && node.props.placeholder === 'https://…');
assert.ok(linkInput, 'system link input rendered');
assert.equal(linkInput.props.value, 'https://app.acme.com', 'best-scoring public system link auto-filled');

const textarea = findNode(dialogTree, (node) => node.type === 'textarea');
assert.ok(textarea, 'prompt textarea rendered');
textarea.props.onChange({ target: { value: '将https://app.acme.com上线' } });
dialogTree = await panelHandle.render();

// --- target picker: full "Workspace / Session" text, searchable ------------
const pickerTrigger = findNode(dialogTree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'listbox');
assert.ok(pickerTrigger, 'target picker trigger rendered');
assert.equal(pickerTrigger.props['aria-expanded'], false, 'picker starts closed');
pickerTrigger.props.onClick();
dialogTree = await panelHandle.render();

const pickerRows = collectNodes(dialogTree, (node) => node.type === 'button' && node.props['data-session-comm-target'] !== undefined);
assert.deepEqual(
  pickerRows.map((row) => row.props['data-session-comm-target']).sort(),
  ['s1', 's2', 's4'],
  'every injectable Session is listed, including cold ones (agentAvailable=false)',
);
assert.ok(
  pickerRows.some((row) => row.props['data-session-comm-target'] === 's4'),
  'a cold Session is still offered as a target',
);
assert.ok(
  !pickerRows.some((row) => row.props['data-session-comm-target'] === 's3'),
  'subagent-owned Sessions are excluded',
);
const s1Row = pickerRows.find((row) => row.props['data-session-comm-target'] === 's1');
assert.ok(textOf(s1Row).includes('官网工作区 / 官网开发'), 'row shows the full "Workspace / Session" label');
assert.ok(textOf(s1Row).includes('（当前会话）'), 'row keeps the current-Session tag');

// search filters by the full label text
const pickerSearch = findNode(dialogTree, (node) => node.type === 'input' && node.props.placeholder === '搜索工作区或会话…');
assert.ok(pickerSearch, 'picker search rendered');
pickerSearch.props.onChange({ target: { value: '官网开发' } });
dialogTree = await panelHandle.render();
assert.deepEqual(
  collectNodes(dialogTree, (node) => node.type === 'button' && node.props['data-session-comm-target'] !== undefined).map(
    (row) => row.props['data-session-comm-target'],
  ),
  ['s1'],
  'search narrows the picker to the matching Session',
);
pickerSearch.props.onChange({ target: { value: '' } });
dialogTree = await panelHandle.render();

/** Open the picker, click one target row, and return the settled tree. */
const pickTarget = async (id) => {
  let tree = await panelHandle.render();
  const trigger = findNode(tree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'listbox');
  if (trigger.props['aria-expanded'] !== true) {
    trigger.props.onClick();
    tree = await panelHandle.render();
  }
  const row = findNode(tree, (node) => node.type === 'button' && node.props['data-session-comm-target'] === id);
  assert.ok(row, 'target row for ' + id);
  row.props.onClick();
  return await panelHandle.render();
};

// pick s2; the closed trigger shows the full selection
dialogTree = await pickTarget('s2');
const pickerAfterPick = findNode(dialogTree, (node) => node.type === 'button' && node.props['aria-haspopup'] === 'listbox');
assert.ok(textOf(pickerAfterPick).includes('官网工作区 / ops'), 'selected target is shown in full');
assert.equal(pickerAfterPick.props['aria-expanded'], false, 'picker closes after choosing');

const sendButton = findNode(
  dialogTree,
  (node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('dsc-btn-primary'),
);
assert.ok(sendButton, 'send button rendered');
assert.equal(sendButton.props.disabled, false);
promptCalls.length = 0;
await sendButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(promptCalls.length, 1, 'send injects one prompt');
assert.equal(promptCalls[0].sessionId, 's2');
assert.deepEqual(promptCalls[0].content, [{ type: 'text', text: '将https://app.acme.com上线' }]);
dialogTree = await panelHandle.render();
assert.ok(findNode(dialogTree, (node) => node.type === 'div' && node.props.role === 'status'), 'status line rendered');

// --- context injection through the native @session reference ---------------
const contextCheckbox = findNode(dialogTree, (node) => node.type === 'input' && node.props['data-session-comm-context'] !== undefined);
assert.ok(contextCheckbox, 'context checkbox rendered');
assert.equal(contextCheckbox.props.checked, false, 'context injection is opt-in');

// tick the checkbox, clear the prompt, send: context-only injection
contextCheckbox.props.onChange({ target: { checked: true } });
textarea.props.onChange({ target: { value: '' } });
dialogTree = await panelHandle.render();
const contextOnlyButton = findNode(
  dialogTree,
  (node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('dsc-btn-primary'),
);
assert.ok(contextOnlyButton, 'send button rendered with context attached');
promptCalls.length = 0;
await contextOnlyButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(promptCalls.length, 1, 'context-only injection sends one prompt');
const contextText = promptCalls[0].content[0].text;
assert.ok(contextText.includes('dsh-session:'), 'injected text carries a canonical session reference');
assert.ok(contextText.includes('官网开发'), 'mention uses the source Session title');
assert.equal(promptCalls[0].sessionId, 's2', 'context goes to the chosen target');

// prompt + context together: the task stays first, the reference follows
textarea.props.onChange({ target: { value: '将https://app.acme.com上线' } });
dialogTree = await panelHandle.render();
const combinedButton = findNode(
  dialogTree,
  (node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('dsc-btn-primary'),
);
promptCalls.length = 0;
await combinedButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.ok(promptCalls[0].content[0].text.startsWith('将https://app.acme.com上线'));
assert.ok(promptCalls[0].content[0].text.includes('dsh-session:'));

// a Session cannot reference itself: refuse before any Remote call
dialogTree = await pickTarget('s1');
const selfButton = findNode(
  dialogTree,
  (node) => node.type === 'button' && typeof node.props.className === 'string' && node.props.className.includes('dsc-btn-primary'),
);
promptCalls.length = 0;
await selfButton.props.onClick();
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(promptCalls.length, 0, 'no Remote call for a self reference');
dialogTree = await panelHandle.render();
assert.ok(
  findNode(dialogTree, (node) => node.type === 'div' && node.props.role === 'alert' && JSON.stringify(node).includes('不能把上下文注入到当前会话本身')),
  'self-injection refusal surfaced',
);

console.log('session-comm smoke test: OK');
