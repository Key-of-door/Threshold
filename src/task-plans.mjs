import { randomUUID } from 'node:crypto';

const problem = (status, message) => Object.assign(new Error(message), { status });
export const optionLetter = index => String.fromCharCode(65 + index);

function validateText(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw problem(400, 'Invalid '+label);
  return value.trim();
}

export function taskPlans(db, editableTask) {
  const findPending = db.prepare("SELECT * FROM task_plans WHERE task_id=? AND status='proposed'");
  const findCurrent = db.prepare("SELECT * FROM task_plans WHERE task_id=? AND status IN ('active','needs_review')");
  function record(row) {
    if (!row) return null;
    const base = { id: row.id, status: row.status, taskRevision: row.task_revision, proposedByRunId: row.run_id, proposedAt: row.created_at };
    const options = JSON.parse(row.options_json);
    if (row.choice === null) return { ...base, options };
    return { ...base, ...options[row.choice], choice: optionLetter(row.choice), note: row.note, selectedBy: 'operator', selectedAt: row.selected_at };
  }
  function write(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return {
    current: taskId => record(findCurrent.get(taskId)),
    pendingId: taskId => db.prepare("SELECT id FROM task_plans WHERE task_id=? AND status='proposed'").get(taskId)?.id ?? null,
    review: taskId => ({ current: record(findCurrent.get(taskId)), proposal: record(findPending.get(taskId)) }),
    propose(taskId, runId, { taskRevision, options, expectedPlanId = null, replaceProposalId = null }) {
      if (!Array.isArray(options) || options.length < 2 || options.length > 4) throw problem(400, 'Propose two to four alternatives.');
      const proposals = options.map(option => {
        if (!Array.isArray(option?.steps) || !option.steps.length || option.steps.length > 8) throw problem(400, 'Each option needs one to eight steps.');
        return { title: validateText(option.title, 160, 'option title'), steps: option.steps.map(step => validateText(step, 400, 'plan step')) };
      });
      const encoded = JSON.stringify(proposals);
      return write(() => {
        if (editableTask(taskId).revision !== taskRevision) throw problem(409, 'Task instructions changed. Propose against the current revision in a new turn.');
        if ((findCurrent.get(taskId)?.id ?? null) !== expectedPlanId) throw problem(409, 'The selected plan changed. Review the current plan in a new turn.');
        const pending = findPending.get(taskId);
        if (pending?.run_id === runId && pending.options_json === encoded) return record(pending);
        if ((pending?.id ?? null) !== replaceProposalId) throw problem(409, 'The pending proposal changed. Review /plan before replacing it.');
        if (pending) db.prepare("UPDATE task_plans SET status='superseded' WHERE id=?").run(pending.id);
        db.prepare(`INSERT INTO task_plans(id,task_id,task_revision,run_id,status,options_json,created_at)
          VALUES (?,?,?,?,'proposed',?,?)`).run(randomUUID(), taskId, taskRevision, runId, encoded, new Date().toISOString());
        return record(findPending.get(taskId));
      });
    },
    choose(taskId, { proposalId, choice, note = '' }) {
      if (typeof proposalId !== 'string' || typeof choice !== 'string' || !/^[A-D]$/.test(choice) ||
        typeof note !== 'string' || note.length > 2000) throw problem(400, 'Choose a proposal option A-D and an optional note up to 2000 characters.');
      note = note.trim();
      return write(() => {
        const task = editableTask(taskId);
        const current = record(findCurrent.get(taskId));
        if (current?.id === proposalId && current.status === 'active' && current.choice === choice && current.note === note) return current;
        const pending = findPending.get(taskId);
        if (pending?.id !== proposalId || pending.task_revision !== task.revision) throw problem(409, 'This proposal is no longer available for selection. Reopen /plan.');
        const index = choice.charCodeAt(0) - 65;
        if (!JSON.parse(pending.options_json)[index]) throw problem(400, 'No such option in this proposal.');
        if (current) db.prepare("UPDATE task_plans SET status='superseded' WHERE id=?").run(current.id);
        db.prepare("UPDATE task_plans SET status='active', choice=?, note=?, selected_at=? WHERE id=?")
          .run(index, note, new Date().toISOString(), pending.id);
        return record(findCurrent.get(taskId));
      });
    },
  };
}
