import { basename } from 'node:path';
import { action as A, actionRow as R, item, section, heading, tabs, textBlock as T, bar, fields } from './tui-components.mjs';
import { preview } from './cli-format.mjs';
import { active, failed, held, groupsFor, taskRuns, matchRank } from './tui-observations.mjs';

const short = id => id?.slice(0, 8) ?? '?';
const zone = (name, ...blocks) => blocks.filter(Boolean).map(b => ({ ...b, zone: name }));
const groupTitles = ['Attention', 'Working', 'Other', 'Done'];
const time = iso => iso ? new Date(iso).toTimeString().slice(0, 8) : '-';

function stateOf(r, phases) {
  if (!r) return ['No Run', 'dim'];
  if (r.status === 'unknown') return [held(r) ? '? unknown / held' : '? unknown / released', 'warn'];
  if (failed(r)) return ['! ' + r.status + ' / error', 'error'];
  const phase = phases?.[r.id];
  if (active(r) && phase) return [phase, phase === 'waiting for input' ? 'warn' : 'accent'];
  return [r.status, active(r) ? 'accent' : 'dim'];
}

export function boardRows(b, filter = 'All', query = '') {
  const rows = b.tasks.map(task => {
    const runs = taskRuns(task);
    const groups = groupsFor(task, b.interactions);
    const rank = matchRank(query, task.title, task.id, ...runs.flatMap(r => [r.id, r.workspace_path]));
    const run = runs.find(r => query && matchRank(query, r.id, r.workspace_path) === rank)
      ?? runs.find(r => r.status === 'unknown' && held(r))
      ?? runs.find(r => active(r) && b.interactions?.[r.id] === 'waiting for input')
      ?? runs.find(active) ?? task.latestRun;
    return { task, run, runs, groups, rank };
  }).filter(row => Number.isFinite(row.rank));
  const counts = Object.fromEntries(['All', ...groupTitles].map(name =>
    [name, rows.filter(r => name === 'All' || (name === 'Other' ? r.groups[0] === name : r.groups.includes(name))).length]));
  const visible = rows.filter(r => filter === 'All' || (filter === 'Other' ? r.groups[0] === filter : r.groups.includes(filter)));
  visible.sort((a, b) => (query ? a.rank - b.rank : 0) || groupTitles.indexOf(a.groups[0]) - groupTitles.indexOf(b.groups[0]));
  return { counts, visible };
}

export function compactBlocks(app) {
  const b = app.board, { query, filter } = app.boardView, width = app.terminal.columns, dot = app.dot;
  const { counts, visible } = boardRows(b, filter, query);
  const occupied = b.tasks.reduce((n,t) => n + (t.unsettledRuns?.length ?? 0), 0);
  const blocks = zone('top',
    heading('Project Board', { right: `${b.tasks.length} Tasks${dot}${occupied} held${dot}${b.resources.started} historical starts in home` }),
    b.project.archived_at && T('Archived / history retained', 'warn'),
    tabs(Object.keys(counts).map(name => A('filter:'+name, name+' '+counts[name], () => app.changeFilter(name))), 'filter:'+filter),
    R(A('filter', query ? 'Filter / '+query : '/ Filter', () => app.startFind('filter')),
      A('density', 'V Expand', () => app.toggleDensity()),
      A('create-task', 'New Task', () => app.createTask(), Boolean(b.project.archived_at)),
      A('archive', b.project.archived_at ? 'Restore Project' : 'Archive Project', () => app.archiveProject())));
  let prev;
  for (const row of visible) {
    const { task, run, runs, groups } = row;
    if (!query && groups[0] !== prev && filter === 'All') {
      prev = groups[0];
      blocks.push(section(prev, String(visible.filter(r => r.groups[0] === prev).length)));
    }
    const [state, tone] = stateOf(run, b.interactions);
    const extra = runs.filter(r => r !== run && held(r));
    const detail = [task.pendingPlanId ? 'plan ready' : (task.planStatus ?? task.plan?.status) === 'needs_review' ? 'review plan' : '',
      state, width >= 58 && run && short(run.id), width >= 90 && run && time(run.ended_at ?? run.started_at)].filter(Boolean).join(dot);
    blocks.push(item('task:'+task.id, task.title, () => app.openTask(task.id), {
      compact: true, tone: groups[0] === 'Done' ? 'dim' : 'strong', right: { text: detail, tone }
    }));
    for (const r of extra) {
      const [state, tone] = stateOf(r, b.interactions);
      blocks.push(item('run:'+r.id, short(r.id)+'  '+(r.workspace_path ?? ''), () => app.openRun(r.id),
        { compact: true, indent: 3, tone: 'dim', right: { text: state, tone } }));
    }
  }
  if (!visible.length) blocks.push(T(b.tasks.length ? 'No matching Tasks.' : 'Create the first Task to start a Run.', 'dim'),
    b.tasks.length ? R(A('clear', 'Show all Tasks', () => app.changeFilter('All', ''))) :
      R(A('first', 'Create Task', () => app.createTask(), Boolean(b.project.archived_at))));
  const selected = app.restoreSelection ?? app.doc.selected;
  const current = visible.find(row => selected === 'task:'+row.task.id || row.runs.some(r => selected === 'run:'+r.id)) ?? visible[0];
  app.boardTarget = null;
  if (current) {
    const { task, runs } = current, run = runs.find(r => selected === 'run:'+r.id) ?? current.run;
    app.boardTarget = { task, run };
    const checkpoint = app.checkpoints.get(task.checkpointId);
    const cp = task.checkpoint?.summary ?? (task.checkpointId ? checkpoint ?? 'Loading checkpoint...' : 'No checkpoint saved.');
    const info = [task.status, 'v'+(task.revision ?? 1), 'Inbox '+task.messageInbox.count].join(dot);
    blocks.push(...zone('bottom', bar([{ text: task.title, tone: 'strong' }, { text: info, tone: 'dim' }],
      run ? [A('jump', 'R Open Run '+short(run.id), () => app.jumpRun(run.id))] : []),
      T(preview(cp, width, app.options.ascii), 'dim')));
  }
  return blocks;
}

export function collaborationBlocks(app, compact = false) {
  const view = app.team, parent = app.run.started_by_run_id, width = app.terminal.columns;
  const children = view?.children ?? [], blocks = [];
  if (parent) blocks.push(R(A('parent', 'Open parent Run '+short(parent), () => app.jumpRun(parent))));
  if (!view || view.error) {
    if (!compact || view?.error) blocks.push(T(view?.error ?? 'Reading collaboration...', 'warn'));
    return blocks;
  }
  if (compact && !children.length) return blocks;
  const sorted = [...children].sort((a,b) => Number(held(b)) - Number(held(a)));
  const shown = compact ? sorted.slice(0, 3) : sorted;
  const exits = children.filter(c => c.status === 'ended').length;
  const page = children.length === view.total ? '' : ' on page';
  blocks.push(section('Direct children', `${exits}/${children.length} exited${page}${view.partial ? ' / partial' : ''}`));
  if (!compact && view.partial) blocks.push(T(width < 80 ? 'Partial view / recent records only' :
    'Partial view / Board and recent activity only. Some records may be missing.', 'warn'));
  if (!children.length) blocks.push(T('No direct children observed.', 'dim'));
  const columns = (a,b,c,d) => [a.padEnd(12), b.padEnd(12), c.padEnd(11), d.padEnd(9)].join(' ');
  if (shown.length && width >= 80) blocks.push(bar([{ text: '  Task / Run', tone: 'dim' }],
    [{ text: columns('To parent', 'Checkpoint', 'Exit', 'Workspace'), tone: 'dim' }]));
  const events = [];
  for (const r of shown) {
    const name = r.title+' / '+short(r.id);
    const msg = r.messageId ? '#'+r.messageId : '-';
    const cp = r.checkpointId && !r.checkpointTime ? 'saved' : time(r.checkpointTime);
    const exit = r.status === 'unknown' ? 'unknown' : r.status === 'ended' ? (failed(r) ? '! ' : '')+time(r.ended_at) : r.status;
    const workspace = held(r) ? 'held' : 'released';
    const right = width >= 80 ? columns(msg, cp, exit, workspace) : width < 60 ? workspace : `${exit} / ${workspace}`;
    const label = preview(r.title, Math.max(8, width - (width >= 80 ? 66 : width < 60 ? 26 : 38)), app.options.ascii)+' / '+short(r.id);
    blocks.push(item('child:'+r.id, label, () => app.jumpRun(r.id), { compact: true,
      right: { text: right, tone: failed(r) ? 'error' : held(r) ? 'warn' : 'dim' },
      lines: width >= 80 ? [] : [width < 60 ? `${msg}  cp ${cp}  exit ${exit}` : `To parent ${msg} / checkpoint ${cp}`] }));
    if (r.messageTime) events.push([r.messageTime, `${name} sent ${msg} to this Run / delivery ${r.delivery ?? 'unknown'}`, r.messageText]);
    if (r.checkpointTime) events.push([r.checkpointTime, `${name} saved checkpoint ${short(r.checkpointId)}`, r.checkpointText]);
    if (r.ended_at && r.status === 'ended') events.push([r.ended_at, `${name} exited / ${basename(r.workspace_path ?? '')} released`]);
  }
  if (compact) {
    blocks.push(R(A('see-team', 'Collaboration / '+view.total+(view.partial ? ' observed' : '')+'  '+app.glyphs.start, () => app.runTab('collaboration'))));
    return blocks;
  }
  const highlighted = shown.find(r => 'child:'+r.id === (app.restoreSelection ?? app.doc.selected)) ?? shown[0];
  if (highlighted) {
    const r = highlighted;
    const info = [short(r.id), 'Task '+r.assessment, r.delivery && 'Delivery '+r.delivery,
      r.status === 'ended' && r.exit_code != null && 'Exit code '+r.exit_code, failed(r) && 'Run error', r.workspace_path];
    blocks.push(T(preview(info.filter(Boolean).join(app.dot), width, app.options.ascii), 'dim'));
  }
  if (view.nextBefore || app.teamPages.length) blocks.push(R(
    A('newer', 'Newer', () => app.teamPage(false), !app.teamPages.length),
    A('older', 'Older', () => app.teamPage(true), !view.nextBefore)));
  if (events.length) {
    blocks.push(T(''), section('Handoff timeline', 'latest evidence per child / local time'));
    for (const [at, label, excerpt] of events.sort((a,b) => b[0].localeCompare(a[0]))) {
      blocks.push(fields([[new Date(at).toLocaleDateString('en-CA')+' '+time(at), label, 'accent']], { labelWidth: 19 }));
      if (excerpt) blocks.push(T(preview(excerpt, width - 5, app.options.ascii), 'dim', { indent: 4 }));
    }
  }
  blocks.push(T(''), T('A directed message does not establish review. Checkpoints are agent summaries. Exit leaves the Task assessment unchanged.', 'dim'));
  return blocks;
}
