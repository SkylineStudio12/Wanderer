// Persistence: GitHub Contents API (when a token is configured), the static
// files served by GitHub Pages (read-only fallback), and local drafts.

const SKEY = 'hoinar:settings';
const DKEY = (id) => `hoinar:draft:${id}`;

function lsGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }

function inferRepo() {
  const host = location.hostname;
  if (host.endsWith('.github.io')) {
    const first = location.pathname.split('/').filter(Boolean)[0];
    return { owner: host.split('.')[0], repo: first || host };
  }
  return {};
}

const RENAMED = { 'wanderlog-2.0': 'Wanderer' }; // old repository names and their current ones

export function getSettings() {
  const s = lsGet(SKEY) || {};
  const inf = inferRepo();
  // On GitHub Pages the address says which repository the app belongs to, so it wins over a saved
  // name (this keeps saving working after the repository is renamed).
  let repo = inf.repo || s.repo || '';
  repo = RENAMED[repo.toLowerCase()] || repo;
  return {
    owner: inf.owner || s.owner || '',
    repo,
    branch: s.branch || 'main',
    token: s.token || '',
    autosave: s.autosave ?? true,
  };
}
export function saveSettings(s) { lsSet(SKEY, s); }
export function hasRemote() { const s = getSettings(); return !!(s.token && s.owner && s.repo); }

function b64enc(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64dec(b) {
  const bin = atob(b.replace(/\n/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

async function api(path, opts = {}) {
  const s = getSettings();
  return fetch(`https://api.github.com/repos/${s.owner}/${s.repo}${path}`, {
    ...opts,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${s.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
}

async function errorOf(r) {
  const j = await r.json().catch(() => ({}));
  return new Error(`GitHub ${r.status}${j.message ? `: ${j.message}` : ''}`);
}

export async function readRemote(path) {
  const s = getSettings();
  const r = await api(`/contents/${path}?ref=${encodeURIComponent(s.branch)}`);
  if (r.status === 404) return null;
  if (!r.ok) throw await errorOf(r);
  const j = await r.json();
  if (j.content) return { text: b64dec(j.content), sha: j.sha };
  // Files over 1 MB come without inline content.
  const b = await api(`/git/blobs/${j.sha}`);
  if (!b.ok) throw await errorOf(b);
  return { text: b64dec((await b.json()).content), sha: j.sha };
}

export async function writeRemote(path, text, sha, message) {
  const s = getSettings();
  const r = await api(`/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: b64enc(text), branch: s.branch, ...(sha ? { sha } : {}) }),
  });
  if (r.status === 409 || r.status === 422) {
    const e = await errorOf(r);
    e.conflict = true;
    throw e;
  }
  if (!r.ok) throw await errorOf(r);
  return (await r.json()).content.sha;
}

export async function deleteRemote(path, sha, message) {
  const s = getSettings();
  const r = await api(`/contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message, sha, branch: s.branch }) });
  if (!r.ok && r.status !== 404) throw await errorOf(r);
}

export async function testConnection() {
  const r = await api('');
  if (!r.ok) throw await errorOf(r);
  const j = await r.json();
  if (!j.permissions?.push) throw new Error('The token cannot write to this repository.');
  return j;
}

export async function readStatic(path) {
  const r = await fetch(`${path}?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) return null;
  return { text: await r.text(), sha: null };
}

export const read = (path) => (hasRemote() ? readRemote(path) : readStatic(path));

// ---- Local drafts: { trip, baseSha, dirty, ts } ----
export const getDraft = (id) => lsGet(DKEY(id));
export const setDraft = (id, d) => lsSet(DKEY(id), { ...d, ts: Date.now() });
export const clearDraft = (id) => { try { localStorage.removeItem(DKEY(id)); } catch { /* ignore */ } };
export function listDrafts() {
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith('hoinar:draft:')) { const d = lsGet(k); if (d?.trip) out.push(d); }
    }
  } catch { /* ignore */ }
  return out;
}

// Upload a binary file (base64) to the repository, replacing it if it exists.
export async function writeRemoteFile(path, base64, message) {
  const s = getSettings();
  const cur = await api(`/contents/${path}?ref=${encodeURIComponent(s.branch)}`);
  const sha = cur.ok ? (await cur.json()).sha : undefined;
  const r = await api(`/contents/${path}`, {
    method: 'PUT',
    body: JSON.stringify({ message, content: base64, branch: s.branch, ...(sha ? { sha } : {}) }),
  });
  if (!r.ok) throw await errorOf(r);
}
