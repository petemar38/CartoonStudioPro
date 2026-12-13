// The debug actions menu: a drawer over the left of the stage with one button
// per action (studio/debug-actions.js), grouped, filterable, with the last
// result underneath. Toggle with the "Debug" button in the top bar or the `
// key. `?debug` opens it on load; `?action=<id>[,<id>...]` runs actions on
// load, one after the other (handy for scripted checks and screenshots).

/**
 * @param options { actions, drawer, toggle, onResult(action, result) }
 * @returns { run(id) -> Promise<result>, open(on), list() }
 */
export function mountDebugMenu({ actions, drawer, toggle, onResult = () => {} }) {
  const byId = new Map(actions.map((action) => [action.id, action]));
  drawer.replaceChildren();

  const header = el('div', 'debug-head');
  header.append(el('strong', '', 'Debug actions'));
  const close = el('button', 'debug-close', '×');
  close.title = 'Close (`)';
  close.setAttribute('aria-label', 'Close the debug actions');
  header.append(close);
  const filter = el('input');
  filter.type = 'search';
  filter.placeholder = 'Filter actions…';
  filter.setAttribute('aria-label', 'Filter debug actions');
  const list = el('div', 'debug-groups');
  const output = el('pre', 'debug-output');
  output.setAttribute('aria-live', 'polite');
  output.textContent = 'Pick an action. Offline ones need no server.';
  drawer.append(header, filter, list, output);

  const groups = new Map();
  for (const action of actions) {
    if (!groups.has(action.group)) {
      const section = el('section', 'debug-group');
      section.dataset.group = action.group;
      section.append(el('h3', '', action.group));
      const buttons = el('div', 'debug-buttons');
      section.append(buttons);
      list.append(section);
      groups.set(action.group, { section, buttons });
    }
    const button = el('button', action.offline ? 'debug-action' : 'debug-action needs-server', action.label);
    button.dataset.action = action.id;
    button.title = [action.title, `${action.id}${action.offline ? '' : ' · needs the studio server'}`].filter(Boolean).join('\n');
    button.addEventListener('click', () => run(action.id));
    groups.get(action.group).buttons.append(button);
  }

  filter.addEventListener('input', () => {
    const needle = filter.value.trim().toLowerCase();
    for (const { section, buttons } of groups.values()) {
      let shown = 0;
      for (const button of buttons.children) {
        const match = !needle || `${button.textContent} ${button.dataset.action} ${section.dataset.group}`.toLowerCase().includes(needle);
        button.hidden = !match;
        if (match) shown += 1;
      }
      section.hidden = shown === 0;
    }
  });

  let busy = 0;
  async function run(id) {
    const action = byId.get(id);
    if (!action) {
      const result = { ok: false, error: `Unknown debug action "${id}".` };
      output.textContent = result.error;
      return result;
    }
    busy += 1;
    drawer.querySelector(`[data-action="${CSS.escape(id)}"]`)?.classList.add('running');
    output.textContent = `${action.label}…`;
    let result;
    try {
      result = (await action.run()) ?? { ok: true };
    } catch (error) {
      console.error(error);
      result = { ok: false, error: error.message };
    } finally {
      busy -= 1;
      drawer.querySelector(`[data-action="${CSS.escape(id)}"]`)?.classList.remove('running');
    }
    output.textContent = `${result.ok === false ? '✗' : '✓'} ${action.label}\n${summarize(result)}`;
    output.classList.toggle('failed', result.ok === false);
    onResult(action, result);
    return result;
  }

  function open(on = drawer.hidden) {
    drawer.hidden = !on;
    toggle.setAttribute('aria-expanded', String(on));
    toggle.classList.toggle('active', on);
    try { localStorage.setItem('studiov4-debug-open', on ? '1' : '0'); } catch { /* storage unavailable */ }
    if (on) filter.focus({ preventScroll: true });
    return on;
  }

  toggle.addEventListener('click', () => open());
  close.addEventListener('click', () => open(false));
  document.addEventListener('keydown', (event) => {
    if (event.key !== '`' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select') && event.target !== filter) return;
    event.preventDefault();
    open();
  });

  const params = new URLSearchParams(window.location.search);
  let remembered = false;
  try { remembered = localStorage.getItem('studiov4-debug-open') === '1'; } catch { /* storage unavailable */ }
  open(params.has('debug') || params.has('action') || remembered);

  return {
    run,
    open,
    busy: () => busy > 0,
    list: () => actions.map(({ id, group, label, offline }) => ({ id, group, label, offline })),
    /** Run the ids in ?action=, in order. */
    async runFromUrl() {
      const ids = (params.get('action') || '').split(',').map((id) => id.trim()).filter(Boolean);
      const results = [];
      for (const id of ids) results.push({ id, ...(await run(id)) });
      return results;
    },
  };
}

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function summarize(result) {
  const { ok, ...rest } = result || {};
  const text = JSON.stringify(rest, (key, value) => (typeof value === 'number' ? Math.round(value * 1000) / 1000 : value), 1);
  return text === '{}' ? (ok === false ? 'failed' : 'done') : text.slice(0, 900);
}
