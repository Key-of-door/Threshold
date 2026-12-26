import { git } from './git.mjs';

function head(cwd) {
  try { return git(cwd, 'rev-parse', '--verify', 'HEAD^{commit}'); }
  catch { return null; }
}

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;

// Evidence of observations only. Do not serialize prompts, provider errors,
// tool payloads, workspace contents or compaction summaries.
export function evidenceRecorder(repo) {
  const startHead = head(repo);
  let lastTurn = null, modelErrors = 0, settled = 0, context = null;
  return {
    observe(event) {
      if (event.type === 'agent_start') lastTurn = 'started';
      if (event.type === 'message_end') {
        const reason = event.message?.stopReason;
        if (reason === 'error') modelErrors++;
        if (['error','aborted','length','stop','toolUse'].includes(reason)) lastTurn = reason;
      }
      if (event.type === 'agent_settled') {
        settled++;
        if (event.aborted) lastTurn = 'aborted';
        else if (lastTurn === 'started') lastTurn = 'settled';
      }
      if (event.type === 'threshold_context') {
        const tokens = count(event.tokens), window = count(event.contextWindow);
        const compacted = event.phase === 'session_compact';
        context = { tokens, contextWindow: window, percent: tokens !== null && window ? Math.round(1000*tokens/window)/10 : null,
          turnsSinceCompaction: compacted ? 0 : (context?.turnsSinceCompaction ?? 0) + Number(event.phase === 'turn_end'),
          compactions: (context?.compactions ?? 0) + Number(compacted),
          lastCompaction: compacted ? 'completed' : event.phase === 'session_compact_failed' ? 'failed' : context?.lastCompaction ?? null,
          observedAt: new Date().toISOString() };
      }
    },
    snapshot(toolCalls, ending = false) {
      return { startHead, endHead: ending ? head(repo) : null, modelErrors, lastTurn, settled, toolCalls, context };
    },
  };
}

export function peerStatus(store, run, job) {
  if (job?.turns) return job.turns.status();
  const wakeOnPeer = Boolean(run.execution?.wakeOnPeer);
  return { wakeOnPeer, limit: wakeOnPeer ? run.execution.peerWakeLimit ?? 3 : 0,
    remainingWakes: wakeOnPeer ? null : 0, eligible: false, blockedReason: wakeOnPeer ? 'run_unavailable' : 'disabled',
    ...store.deliveryCounts(run.id) };
}

export function runSignals(store, run, job) {
  const executionEvidence = store.evidence(run.id);
  if (job?.active) executionEvidence.summary = job.recorder.snapshot(job.observation.toolCalls);
  return { peerWake: peerStatus(store, run, job), executionEvidence };
}
