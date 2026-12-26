import { optionLetter } from './task-plans.mjs';

export const capabilityCommandUsage = '/cap attach|detach skill|mcp ABSOLUTE_PATH';
export const runCommandUsage = `/task  |  /plan  |  /goal [status]  |  /pause  |  /stop  |  /fresh  |  ${capabilityCommandUsage}`;

export function parseGoalCommand(text) {
  const line = text.trim();
  if (!/^\/(?:goal|pause|stop)(?:\s|$)/.test(line)) return null;
  if (line === '/goal') return 'start';
  if (line === '/goal status') return 'status';
  if (line === '/pause') return 'pause';
  if (line === '/stop') return 'stop';
  throw new Error('Use /goal, /goal status, /pause or /stop.');
}

export function planRequest(proposal) {
  return { requireIdle: true, message: 'Review the current Task and propose alternative approaches using propose_task_plan. '
    + 'Give each option concrete steps, publish the options, then summarize them and wait for the operator to choose. '
    + 'Only propose in this turn; leave implementation for later.'
    + (proposal ? ' Replace the reviewed pending proposal using replaceProposalId '+proposal.id+'.' : '') };
}

export function planChoice(text, reviewedProposalId) {
  const match = /^\/plan choose\s+([A-D])(?:\s+(.+))?$/i.exec(text);
  if (!match || !reviewedProposalId) throw new Error('Review /plan first, then use /plan choose LETTER [note].');
  return { proposalId: reviewedProposalId, choice: match[1].toUpperCase(), note: match[2] ?? '' };
}

export function describeCurrentPlan(plan) {
  if (!plan) return 'No selected plan.';
  return [`${plan.status === 'needs_review' ? 'Needs review' : 'Active'} / instructions v${plan.taskRevision} / ${plan.title}`,
    ...plan.steps.map((step, i) => `${i+1}. ${step}`), ...(plan.note ? ['Operator note: '+plan.note] : [])].join('\n');
}

export function planPreview({ plan, pendingPlanId }) {
  return [plan && `${plan.status === 'needs_review' ? 'Needs review' : 'Active'} / ${plan.title}`, pendingPlanId && 'options ready'].filter(Boolean).join(' / ');
}

export function describePlanReview({ current, proposal }) {
  const lines = [describeCurrentPlan(current)];
  if (proposal) {
    lines.push('', `Proposal ${proposal.id} / Run ${proposal.proposedByRunId} / instructions v${proposal.taskRevision}`);
    proposal.options.forEach((option, i) => lines.push(`${optionLetter(i)}. ${option.title}`, ...option.steps.map((step, n) => `   ${n+1}. ${step}`)));
  }
  return lines.join('\n');
}

export function describeFresh(draft) {
  const paths = files => files.map(file => file.path).join('\n  ') || '(none)';
  return [`Previous Run: ${draft.previousRunId}`, `Task: ${draft.taskTitle} / ${draft.taskId} / v${draft.revision}`,
    `Model: ${draft.provider}/${draft.model}  Settings: ${JSON.stringify(draft.modelSettings)}`,
    `Workspace: ${draft.workspacePath}`, `Wake on peer: ${draft.wakeOnPeer ? 'on / limit '+(draft.peerWakeLimit ?? 3) : 'off'}`,
    ...Object.entries(draft.capabilities).map(([kind, files]) => `${kind}: ${paths(files)}`),
    'The idle Run will end. Its replacement starts a new session in this worktree using the current Task instructions and no Run-specific objective.'].join('\n');
}

// CLI chat passes unrecognized text through. The dedicated TUI command editor rejects it.
export function parseCapabilityCommand(text) {
  const line = text.trim();
  if (!/^\/cap(?:\s|$)/.test(line)) return null;
  if (/[\r\n]/.test(line)) throw new Error('Enter one Run command per submission.');
  const match = /^\/cap\s+(attach|detach)\s+(skill|mcp)\s+(.+)$/.exec(line);
  if (!match) throw new Error(`Usage: ${capabilityCommandUsage}`);
  const path = match[3].replace(/^(["'])(.*)\1$/, '$2');
  return { action: match[1], kind: match[2], path };
}
