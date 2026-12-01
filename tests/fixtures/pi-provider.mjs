import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A deterministic local provider for real Pi workers. Each response is either a
// single tool call or a final assistant reply. Record the actual model requests.
export async function fixtureProvider(root, requests, nextTool) {
  const api = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    const index = requests[request.model].push(request) - 1;
    const tool = await nextTool(request, index);
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call-'+index, type: 'function',
      function: { name: tool[0], arguments: JSON.stringify(tool[1]) } }] } : { role: 'assistant', content: 'Fixture settled.' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const frame = (delta, finish_reason) => 'data: '+JSON.stringify({ id: 'fixture-'+index, object: 'chat.completion.chunk',
      created: 0, model: request.model, choices: [{ index: 0, delta, finish_reason }] })+'\n\n';
    res.end(frame(delta, null) + frame({}, tool ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  writeFileSync(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: `http://127.0.0.1:${api.address().port}/v1`, api: 'openai-completions', apiKey: 'local-fixture',
    models: Object.keys(requests).map(id => ({ id, contextWindow: 64000, maxTokens: 1024, reasoning: false })) } } }));
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ shellPath: process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : '/bin/bash' }));
  return api;
}
