import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createRefundFixture } from '../src/refund-api.mjs';

const supportToken = 'synthetic-support-session';
const approverToken = 'synthetic-approver-session';

async function postJson(baseUrl, path, body, token, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
  return { status: response.status, body: await response.json() };
}

function createRefundTool(baseUrl, token) {
  return {
    preview: (refund) => postJson(baseUrl, '/refunds/preview', refund, token),
    execute: (refund, key) =>
      postJson(baseUrl, '/refunds', refund, token, { 'Idempotency-Key': key }),
  };
}

test('refund workflow via the tool and local HTTP API', async (t) => {
  const sessions = new Map([
    [supportToken, { id: 'support-1', refund: true, approve: false }],
    [approverToken, { id: 'approver-1', refund: false, approve: true }],
  ]);
  const fixture = createRefundFixture({
    sessions,
    order: { id: '4471', totalCents: 2500, refundedCents: 0 },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  fixture.server.listen(0, '127.0.0.1');
  await once(fixture.server, 'listening');
  const baseUrl = `http://127.0.0.1:${fixture.server.address().port}`;
  const tool = createRefundTool(baseUrl, supportToken);
  const refund = { orderId: '4471', amountCents: 2500 };
  const noEffects = { refundedCents: 0, adapterCalls: 0, refundRecords: 0 };
  const oneRefund = { refundedCents: 2500, adapterCalls: 1, refundRecords: 1 };
  const key = 'synthetic-refund-4471';

  function report(step, response) {
    t.diagnostic(`${step} HTTP ${response.status} ${JSON.stringify(fixture.effects())}`);
  }

  const preview = await tool.preview(refund);
  assert.deepEqual(preview, { status: 200, body: { previewId: 'preview-1', ...refund } });
  assert.deepEqual(fixture.effects(), noEffects);
  report('Preview', preview);

  const denied = await tool.execute(refund, key);
  assert.deepEqual(denied, { status: 403, body: { error: 'matching_approval_required' } });
  assert.deepEqual(fixture.effects(), noEffects);
  report('Execute before approval', denied);

  // The harness holds the approver token separately from the refund tool.
  const approval = await postJson(
    baseUrl, '/refund-approvals', { previewId: preview.body.previewId }, approverToken,
  );
  assert.deepEqual(approval, { status: 201, body: { approvalId: 'approval-1' } });
  assert.deepEqual(fixture.effects(), noEffects);
  report('Record approval', approval);

  const approvedRequest = { ...refund, approvalId: approval.body.approvalId };
  const differentAmount = { ...approvedRequest, amountCents: 2400 };
  const mismatched = await tool.execute(differentAmount, 'synthetic-refund-4471-different-amount');
  assert.deepEqual(mismatched, { status: 403, body: { error: 'matching_approval_required' } });
  assert.deepEqual(fixture.effects(), noEffects);
  report('Execute for 2400 cents with approval for 2500 cents', mismatched);

  const completed = await tool.execute(approvedRequest, key);
  assert.deepEqual(completed, { status: 201, body: { refundId: 'refund-1', ...refund } });
  assert.deepEqual(fixture.effects(), oneRefund);
  report('Execute after approval', completed);

  const retry = await tool.execute(approvedRequest, key);
  assert.deepEqual(retry, completed);
  assert.deepEqual(fixture.effects(), oneRefund);
  report(`Retry returned ${retry.body.refundId}`, retry);
});
