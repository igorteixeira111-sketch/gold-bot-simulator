import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelsResponse } from './ai-analyze.mjs';

test('aceita envelope do GitHub Models', () => {
  const envelope = JSON.stringify({
    choices: [{ message: { content: '{"regime":"range","trade_decision":"none"}' } }],
  });
  assert.equal(parseModelsResponse(envelope), '{"regime":"range","trade_decision":"none"}');
});

test('aceita objeto direto e texto com objeto JSON', () => {
  assert.equal(parseModelsResponse('{"trade_decision":"long"}'), '{"trade_decision":"long"}');
  assert.equal(parseModelsResponse('Resultado: {"trade_decision":"short"} fim'), '{"trade_decision":"short"}');
});

test('aceita bloco Markdown JSON', () => {
  assert.equal(parseModelsResponse('```json\n{"trade_decision":"none"}\n```'), '{"trade_decision":"none"}');
});

test('rejeita HTML e texto sem JSON', () => {
  assert.equal(parseModelsResponse('<html>erro</html>'), null);
  assert.equal(parseModelsResponse('sem resultado'), null);
  assert.equal(parseModelsResponse(''), null);
});
