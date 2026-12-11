import assert from 'node:assert/strict';
import { test } from 'node:test';
import policy from '../plugins/local-model-info/index.js';

test('old and newly added models gain every effort while retaining existing provider settings', async () => {
  const models = [
    {
      providerID: 'xingchi', id: 'gpt-6.1-sol',
      package: '@opencode/ai/providers/openai-compatible/responses',
      variants: [{ id: 'high', settings: { reasoningEffort: 'high', reasoningSummary: 'auto' } }],
    },
    {
      providerID: 'numes', id: 'deepseek/example',
      variants: [{ id: 'high', settings: { reasoning: { effort: 'high' } } }, { id: 'fast', settings: { speed: 'fast' } }],
    },
  ];
  const original = structuredClone(models);
  const transforms = [];
  const mem = new Map();
  await policy.setup({
    directory: process.cwd(),
    options: {},
    storage: {
      get: async k => mem.get(k),
      set: async (k, v) => { mem.set(k, v); },
    },
    rpc: { register: async () => ({ emit: () => {} }) },
    command: { transform: async () => {} },
    model: { transform: async fn => transforms.push(fn) },
  });
  const editor = {
    list: () => models,
    provider: {
      list: () => [],
      get: id => ({ provider: { package: id === 'numes' ? '@opencode/ai/providers/openrouter' : '@opencode/ai/providers/openai-compatible' } }),
    },
    update: (providerID, modelID, fn) => fn(models.find(m => m.providerID === providerID && m.id === modelID)),
  };
  for (const fn of transforms) fn(editor);
  for (const model of models) {
    for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      assert.ok(model.variants.some(v => v.id === effort), `${model.providerID} is missing ${effort}`);
    }
  }
  assert.deepEqual(models[0].variants.find(v => v.id === 'high'), original[0].variants[0]);
  assert.deepEqual(models[1].variants.find(v => v.id === 'fast'), original[1].variants[1]);
  assert.deepEqual(models[0].variants.find(v => v.id === 'max').settings, { reasoningEffort: 'max' });
  assert.deepEqual(models[1].variants.find(v => v.id === 'xhigh').settings, { reasoning: { effort: 'xhigh' } });
  const once = structuredClone(models);
  for (const fn of transforms) fn(editor);
  assert.deepEqual(models, once);

  models.push({ providerID: 'future', id: 'new-model', variants: [] });
  for (const fn of transforms) fn(editor);
  assert.equal(models[2].variants.length, 7, 'refresh must cover new inventory');
});
