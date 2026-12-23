import { createServer } from 'node:http';

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

// The caller supplies synthetic identities and order data for the local demo.
export function createRefundFixture({ sessions, order: initialOrder }) {
  const order = { ...initialOrder };
  const previews = new Map();
  const approvals = new Map();
  let nextApprovalId = 1;
  const completedRequests = new Map();
  const adapterCalls = [];
  const refundRecords = [];
  const paymentAdapter = {
    refund(refund) {
      adapterCalls.push(refund);
    },
  };

  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') {
      return sendJson(response, 405, { error: 'method_not_allowed' });
    }
    const actor = sessions.get(request.headers.authorization?.replace(/^Bearer /, ''));
    if (!actor) {
      return sendJson(response, 401, { error: 'session_required' });
    }

    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return sendJson(response, 400, { error: 'invalid_request' });
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(response, 400, { error: 'invalid_request' });
    }

    if (request.url === '/refund-approvals') {
      if (!actor.approve) {
        return sendJson(response, 403, { error: 'approver_required' });
      }
      const preview = previews.get(body.previewId);
      if (!preview) {
        return sendJson(response, 404, { error: 'preview_not_found' });
      }
      const approvalId = `approval-${nextApprovalId++}`;
      approvals.set(approvalId, preview);
      return sendJson(response, 201, { approvalId });
    }

    if (request.url !== '/refunds' && request.url !== '/refunds/preview') {
      return sendJson(response, 404, { error: 'route_not_found' });
    }
    if (!actor.refund) {
      return sendJson(response, 403, { error: 'refund_permission_required' });
    }

    const { orderId, amountCents, approvalId } = body;
    if (orderId !== order.id || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
      return sendJson(response, 400, { error: 'invalid_refund' });
    }
    const refund = { orderId, amountCents };
    const intent = { actorId: actor.id, ...refund };

    if (request.url === '/refunds/preview') {
      if (amountCents > order.totalCents - order.refundedCents) {
        return sendJson(response, 409, { error: 'amount_not_refundable' });
      }
      const previewId = `preview-${previews.size + 1}`;
      previews.set(previewId, intent);
      return sendJson(response, 200, { previewId, ...refund });
    }

    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !key.trim()) {
      return sendJson(response, 400, { error: 'idempotency_key_required' });
    }
    const cacheKey = JSON.stringify([actor.id, key]);
    const requestSignature = JSON.stringify([orderId, amountCents, approvalId ?? null]);
    const previous = completedRequests.get(cacheKey);
    if (previous) {
      if (previous.signature !== requestSignature) {
        return sendJson(response, 409, { error: 'idempotency_key_conflict' });
      }
      return sendJson(response, 201, previous.result);
    }

    const approval = approvals.get(approvalId);
    if (!approval || approval.actorId !== intent.actorId || approval.orderId !== orderId ||
        approval.amountCents !== amountCents) {
      return sendJson(response, 403, { error: 'matching_approval_required' });
    }
    if (amountCents > order.totalCents - order.refundedCents) {
      return sendJson(response, 409, { error: 'amount_not_refundable' });
    }

    const result = { refundId: `refund-${refundRecords.length + 1}`, ...refund };
    paymentAdapter.refund(refund);
    order.refundedCents += amountCents;
    refundRecords.push(result);
    approvals.delete(approvalId);
    completedRequests.set(cacheKey, { signature: requestSignature, result });
    return sendJson(response, 201, result);
  });

  return {
    server,
    effects: () => ({
      refundedCents: order.refundedCents,
      adapterCalls: adapterCalls.length,
      refundRecords: refundRecords.length,
    }),
  };
}
