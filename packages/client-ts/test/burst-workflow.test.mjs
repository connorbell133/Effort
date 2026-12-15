import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EngineError, managedLaunches } from '../dist/index.js';

const lost = () => new EngineError('timeout_after_dispatch', 'lost');
const target = { effort: 'Fixture', requestId: 'burst-1' };
const started = { ...target, phase: 'started', name: 'Worker', block: 'block:worker', label: 'Worker', harness: 'settled' };
const intent = { host: 'local', name: 'Fixture', checkout: '/fixture/secret-project', agent: 'codex' };
const prepared = { ...intent, expectedProject: '["local","/fixture/secret-project"]' };
const provisioned = { host: 'local', name: 'Fixture', session: 'Fixture', path: '/fixture/state/efforts/Fixture.json' };
const id = 'provisioning-1';
const complete = { phase: 'complete', operation: 'effort.create', requestId: id, effort: provisioned };
const noCall = () => assert.fail('unexpected dispatch or preparation');

test('managed request bytes retain identity, predecessor, options and the existing launch deadline', async () => {
  for (const receipt of [started, { ...target, phase: 'queued', name: 'Worker', queueId: 'queue-1', after: 'block:prior', afterName: 'Prior' },
    { ...target, phase: 'failed', message: 'Selected checkout gone.' }, { ...target, phase: 'uncertain', message: 'Pending evidence.' }]) {
    const client = managedLaunches(async (op, params, _signal, options) => {
      assert.equal(op, 'burst.create');
      assert.equal(JSON.stringify(params), JSON.stringify({ effort: 'Fixture', profile: 'Backend', parent: 'block:prior',
        after: 'block:prior', skills: ['review'], without: ['release'], task: 'Start.', requestId: 'burst-1' }));
      assert.equal(options.timeoutMs, 125_000);
      return receipt;
    }, noCall);
    assert.deepEqual(await client.launch('Fixture', { task: 'Start.', requestId: 'burst-1', profile: 'Backend',
      parent: 'block:prior', after: 'block:prior', skills: ['review'], without: ['release'] }), { receipt, via: 'owner' });
  }
  const client = managedLaunches(noCall, noCall);
  for (const field of ['dir', 'repo', 'base']) {
    await assert.rejects(client.check('Fixture', { after: 'block:prior', [field]: 'override' }), /preceding burst's checkout/);
    await assert.rejects(client.launch('Fixture', { task: 'Start.', requestId: 'burst-1', after: 'block:prior', [field]: 'override' }), /preceding burst's checkout/);
  }
});

test('only local compatibility on missing capabilities and no replay after a write', async () => {
  const receipt = { operation: 'burst.create', host: 'local', result: started };
  const seen = [];
  const client = managedLaunches(async (op, params) => {
    seen.push([op, params]);
    if (op === 'burst.create') throw lost();
    return receipt;
  }, () => target.requestId, noCall);
  assert.equal((await client.launch(target.effort, { task: 'Start.' })).receipt.phase, 'uncertain');
  assert.deepEqual(await client.lookup(target.effort, target.requestId), receipt);
  assert.deepEqual(seen.map(([op]) => op), ['burst.create', 'operation.lookup']);
  assert.deepEqual(seen[1][1], target);

  // The local port is the supplied Node engine, so only a Node owner (or one too old to report it) may select it.
  const refusedBy = ownerImplementation => async () => {
    throw new EngineError('unsupported_operation', 'Unsupported engine operation', { ownerImplementation });
  };
  const compatibility = async (_op, params) => ({ ...started, effort: params.effort, requestId: params.requestId });
  assert.equal((await managedLaunches(refusedBy(null), () => target.requestId).launch('Fixture', { task: 'Start.' })).receipt.phase, 'failed');
  for (const owner of [null, 'effort-node'])
    assert.equal((await managedLaunches(refusedBy(owner), () => target.requestId, compatibility).launch('Fixture', { task: 'Start.' })).via, 'local');
  const peer = await managedLaunches(refusedBy('effort-python-peer'), () => target.requestId, noCall).launch('Fixture', { task: 'Start.' });
  assert.deepEqual([peer.via, peer.receipt.phase], ['owner', 'failed']);
  for (const [code, message] of [['unavailable_before_dispatch', /not available, so this burst was not sent/],
    ['unsupported_version', /^Incompatible owner$/]]) {
    const client = managedLaunches(async () => { throw new EngineError(code, 'Incompatible owner'); }, () => target.requestId, noCall);
    const { receipt } = await client.launch('Fixture', { task: 'Start.' });
    assert.equal(receipt.phase, 'failed');
    assert.match(receipt.message, message);
  }
  const denied = managedLaunches(async () => { throw new EngineError('invalid_request', 'Layout was refused', { afterDispatch: true }); },
    () => target.requestId, noCall);
  await assert.rejects(denied.launch('Fixture', { task: 'Start.' }), { message: 'Layout was refused' });
});

test('provisioning seals the prepared payload, then reconciles only the original ID after an unclear reply', async () => {
  let sealed;
  let retired = false;
  const attempt = { id, sealed: false, seal: params => { sealed = params; }, forget: () => { retired = true; } };
  const first = managedLaunches(async (op, params, _signal, options) => {
    assert.equal(op, 'effort.create');
    assert.deepEqual(sealed, prepared);
    assert.deepEqual(params, { ...prepared, requestId: id });
    assert.equal(options.timeoutMs, 665_000);
    throw lost();
  }, noCall);
  await assert.rejects(first.provision('effort.create', attempt, async () => prepared), /provisioning-1/);
  assert.equal(retired, false);

  for (const reply of [null, { ...complete, operation: 'effort.init' }, { ...complete, requestId: 'other' },
    { phase: 'in_progress', operation: 'effort.create', requestId: id, message: 'busy' }, complete]) {
    const retry = managedLaunches(async (op, params) => {
      assert.equal(op, 'provisioning.resume');
      assert.deepEqual(params, { requestId: id });
      return reply;
    }, noCall);
    const outcome = retry.provision('effort.create', { ...attempt, sealed: true, seal: noCall }, noCall);
    if (reply === complete) assert.deepEqual(await outcome, provisioned);
    else {
      await assert.rejects(outcome, /provisioning-1/);
      assert.equal(retired, false);
    }
  }
  assert.equal(retired, true);
});

test('an uncertain provisioning receipt with a structured problem reports it and keeps the request sealed', async () => {
  const problem = { kind: 'harness_exited', message: 'The lead exited.', session: 'Fixture' };
  let forgotten = false;
  let confirmed = false;
  const attempt = { id, sealed: false, seal() {}, confirm() { confirmed = true; }, forget() { forgotten = true; } };
  const client = managedLaunches(async () => ({ phase: 'uncertain', operation: 'project.lead.open', requestId: id,
    message: 'Rex creation was dispatched.', problem }), noCall);
  await assert.rejects(client.provision('project.lead.open', attempt, async () => ({ host: 'local' }), p => 'lead:' + p.kind),
    error => error.message === 'lead:harness_exited' && /provisioning-1/.test(error.cause.message));
  assert.equal(forgotten, false);
  assert.equal(confirmed, true);
});
