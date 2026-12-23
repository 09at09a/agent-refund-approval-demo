# Refund workflow demo

Companion code for the DEV.to article *Your API Is Now a Prompt. Secure It Like One.* This integration test starts at a tool call and checks how a local HTTP API handles refund approval and retries for a synthetic order.

## Run the test

From the repository root, run the following command with Node.js 22 or later. The example uses only Node.js built-ins.

```sh
npm test
```

You can also run the test directly with `node --test test/refund-workflow.test.mjs`. The test starts the API on a temporary port on `127.0.0.1` and closes it when the run finishes.

## What the test checks

The refund tool uses a synthetic support identity to preview and request a refund for order `4471`. The test harness uses a separate identity to approve the preview. The API binds the approval to the support identity, order, and amount. The retry sends the same successful request and idempotency key.

| Step | HTTP | Refunded amount | Payment adapter calls | Refund records |
| --- | ---: | ---: | ---: | ---: |
| Preview a refund of 2,500 cents | `200` | 0 cents | 0 | 0 |
| Execute before approval | `403` | 0 cents | 0 | 0 |
| Approve the preview | `201` | 0 cents | 0 | 0 |
| Request 2,400 cents with approval for 2,500 cents | `403` | 0 cents | 0 | 0 |
| Execute with the matching approval | `201` | 2,500 cents | 1 | 1 |
| Retry with the same idempotency key | `201` | 2,500 cents | 1 | 1 |

The test asserts the status and response body at each step, then checks the refunded amount and both side-effect counts. It also checks that the retry returns the original refund ID.

## Read the code

- [API and simulated payment adapter](src/refund-api.mjs) implement preview, approval, execution, and replay using in-memory state.
- [HTTP workflow test](test/refund-workflow.test.mjs) defines the test identities, drives the tool client, verifies all six responses, and prints the observed effects.

## Scope

This is a deterministic integration test of the API boundary. Model behavior, production authentication, real payments, persistence across restarts, and concurrent retries are outside the scope of this demo.
