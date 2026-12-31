import { Type } from 'typebox';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { runSettings, validateModelSettings } from './run-settings.mjs';
import { goalOutcomes, goalPrompt } from './run-goal.mjs';
import { checkBoardResponse } from './board.mjs';

export default function (pi: ExtensionAPI) {
  pi.on('session_start', async (_event, ctx) => {
    const requested = runSettings(JSON.parse(process.env.THRESHOLD_MODEL_SETTINGS ?? '{}'));
    if (!Object.keys(requested).length) return;
    validateModelSettings(ctx.model, requested);
    if (requested.contextWindow !== undefined || requested.maxOutputTokens !== undefined) {
      const model = { ...ctx.model!, ...(requested.contextWindow !== undefined ? { contextWindow: requested.contextWindow } : {}),
        ...(requested.maxOutputTokens !== undefined ? { maxTokens: requested.maxOutputTokens } : {}) };
      if (!await pi.setModel(model)) throw new Error('Pi could not apply Run model settings');
    }
    // setModel may restore Pi defaults. Retain Threshold's existing low default.
    pi.setThinkingLevel(requested.thinking ?? 'low');
  });
  // Pi estimates can be unavailable just after compaction. Send only numbers
  // on its public UI channel. A failed observation must never block a turn.
  function reportContext(event: { type: string }, ctx: ExtensionContext) {
    try {
      const usage = ctx.getContextUsage();
      ctx.ui.setStatus('threshold:context', JSON.stringify({ phase: event.type, tokens: usage?.tokens, contextWindow: usage?.contextWindow }));
    } catch { /* Optional observation. */ }
  }
  pi.on('turn_end', reportContext);
  pi.on('session_compact', reportContext);
  pi.on('session_compact_failed', reportContext);
  async function call(path: string, signal?: AbortSignal, body?: unknown) {
    const url = process.env.THRESHOLD_SERVICE_URL;
    if (!url) throw new Error('Threshold service URL is not configured');
    const endpoint = new URL(path, url);
    const response = await fetch(endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.THRESHOLD_RUN_TOKEN}` },
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])]),
    });
    const data = await response.json();
    // An old daemon may launch the newer extension from the updated package.
    // Keep authorization failures and missing individual records distinct.
    if (response.status === 404 && data.error === 'Agent route not found') {
      const signals = endpoint.pathname === '/agent/run-signals';
      throw new Error(JSON.stringify({ code: 'AGENT_ROUTE_UNAVAILABLE', httpStatus: 404, route: endpoint.pathname,
        retryable: false, message: 'The running service does not expose this route. Its version may differ from the installed CLI.',
        next: signals
          ? 'Check read_task.currentRun.execution.wakeOnPeer for configuration. Missing means unknown. Do not infer disabled wake or poll in a loop.'
          : 'Ask the operator to check threshold service status. Use read_task for the latest checkpoint.' }));
    }
    if (!response.ok) throw new Error(`Threshold technical error HTTP ${response.status}: ${data.error}`);
    if (endpoint.pathname === '/agent/project/board') checkBoardResponse(endpoint.searchParams, data);
    if (endpoint.pathname === '/agent/messages' && body !== undefined) {
      // Known even for older servers. Never fabricate an eligibility or turn observation.
      data.messageStored = true;
      data.recipientWake ??= null;
      if (data.delivery_state === 'pending') data.deliveryMeaning = 'Stored, awaiting dispatch if eligible. No turn or worker exit is established.';
    }
    const inbox = endpoint.pathname === '/agent/messages' && body === undefined ? data
      : endpoint.pathname === '/agent/project/board' && endpoint.searchParams.has('taskId') ? data.messages : undefined;
    if (inbox?.messages?.some((m: { target_run_id?: string }) => m.target_run_id)) {
      inbox.deliveryMeaning = 'pending: stored, awaiting eligible dispatch. unconfirmed: attempted, acknowledgement unknown. accepted: Pi acknowledged the prompt. None proves a model turn, review or exit.';
    }
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], details: data };
  }
  // This hook runs once per new agent prompt, including a peer wake. Tool loops and
  // streaming steering within that prompt keep the same Task instructions.
  type CurrentPlan = { id: string; status: 'active' | 'needs_review'; taskRevision: number; title: string; steps: string[]; note: string };
  let turnTask: { revision: number; instructions: string; plan: CurrentPlan | null; goalTurnId?: string | null } | undefined;
  pi.on('before_agent_start', async () => {
    if (!process.env.THRESHOLD_SERVICE_URL) return;
    const previous = turnTask;
    try {
      turnTask = (await call('/agent/task-instructions')).details;
    } catch {
      turnTask = undefined;
      return { message: { customType: 'threshold-task', display: false, content: 'Task revision unavailable. Call read_task before continuing.' } };
    }
    if (!turnTask) return;
    const updates = [];
    if (turnTask.goalTurnId) updates.push('Goal mode is enabled for this turn. '+goalPrompt);
    else if (previous?.goalTurnId) updates.push('This is an ordinary Run turn. Automatic goal continuation is paused.');
    if (previous?.revision !== turnTask.revision) updates.push(`Threshold Task instructions v${turnTask.revision}${previous ? ' (previously v'+previous.revision+')' : ''}\n${turnTask.instructions}`);
    const plan = turnTask.plan;
    if (plan && (previous?.plan?.id !== plan.id || previous?.plan?.status !== plan.status)) {
      updates.push(`Operator-selected Task plan (${plan.status}, based on instructions v${plan.taskRevision}). Working intent only; controlled operations require their own decisions.`,
        ...(plan.status === 'needs_review' ? ['Recheck this plan against the revised Task before relying on it.'] : []), JSON.stringify(plan));
    }
    if (updates.length) return { message: { customType: 'threshold-task', display: false, content: updates.join('\n') } };
  });
  pi.registerTool({ name: 'read_task', label: 'Read task', description: 'Read this turn’s Task instructions, revision, selected plan, status, Run objective, checkpoint, recent Runs and fresh Git. currentRun.peerWake reports eligibility now. Missing wake fields on older services are unknown. Recheck files and Git. A checkpoint is a summary.',
    parameters: Type.Object({}), execute: async (_id, _params, signal) => {
      const result = await call('/agent/task', signal);
      if (!turnTask) {
        const { revision, instructions } = result.details.task;
        turnTask = { revision, instructions, plan: result.details.plan };
      }
      const { revision, instructions, plan } = turnTask;
      if (result.details.task.revision === revision && result.details.plan?.id === plan?.id && result.details.plan?.status === plan?.status) return result;
      const details = { ...result.details, plan, task: { ...result.details.task, revision, instructions } };
      return { content: [{ type: 'text' as const, text: JSON.stringify(details) }], details };
    } });
  pi.registerTool({ name: 'report_goal_turn', label: 'Report goal turn outcome',
    description: 'Use at the end of an operator-enabled goal turn. Give evidence for completion, a specific useful next step for continue, or why progress needs to pause. wait_for_peer waits for addressed evidence using the Run’s peer-wake policy. Return your reply after reporting.',
    parameters: Type.Object({ outcome: Type.String({ enum: goalOutcomes }), note: Type.String({ minLength: 1, maxLength: 1000 }) }),
    execute: (_id, params, signal) => {
      if (!turnTask?.goalTurnId) throw new Error('This turn is not running in goal mode.');
      return call('/agent/goal/report', signal, { ...params, turnId: turnTask.goalTurnId, taskRevision: turnTask.revision });
    } });
  pi.registerTool({ name: 'propose_task_plan', label: 'Propose Task plan options',
    description: 'Publish two to four alternative plans for this Run’s Task. Give each a title and ordered steps. Only the operator chooses an option. After publishing, return the alternatives for review. To revise a pending proposal, supply its ID.',
    parameters: Type.Object({
      options: Type.Array(Type.Object({ title: Type.String({ minLength: 1, maxLength: 160 }),
        steps: Type.Array(Type.String({ minLength: 1, maxLength: 400 }), { minItems: 1, maxItems: 8 }) }), { minItems: 2, maxItems: 4 }),
      replaceProposalId: Type.Optional(Type.String()),
    }), execute: (_id, params, signal) => {
      if (!turnTask) throw new Error('Read the current Task before proposing a plan.');
      return call('/agent/task/plan', signal, { ...params, taskRevision: turnTask.revision, expectedPlanId: turnTask.plan?.id ?? null });
    } });
  pi.registerTool({ name: 'read_project_board', label: 'Project board', description: 'Use view=compact for scheduling. Filter by full taskIds, or pass a previous compact cursor as since for changed rows. Replace cached rows on reset. Check otherUnsettledRuns for omitted workspaces. Default full Board includes previews. Use taskId alone for detail with paged messages. Verify claims against Git.',
    parameters: Type.Object({ taskId: Type.Optional(Type.String({ minLength: 1 })), after: Type.Optional(Type.Integer({ minimum: 0 })),
      view: Type.Optional(Type.String({ enum: ['full','compact'] })), since: Type.Optional(Type.String()),
      taskIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 200 })) }),
    execute: (_id, { taskId, after, view, since, taskIds }, signal) => {
      const q = new URLSearchParams();
      if (taskId) { q.set('taskId', taskId); q.set('after', String(after ?? 0)); q.set('limit', '20'); }
      if (view) q.set('view', view);
      if (since !== undefined) q.set('since', since);
      for (const id of taskIds ?? []) q.append('taskIds', id);
      return call('/agent/project/board?' + q, signal);
    } });
  pi.registerTool({ name: 'read_run_signals', label: 'Run signals',
    description: 'Read this Run’s automatic wake policy, remaining budget, deliveries, context estimate and execution evidence. eligible is a snapshot. A working Run may become eligible after settling. An unavailable route does not mean wake is disabled.',
    parameters: Type.Object({}), execute: (_id, _params, signal) => call('/agent/run-signals', signal) });
  pi.registerTool({ name: 'read_checkpoints', label: 'Checkpoint history',
    description: 'List newest first, use nextBefore as before for the next page, or supply id alone for full historical summary and Git. Defaults to this Task. Treat summaries as claims.',
    parameters: Type.Object({ id: Type.Optional(Type.String()), taskId: Type.Optional(Type.String()),
      before: Type.Optional(Type.String()), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })) }),
    execute: (_id, params, signal) => {
      const q = new URLSearchParams();
      for (const [key,value] of Object.entries(params)) if (value !== undefined) q.set(key, String(value));
      return call('/agent/checkpoints?' + q, signal);
    } });
  pi.registerTool({ name: 'save_checkpoint', label: 'Save checkpoint', description: 'Append a meaningful work summary with test observations, open issues and next step. Does not complete the Task. If a write response is lost, read_task before retrying.',
    parameters: Type.Object({ summary: Type.String({ minLength: 1, maxLength: 12000 }) }),
    execute: (_id, params, signal) => call('/agent/checkpoints', signal, { summary: params.summary }) });
  pi.registerTool({ name: 'send_message', label: 'Send message', description: 'Leave a concise request, finding or reply in a Task inbox. For a peer, supply its full targetRunId; its Task is inferred. Optionally link a replyToMessageId. An opted-in interactive recipient can wake when idle. For an ordinary note, omit targetRunId and use taskId or your current Task. The inbox is Project-visible; the service binds the sender. No new worker or approval. If the response is lost, read_messages for your Task or read_project_board(taskId) for the target before retrying; another send creates another row.',
    parameters: Type.Object({ body: Type.String({ minLength: 1, maxLength: 6000 }), taskId: Type.Optional(Type.String({ minLength: 1, maxLength: 36 })), targetRunId: Type.Optional(Type.String({ minLength: 36, maxLength: 36 })), replyToMessageId: Type.Optional(Type.Integer({ minimum: 1 })) }),
    execute: (_id, params, signal) => call('/agent/messages', signal, params) });
  pi.registerTool({ name: 'read_messages', label: 'Read messages', description: 'Read this Task inbox by ascending ID without consuming messages. Start at after=0 and continue with nextAfter when hasMore. Directed delivery_state: pending awaits dispatch if eligible, unconfirmed has no confirmed acknowledgement, accepted means Pi acknowledged the prompt. None proves a turn, review or worker exit. Verify peer claims independently.',
    parameters: Type.Object({ after: Type.Optional(Type.Integer({ minimum: 0 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })) }),
    execute: (_id, params, signal) => call(`/agent/messages?after=${params.after ?? 0}&limit=${params.limit ?? 10}`, signal) });
  pi.registerTool({ name: 'update_task_status', label: 'Update task status', description: 'Explicitly record your assessment of the whole Task as done or in_progress, with a brief reason and relevant checks or remaining work. Ordinary collaboration, not Human approval. A Run ending does not do this automatically; reopen a done Task if work remains.',
    parameters: Type.Object({ status: Type.Union([Type.Literal('in_progress'), Type.Literal('done')]), note: Type.String({ minLength: 1, maxLength: 3000 }) }),
    execute: (_id, params, signal) => call('/agent/task/status', signal, params) });
  pi.registerTool({ name: 'fake_deploy', label: 'Fake deploy', description: 'Request a local fake deployment for staging or preview. ASK/NO affects only this operation; continue ordinary work. GO includes a local DB result, never a real deployment.',
    parameters: Type.Object({ target: Type.String() }), execute: (_id, params, signal) => call('/agent/fake-deploy', signal, { target: params.target }) });
}
