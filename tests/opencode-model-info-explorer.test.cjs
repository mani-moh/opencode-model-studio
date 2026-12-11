const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DEFAULT_BENCHMARK, matchAnalysis } = require('../plugins/local-model-info/explorer.cjs');

const aa = (overrides = {}) => ({
  id: 'aa-gpt-5.2',
  slug: 'gpt-5.2',
  name: 'GPT-5.2',
  version: '2026-01',
  creator: 'OpenAI',
  evaluations: { [DEFAULT_BENCHMARK]: 82 },
  speed: 120,
  latency: 0.8,
  costPerTask: 0.04,
  ...overrides,
});

test('matches provider-prefixed and punctuation-variant names while preserving all AA data', () => {
  const record = aa({ slug: 'openai/gpt-5.2', name: 'GPT 5.2' });
  const result = matchAnalysis({
    id: 'gateway/gpt-5.2-latest',
    name: 'GPT 5.2 latest',
    providerID: 'gateway',
    metadata: { canonical_slug: 'openai/gpt-5.2-latest' },
  }, [record]);

  assert.equal(result.record, record);
  assert.match(result.method, /fuzzy|scored/i);
  assert.equal(result.record.evaluations[DEFAULT_BENCHMARK], 82);
  assert.equal(result.record.speed, 120);
  assert.equal(result.record.latency, 0.8);
  assert.equal(result.record.costPerTask, 0.04);
});

test('matches equivalent decimal version spelling without merging a different effort variant', () => {
  const record = aa({ id: 'aa-deepseek', slug: 'deepseek-v3.1', name: 'DeepSeek V3.1' });
  const result = matchAnalysis({ id: 'deepseek-v3-1', name: 'DeepSeek V3-1', providerID: 'p' }, [record]);
  assert.equal(result.record, record);

  const reasoning = aa({ id: 'aa-deepseek-thinking', slug: 'deepseek-v3.1-thinking', name: 'DeepSeek V3.1 Thinking' });
  const noWrongEffort = matchAnalysis({ id: 'deepseek-v3.1', name: 'DeepSeek V3.1', providerID: 'p' }, [reasoning]);
  assert.equal(noWrongEffort, null);
});

test('uses canonical metadata as a strong identity when the display name has a gateway suffix', () => {
  const record = aa({ id: 'aa-claude', slug: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' });
  const result = matchAnalysis({
    id: 'anthropic/claude-sonnet-4-5-20250929',
    name: 'Claude Sonnet 4.5 (Anthropic)',
    providerID: 'proxy',
    metadata: { canonical_slug: 'anthropic/claude-sonnet-4.5' },
  }, [record]);
  assert.equal(result.record, record);
});

test('prefers an exact alias, but rejects ambiguous related fuzzy candidates', () => {
  const exact = aa({ id: 'aa-exact', slug: 'qwen3-32b', name: 'Qwen3 32B' });
  const related = aa({ id: 'aa-related', slug: 'qwen3-32b-instruct', name: 'Qwen3 32B Instruct' });
  assert.equal(matchAnalysis({ id: 'qwen3-32b', name: 'Qwen3 32B', providerID: 'p' }, [exact, related]).record, exact);

  const first = aa({ id: 'aa-1', slug: 'qwen3-32b-chat', name: 'Qwen3 32B Chat' });
  const second = aa({ id: 'aa-2', slug: 'qwen3-32b-instruct', name: 'Qwen3 32B Instruct' });
  const result = matchAnalysis({ id: 'qwen3-32b-preview', name: 'Qwen3 32B Preview', providerID: 'p' }, [first, second]);
  assert.equal(result, null);
});

test('rejects a different model family even when the size and provider words overlap', () => {
  const result = matchAnalysis({ id: 'llama-3.3-70b', name: 'Llama 3.3 70B', providerID: 'p' }, [
    aa({ id: 'aa-qwen', slug: 'qwen3-70b', name: 'Qwen3 70B' }),
  ]);
  assert.equal(result, null);
});

test('does not collapse distinct numeric model versions during fuzzy matching', () => {
  const result = matchAnalysis({ id: 'gateway/gpt-5-pro-latest', name: 'GPT-5 Pro Latest', providerID: 'gateway' }, [
    aa({ id: 'aa-gpt-5-5-pro', slug: 'gpt-5-5-pro', name: 'GPT-5.5 Pro' }),
  ]);
  assert.equal(result, null);
});
