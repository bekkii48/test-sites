// The local Jekyll catalog and the initial external links work without the API.
(() => {
  'use strict';
  const owner = 'bekkii48';
  const host = owner + '.github.io';
  const base = 'https://' + host + '/';
  const cacheKey = 'test-sites:repositories:1';
  const interval = 15 * 60 * 1000;
  const nav = document.querySelector('nav.grid');
  const panel = document.querySelector('.sync');
  const status = panel.querySelector('span');
  const button = panel.querySelector('button');
  const original = [...nav.querySelectorAll('[data-repo]')].map(section => ({
    section, name: section.dataset.repo, buttons: [...section.querySelectorAll('a')]
  }));
  const validName = name => /^[a-z0-9_.-]+$/i.test(name) && !['.', '..', 'test-sites'].includes(name);
  const validPath = path => typeof path === 'string' && /\.html?$/i.test(path) &&
    path.split('/').every(part => part && !part.startsWith('.'));
  const root = name => name === host ? base : base + name + '/';
  const encode = path => path.split('/').map(encodeURIComponent).join('/');
  const pageUrl = (name, path) => root(name) + encode(path.replace(/(^|\/)index\.html$/, '$1'));
  const fallback = Object.create(null);
  for (const {name, buttons} of original) {
    const source = fallback[name] ||= {paths: []};
    for (const a of buttons) {
      const path = new URL(a.href).pathname.slice(new URL(root(name)).pathname.length);
      source.paths.push(path || 'index.html');
    }
  }

  function render(sources) {
    nav.querySelectorAll('[data-generated]').forEach(section => section.remove());
    const sections = new Map();
    const urls = new Set([...nav.querySelectorAll('section:not([data-repo]) a')].map(a => a.href));
    for (const {section, name, buttons} of original) {
      if (section.hasAttribute('data-default')) sections.set(name, section);
      const target = section.querySelector('.row') || section;
      target.querySelectorAll('a').forEach(a => a.remove());
      const available = new Set((sources[name]?.paths || []).map(p => pageUrl(name, p)));
      for (const a of buttons) {
        const canonical = a.href.split('?')[0];
        if (available.has(canonical) && !urls.has(canonical)) {
          target.append(a);
          urls.add(canonical);
        }
      }
    }
    for (const [name, source] of Object.entries(sources)) {
      if (!validName(name)) continue;
      let section = sections.get(name);
      for (const path of source.paths) {
        if (!validPath(path)) continue;
        const href = pageUrl(name, path);
        if (urls.has(href)) continue;
        if (!section) {
          section = document.createElement('section');
          section.dataset.generated = '';
          section.dataset.repo = name;
          const title = document.createElement('h2');
          title.textContent = name;
          section.append(title);
          nav.append(section);
        }
        const link = document.createElement('a');
        link.href = href;
        link.title = path;
        link.textContent = path === 'index.html' ? 'Главная' : path.replace(/\.html?$/i, '').replace(/\/index$/, '/');
        section.append(link);
        urls.add(href);
      }
    }
    filterPages();
  }

  async function request(url, method = 'GET') {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {method, signal: controller.signal, credentials: 'omit', cache: 'no-cache'});
      if (response.status === 404 && method === 'HEAD') return false;
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return method === 'HEAD' ? true : await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }
  const api = path => request('https://api.github.com/' + path);
  async function repositories() {
    const result = [];
    for (let page = 1; ; page++) {
      const batch = await api('users/' + owner + '/repos?type=owner&per_page=100&page=' + page);
      if (!Array.isArray(batch)) throw new Error('Invalid repository list');
      result.push(...batch.filter(r => r.has_pages && !r.private && validName(r.name)));
      if (batch.length < 100) return result;
    }
  }

  async function scan(repo, previous, force) {
    const name = repo.name;
    if (!force && previous?.revision && previous.revision === repo.pushed_at &&
        Date.now() - previous.scanned < 86400000) return previous;
    const prefix = 'repos/' + owner + '/' + name + '/';
    const branches = await api(prefix + 'branches?per_page=100');
    const refs = new Set([repo.default_branch]);
    if (branches.some(b => b.name === 'gh-pages')) refs.add('gh-pages');
    const candidates = new Set();
    for (const ref of refs) {
      const tree = await api(prefix + 'git/trees/' + encodeURIComponent(ref) + '?recursive=1');
      if (tree.truncated) throw new Error('Incomplete file list');
      for (const file of tree.tree) {
        if (file.type !== 'blob' || !validPath(file.path)) continue;
        candidates.add(file.path);
        if (file.path.startsWith('docs/')) candidates.add(file.path.slice(5));
      }
    }
    const paths = [];
    // Only link files actually served by Pages, never a private or source-only URL.
    const queue = [...candidates];
    async function check() {
      while (queue.length) {
        const path = queue.shift();
        if (await request(pageUrl(name, path), 'HEAD')) paths.push(path);
      }
    }
    await Promise.all([check(), check(), check()]);
    // A push may precede the Pages deployment. Recheck recent commits next time.
    const stable = Date.now() - Date.parse(repo.pushed_at) > interval;
    return {paths: paths.sort(), scanned: Date.now(), revision: stable ? repo.pushed_at : null};
  }

  let sources = fallback;
  let checked = 0;
  try {
    const saved = JSON.parse(localStorage.getItem(cacheKey));
    if (saved && Object.entries(saved.sources).every(([name, value]) =>
      validName(name) && Array.isArray(value.paths) && value.paths.every(validPath))) {
      sources = saved.sources;
      checked = saved.checked;
      render(sources);
    }
  } catch { /* Storage is optional. */ }

  function showTime() {
    const time = new Date(checked).toLocaleTimeString('ru', {hour:'2-digit', minute:'2-digit'});
    status.textContent = 'Другие репозитории · проверено в ' + time;
  }
  async function refresh(force = false) {
    if (button.disabled || document.hidden) return;
    if (!force && Date.now() - checked < interval) return;
    button.disabled = true;
    status.textContent = 'Проверяем другие репозитории…';
    try {
      const repos = await repositories();
      const next = Object.create(null);
      let partial = false;
      for (const repo of repos) {
        const previous = sources[repo.name];
        try {
          next[repo.name] = await scan(repo, previous, force);
        } catch {
          partial = true;
          if (previous) next[repo.name] = previous;
        }
      }
      sources = next;
      render(sources);
      checked = Date.now();
      if (partial) {
        status.textContent = 'Часть сайтов не обновилась. Сохранены предыдущие ссылки.';
      } else {
        showTime();
        try { localStorage.setItem(cacheKey, JSON.stringify({checked, sources})); } catch {}
      }
    } catch {
      checked = Date.now();
      status.textContent = 'GitHub недоступен. Показаны сохранённые ссылки.';
    } finally {
      button.disabled = false;
    }
  }
  panel.hidden = false;
  if (checked) showTime();
  button.addEventListener('click', () => refresh(true));
  document.addEventListener('visibilitychange', () => refresh());
  window.addEventListener('pageshow', () => refresh());
  setInterval(() => refresh(), 60000);
  refresh();
})();
