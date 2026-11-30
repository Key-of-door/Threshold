import { realpathSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { loadMcpSelection, mcpSummary } from './mcp-config.mjs';

// Local files only. Pi owns parsing/loading; this is just a Run's selection.
export function selectCapabilities(skills = [], extensions = [], mcp = []) {
  const files = (paths, kind) => {
    if (!Array.isArray(paths) || paths.length > 16) throw new Error(`Invalid ${kind} list`);
    return paths.map(path => {
      if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`${kind} requires an absolute local path`);
      if (kind === 'skill' && statSync(path).isDirectory()) path = join(path, 'SKILL.md');
      path = realpathSync(path);
      if (!statSync(path).isFile()) throw new Error(`${kind} must name a file`);
      if (kind === 'MCP' && statSync(path).size > 128 * 1024) throw new Error('MCP configuration exceeds 128 KiB');
      return { path, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
    }).filter((file, i, all) => all.findIndex(other => other.path === file.path) === i);
  };
  const selected = { skills: files(skills, 'skill'), extensions: files(extensions, 'extension'), mcp: files(mcp, 'MCP') };
  const loaded = loadMcpSelection(selected.mcp);
  for (const file of selected.mcp) file.servers = loaded.servers.filter(entry => entry.source === file.path).map(mcpSummary);
  return selected;
}

export function changeCapability(current, action, kind, path) {
  if (!['attach', 'detach'].includes(action) || !['skill','mcp'].includes(kind) || typeof path !== 'string' || !isAbsolute(path))
    throw new Error('Choose attach/detach, skill/mcp and an absolute local path');
  const key = kind === 'skill' ? 'skills' : 'mcp';
  const files = current[key] ?? [];
  if (action === 'detach') {
    const paths = [resolve(path)];
    if (kind === 'skill') paths.push(join(path, 'SKILL.md'));
    const candidates = paths.map(p => {
      try { return realpathSync(p); } catch { return p; } // The recorded file may have been removed.
    });
    const existing = files.find(f => candidates.some(p => relative(f.path, p) === ''));
    return { selection: { ...current, [key]: files.filter(f => f !== existing) }, file: existing, changed: Boolean(existing) };
  }
  const file = (kind === 'skill' ? selectCapabilities([path]).skills : selectCapabilities([], [], [path]).mcp)[0];
  const existing = files.find(f => relative(f.path, file.path) === '');
  if (existing && existing.sha256 !== file.sha256) throw new Error('The selected file changed; detach it before attaching the new contents');
  if (existing) return { selection: current, file, changed: false };
  if (files.length >= 16) throw new Error('At most 16 files of each kind per Run');
  const selection = { ...current, [key]: [...files, file] };
  if (kind === 'mcp') loadMcpSelection(selection.mcp);
  return { selection, file, changed: true };
}
