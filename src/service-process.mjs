import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export function readServiceInfo(home) {
  try { return JSON.parse(readFileSync(join(home, 'server.json'), 'utf8')); }
  catch { return undefined; }
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}
// Only probe the exceptional path. A healthy service never starts PowerShell.
async function reusedOwner(home, pid) {
  if (process.platform !== 'win32') return;
  try {
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = fileURLToPath(new URL('./windows-pid-reuse.ps1', import.meta.url));
    const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-File', script,
      '-ServiceHome', resolve(home), '-RecordedPid', String(pid)], { windowsHide: true, timeout: 4000 });
    const stamp = stdout.trim();
    if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(stamp)) return stamp;
  } catch { /* Restricted shell, missing process metadata or timeout: stay unconfirmed. */ }
}
export async function serviceState(home) {
  const info = readServiceInfo(home);
  let lock;
  const evidence = () => ({ runtimeMarkers: ['server.lock', 'server.json'].map(name => join(home, name)),
    recordedProcesses: [...new Set([lock?.pid, info?.pid].filter(pid => Number.isInteger(pid) && pid > 0))].map(pid => ({ pid, exists: alive(pid) })) });
  try { lock = JSON.parse(readFileSync(join(home, 'server.lock'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') return { state: 'unconfirmed', home, ...evidence() }; }
  if (info && lock && lock.pid !== info.pid) return { state: 'unconfirmed', home, ...evidence() };
  if (info && alive(info.pid)) {
    try {
      const response = await fetch(new URL('/status', info.url), { signal: AbortSignal.timeout(1500), redirect: 'error' });
      const data = await response.json();
      // A different service can acquire the old port as well as the old PID.
      const instance = response.headers.get('x-threshold-instance');
      if (instance && instance !== `${info.pid}/${lock?.startedAt}`) return { state: 'unconfirmed', home, ...evidence() };
      if (response.ok && Array.isArray(data.projects) && Array.isArray(data.tasks))
        return { state: 'running', home, ...info, serviceVersion: response.headers.get('x-threshold-version') };
    } catch { /* Process may be starting or unresponsive. Do not infer it is dead. */ }
  }
  if (!info && !lock) return { state: 'stopped', home };
  const details = evidence();
  if (!details.recordedProcesses.some(p => p.exists)) return { state: 'stale', home, ...details };
  const [owner] = details.recordedProcesses;
  if (lock?.pid === owner.pid && lock.startedAt) {
    const processStartedAt = await reusedOwner(home, owner.pid);
    if (processStartedAt) {
      Object.assign(owner, { pidReused: true, processStartedAt });
      return { state: 'stale', home, ...details };
    }
  }
  return { state: 'unconfirmed', home, ...details };
}

export async function startBackground(cli, args, home) {
  const previous = await serviceState(home);
  if (previous.state === 'running') return { ...previous, alreadyRunning: true };
  if (previous.state !== 'stopped') throw new Error(previous.state === 'stale'
    ? `Service process has exited, but runtime markers remain in ${home}. Run threshold service status with the same --home for recorded PIDs and marker paths. Check old workers before removing only server.lock/server.json; keep project.sqlite and history. No second service was started.`
    : `Service state is unconfirmed in ${home}. Inspect the existing process before restarting. No second service was started.`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'serve', ...args], { detached: true, windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: process.env });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (child.connected) child.disconnect(); child.unref();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Background startup is unconfirmed. Run threshold service status before retrying.')), 15000);
    child.once('error', () => finish(new Error('Could not launch Node for the background service. Check the installed runtime.')));
    child.once('exit', () => finish(new Error('Background service exited during startup. Run threshold serve to inspect startup.')));
    child.on('message', message => {
      if (message.ready) finish(null, { state: 'running', home, ...message.ready });
      else if (message.error) finish(new Error(message.error));
    });
  });
}
