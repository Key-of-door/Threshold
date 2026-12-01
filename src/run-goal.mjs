import { randomUUID } from 'node:crypto';

const conflict = message => Object.assign(new Error(message), { status: 409 });
export const goalOutcomes = ['continue', 'completed', 'blocked', 'approval_required', 'risk', 'limit_reached', 'wait_for_peer'];
export const goalPrompt = 'Advance the current Task by one useful increment in this Run. Read the current Task, plan and workspace evidence. '
  + 'Before finishing the turn, use report_goal_turn to record the outcome and reason. Continue only with a concrete, useful next step. '
  + 'Pause for satisfied criteria, a blocker, a required decision, risk or an execution limit. An assessment does not grant approval or mark the Task done.';

export function goalLabel(goal, { detail = true } = {}) {
  if (!goal || goal.status === 'off') return 'Goal off';
  const turns = goal.turns === 1 ? '1 turn' : `${goal.turns} turns`;
  return `Goal ${goal.status.replaceAll('_', ' ')} / ${turns} / ${goal.reason.replaceAll('_', ' ')}${detail && goal.note ? ' / '+goal.note : ''}`;
}

export function runGoal(store, run, job) {
  let state = { status: 'off', turns: 0 }, turnId = null, decision;
  const enabled = () => state.status === 'active' || state.status === 'waiting_for_peer';
  function record(status, reason, note, turns = state.turns) {
    state = { status, reason, note, turns };
    store.saveRunGoal(run.id, state);
    job.live.add('notice', { text: goalLabel(state) });
  }
  function pause(reason, note = '') {
    if (!enabled()) return;
    turnId = null; decision = undefined;
    record('paused', reason, note);
  }
  return {
    status: () => state,
    turnId: () => turnId,
    ready: () => state.status === 'active' && !turnId,
    start() {
      if (enabled()) return state;
      if (!job.turns.idle() || job.turns.pending()) throw conflict('Start goal mode on an idle interactive Run with confirmed state.');
      if (store.task(run.task_id).status === 'done') throw conflict('This Task is marked done.');
      record('active', 'operator_enabled', '', 0);
      job.turns.schedule();
      return state;
    },
    pause,
    begin(peer) {
      if (!enabled() || (state.status === 'waiting_for_peer' && !peer)) return;
      turnId = randomUUID(); decision = undefined;
      record('active', peer ? 'peer_wake' : 'goal_turn', '', state.turns + 1);
    },
    report(id, outcome, note, taskRevision) {
      if (!turnId || id !== turnId) throw conflict('This goal turn is no longer active.');
      if (decision && !['continue', 'wait_for_peer'].includes(decision.outcome)) throw conflict('A final outcome has already been recorded for this turn.');
      if (!goalOutcomes.includes(outcome) || typeof note !== 'string' || !note.trim() || note.length > 1000)
        throw Object.assign(new Error('Choose a goal outcome and give a short reason or concrete next step (1–1000 characters).'), { status: 400 });
      if (outcome === 'completed' && (!Number.isSafeInteger(taskRevision) || taskRevision < 1))
        throw Object.assign(new Error('Completion needs the Task revision observed in this turn.'), { status: 400 });
      // Wait for Pi to settle. Operator input, a runtime error or a controlled
      // operation can take precedence even after the model reports completion.
      decision = { outcome, note: note.trim(), taskRevision };
      return { outcome, recorded: true };
    },
    settle(peerAvailable) {
      if (!turnId) return;
      turnId = null;
      const report = decision; decision = undefined;
      if (!report) return pause('no_decision', 'The turn ended without a goal outcome.');
      if (report.outcome === 'wait_for_peer') {
        if (!peerAvailable) return pause('peer_wake_unavailable', report.note);
        record('waiting_for_peer', 'awaiting_addressed_evidence', report.note);
      } else if (report.outcome === 'continue') record('active', 'continue', report.note);
      else if (report.outcome === 'completed' && store.task(run.task_id).revision !== report.taskRevision)
        pause('criteria_changed', `Completion was assessed against Task v${report.taskRevision}. Review the revised criteria.`);
      else pause(report.outcome, report.note);
    },
  };
}
