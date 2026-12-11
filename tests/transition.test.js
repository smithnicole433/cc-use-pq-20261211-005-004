import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../editions/store.js';
import { application } from '../server/http.js';
import { canonicalTransition, manufacturing, simpleTransition } from '../editions/demo.js';
import { actor, clock, rejects, setup } from './scenario.js';

function settleCommand(id, request, data, version = 0) {
  return { id, request, version, action: 'settle', data };
}

function noBaseTransition(size) {
  const data = simpleTransition(size);
  delete data.baseEdition;
  return data;
}

test('停招过渡只能基于已存在的生效发布版本，全新草稿不能建立零生源方案', context => {
  const { store, create } = setup(context);
  create('FRESH-1', manufacturing(12));
  const fresh = actor(store, 'FRESH');
  rejects(() => store.execute(fresh.input('FRESH-1', 'transition', noBaseTransition(12))),
    'TRANSITION_NO_BASE', { edition: 0 });

  const empty = actor(store, 'EMPTY');
  store.execute({ id: 'ZERO-1', request: 'ZERO-CREATE', version: 0, action: 'create',
    data: manufacturing(8) });
  rejects(() => store.execute({ id: 'ZERO-1', request: 'ZERO-REV', version: 1, action: 'revise',
    data: { title: '零生源空方案', entrants: 0, offerings: [] } }), 'OFFERINGS');
  rejects(() => store.execute(empty.input('ZERO-1', 'transition', noBaseTransition(8))),
    'TRANSITION_NO_BASE');
  assert.equal(store.history('FRESH-1').length, 0);
  assert.equal(store.history('ZERO-1').length, 0);
});

test('登记时强制人数上限、原版课程真实性与结构完整', context => {
  const { store } = setup(context);
  const who = actor(store, 'REG');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');
  const version = store.plan('PILOT-01').version;

  const oversize = canonicalTransition();
  oversize.groups[0] = { ...oversize.groups[0], size: 15 };
  rejects(() => store.execute(who.input('PILOT-01', 'transition', oversize)),
    'GROUP_SUM_EXCEEDS', { total: 21, capacity: 20 });

  const fakeCompleted = simpleTransition(20);
  fakeCompleted.groups[0].completed = [
    { course: 'CODE-A', term: 1 },
    { course: 'PHY-A', term: 1 }, { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 }
  ];
  rejects(() => store.execute(who.input('PILOT-01', 'transition', fakeCompleted)),
    'COMPLETED_NOT_IN_BASE', { group: 'G1', course: 'CODE-A' });

  const unknown = simpleTransition(20);
  unknown.groups[0].continuing = [{ course: 'NOPE-X', term: 3 }];
  rejects(() => store.execute(who.input('PILOT-01', 'transition', unknown)), 'NOT_FOUND');

  const badTerm = simpleTransition(20);
  badTerm.groups[0].continuing = [{ course: 'SIGNAL-A', term: 7 }, { course: 'LAB-B', term: 4 }];
  rejects(() => store.execute(who.input('PILOT-01', 'transition', badTerm)), 'NUMBER');

  const noGroups = { title: '空过渡', baseEdition: 1, groups: [] };
  rejects(() => store.execute(who.input('PILOT-01', 'transition', noGroups)), 'TRANSITION_GROUPS');

  const dupId = canonicalTransition();
  dupId.groups[1] = { ...dupId.groups[1], id: 'G1' };
  rejects(() => store.execute(who.input('PILOT-01', 'transition', dupId)), 'GROUP_ID_DUPLICATE');

  const duplicateCourse = simpleTransition(20);
  duplicateCourse.groups[0].remedial = [{ course: 'SIGNAL-A', term: 2 }];
  rejects(() => store.execute(who.input('PILOT-01', 'transition', duplicateCourse)),
    'GROUP_COURSE_DUPLICATE', { course: 'SIGNAL-A' });

  // 所有被拒登记都没有改动候选版次
  assert.equal(store.plan('PILOT-01').version, version);
  assert.equal(store.plan('PILOT-01').mode, undefined);
});

test('逐组闭环核验拦截先修断档、同学期倒置与单学期学分超限', context => {
  const { store } = setup(context);
  const who = actor(store, 'AUD');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');

  // 断档：只声明 MATH-A 已修，却直接挂 LAB-B 综合实践，SIGNAL-A/MATE-A 全悬空
  const gap = {
    title: '断档过渡', baseEdition: 1,
    groups: [{ id: 'G1', size: 20, completed: [{ course: 'MATH-A', term: 1 }],
      continuing: [{ course: 'LAB-B', term: 4 }], remedial: [] }]
  };
  store.execute(who.input('PILOT-01', 'transition', gap));
  let review = store.review('PILOT-01');
  assert.equal(review.degree.passed, false);
  const gaps = review.degree.evidence.filter(item => item.code === 'TRANSITION_PREREQ_GAP');
  assert.ok(gaps.some(item => item.course === 'LAB-B' && item.prerequisite === 'SIGNAL-A'));
  assert.ok(gaps.some(item => item.course === 'LAB-B' && item.prerequisite === 'MATE-A'));
  rejects(() => who.sign('PILOT-01', 'degree', review.fingerprint), 'AUDIT_FAILED', { key: 'degree' });
  rejects(() => who.publish('PILOT-01'), 'AUDIT_FAILED');
  assert.equal(store.history('PILOT-01').length, 1);

  // 倒置：声明 SIGNAL-A 原修于第 4 学期，却要在第 4 学期修 LAB-B
  const order = {
    title: '倒置过渡', baseEdition: 1,
    groups: [{
      id: 'G1', size: 20,
      completed: [
        { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
        { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
        { course: 'SIGNAL-A', term: 4 }
      ],
      continuing: [{ course: 'LAB-B', term: 4 }], remedial: []
    }]
  };
  store.execute(who.input('PILOT-01', 'transition', order));
  review = store.review('PILOT-01');
  assert.ok(review.degree.evidence.some(item => item.code === 'TRANSITION_PREREQ_ORDER'
    && item.course === 'LAB-B' && item.prerequisite === 'SIGNAL-A' && item.completedTerm === 4));

  // 学分合并上限：同一人群单学期续修+补修 15 学分
  const credits = {
    title: '超学分过渡', baseEdition: 1,
    groups: [{
      id: 'G1', size: 20,
      completed: [
        { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
        { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 }
      ],
      continuing: [
        { course: 'SIGNAL-A', term: 3 }, { course: 'CODE-A', term: 3 },
        { course: 'WORK-A', term: 3 }, { course: 'ETHICS', term: 3 },
        { course: 'STAT-A', term: 3 }
      ],
      remedial: []
    }]
  };
  store.execute(who.input('PILOT-01', 'transition', credits));
  review = store.review('PILOT-01');
  assert.ok(review.degree.evidence.some(item => item.code === 'TRANSITION_TERM_CREDITS'
    && item.group === 'G1' && item.term === 3 && item.credits === 15 && item.max === 12));
});

test('规范三组过渡发布后释放低年级课时，续修补修按组人数进入供给', context => {
  const { store } = setup(context);
  const who = actor(store, 'FLOW');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');
  store.execute(who.input('PILOT-01', 'transition', canonicalTransition()));

  const workspace = store.transition('PILOT-01');
  assert.equal(workspace.candidate.audit.passed, true);
  assert.equal(workspace.candidate.audit.totalStudents, 20);
  assert.equal(workspace.base.entrants, 20);
  assert.equal(workspace.release.edition, 1);
  assert.equal(workspace.release.mode, 'normal');

  const review = store.review('PILOT-01');
  assert.equal(review.degree.passed, true);
  assert.equal(review.capacity.passed, true);
  who.sign('PILOT-01', 'degree', review.fingerprint);
  who.sign('PILOT-01', 'capacity', review.fingerprint);
  const published = who.publish('PILOT-01');
  assert.equal(published.published, 2);
  assert.equal(store.plan('PILOT-01').mode, 'transition');
  assert.deepEqual(store.history('PILOT-01').map(row => [row.edition, row.mode]),
    [[2, 'transition'], [1, 'normal']]);

  // 第 1 学期：仅 G3 的补修 PHY-A（2 人），原版 MATH-A/PHY-A 的 20 人需求已释放
  const term1 = store.publishedTerm(1, 'all');
  const math1 = term1.budgets.find(row => row.id === 'math');
  assert.equal(math1.committed, 7);
  assert.equal(math1.remaining, 17);
  const basic1 = term1.budgets.find(row => row.id === 'basic');
  assert.equal(basic1.committed, 6);
  assert.deepEqual(term1.portfolio.map(row => [row.id, row.edition, row.entrants, row.mode]),
    [['PILOT-01', 2, 2, 'transition']]);

  // 第 4 学期：G1(14)+G3(2) 的 LAB-B 合并为 16 人 1 个专用班，8h
  const advanced4 = store.publishedPool(4, 'lab', 'advanced');
  const lab4 = advanced4.offerings.find(row => row.course === 'LAB-B');
  assert.equal(lab4.sections, 1);
  assert.equal(lab4.hours, 8);
  assert.deepEqual(lab4.entries, [
    { program: 'PILOT-01', group: 'G1', entrants: 14 },
    { program: 'PILOT-01', group: 'G3', entrants: 2 }
  ]);
  assert.equal(advanced4.budget.committed, 8);
  assert.equal(advanced4.budget.remaining, 12);

  // 第 5 学期：G2 的 LAB-B 单独占用一个专用班次
  const advanced5 = store.publishedPool(5, 'lab', 'advanced');
  const lab5 = advanced5.offerings.find(row => row.course === 'LAB-B');
  assert.deepEqual(lab5.entries, [{ program: 'PILOT-01', group: 'G2', entrants: 4 }]);
  assert.equal(lab5.hours, 8);

  // 冻结快照不随执行变化，且跨版比较包含人群结构与 20 → 0 新生
  const frozen2 = store.edition('PILOT-01', 2);
  assert.equal(frozen2.plan.entrants, 0);
  assert.equal(frozen2.plan.groups.length, 3);
  const diff = store.difference('PILOT-01', 1, 2);
  assert.deepEqual(diff.entrants, { before: 20, after: 0 });
  assert.equal(diff.transition.before, null);
  assert.equal(diff.transition.after.groups.length, 3);
  assert.deepEqual(store.difference('PILOT-01', 1, 2), diff);
  return { store, who, frozen2 };
});

test('阶段核销按期退坡、不改冻结快照、驱动在途草稿签署失效并重核发版', context => {
  const { store } = setup(context);
  const who = actor(store, 'SET');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');
  store.execute(who.input('PILOT-01', 'transition', canonicalTransition()));
  let review = store.review('PILOT-01');
  who.sign('PILOT-01', 'degree', review.fingerprint);
  who.sign('PILOT-01', 'capacity', review.fingerprint);
  who.publish('PILOT-01');
  const frozen1 = store.edition('PILOT-01', 1);
  const frozen2 = store.edition('PILOT-01', 2);

  // 核销不校验在途候选版次：传入 999 也按当前生效过渡版执行
  const first = store.execute(settleCommand('PILOT-01', 'SETTLE-G3-T1',
    { edition: 2, group: 'G3', term: 1 }, 999));
  assert.equal(first.replayed, false);
  assert.deepEqual(first.settlement, { id: 'PILOT-01', edition: 2, group: 'G3', term: 1,
    stamp: clock().toISOString() });

  // 第 1 学期需求全部退坡为零
  const term1 = store.publishedTerm(1, 'all');
  assert.ok(term1.budgets.every(row => row.committed === 0));
  assert.deepEqual(term1.portfolio, []);
  assert.deepEqual(store.edition('PILOT-01', 1), frozen1);
  assert.deepEqual(store.edition('PILOT-01', 2), frozen2);

  // 同一阶段重复核销被拒；同一请求重放返回原结果
  rejects(() => store.execute(settleCommand('PILOT-01', 'SETTLE-G3-T1-DUP', { group: 'G3', term: 1 })),
    'STAGE_SETTLED');
  const replay = store.execute(settleCommand('PILOT-01', 'SETTLE-G3-T1', { edition: 2, group: 'G3', term: 1 }, 999));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.settlement, first.settlement);

  // 该专业名下并行起草后续年度改版草稿（正常候选），并在核销前完成两项签署
  const future = {
    title: '智能制造试点 · 2027 课程改版', entrants: 12,
    offerings: [
      { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
      { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
      { course: 'SIGNAL-A', term: 3 }, { course: 'LAB-C', term: 4 }
    ]
  };
  who.revise('PILOT-01', future);
  const draftVersion = store.plan('PILOT-01').version;
  review = store.review('PILOT-01');
  assert.equal(review.version, draftVersion);
  assert.equal(review.degree.passed, true);
  assert.equal(review.capacity.passed, true);
  who.sign('PILOT-01', 'degree', review.fingerprint, '旧依据培养签署');
  who.sign('PILOT-01', 'capacity', review.fingerprint, '旧依据资源签署');
  const fingerprintBeforeSettle = store.review('PILOT-01').fingerprint;
  assert.ok(store.review('PILOT-01').signatures.every(item => item.valid));

  // 核销 G1 第 3 学期，供给指纹变化，旧签署全部失效，旧签署不能蒙混发版
  store.execute(settleCommand('PILOT-01', 'SETTLE-G1-T3', { group: 'G1', term: 3 }, draftVersion));
  review = store.review('PILOT-01');
  assert.notEqual(review.fingerprint, fingerprintBeforeSettle);
  assert.ok(review.signatures.every(item => !item.valid));
  rejects(() => who.publish('PILOT-01'), 'SIGNATURE_REQUIRED');
  assert.equal(store.history('PILOT-01').length, 2);
  assert.deepEqual(store.edition('PILOT-01', 2), frozen2);

  // 按新供给重核并重签后，后续改版才能发布为第 3 版；核销记录仍只属于过渡版 2
  who.sign('PILOT-01', 'degree', review.fingerprint, '核销后重核培养');
  who.sign('PILOT-01', 'capacity', review.fingerprint, '核销后重核资源');
  const publishedFuture = who.publish('PILOT-01');
  assert.equal(publishedFuture.published, 3);
  assert.equal(store.edition('PILOT-01', 3).plan.title, future.title);
  const rows = store.settlements('PILOT-01').settlements;
  assert.deepEqual(rows.map(row => [row.edition, row.group, row.term]), [[2, 'G3', 1], [2, 'G1', 3]]);
});

test('阶段核销越过共享课合班边界时，合班节数与资源余量同步变动', context => {
  const { store } = setup(context);
  const who = actor(store, 'BOUND');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');

  // PILOT 过渡组 20 人在第 1 学期补修 MATH-A（与已声明完成的 PHY-A 路径闭合）
  const boundaryTransition = {
    title: '边界过渡', baseEdition: 1,
    groups: [{
      id: 'G1', size: 20,
      completed: [
        { course: 'PHY-A', term: 1 }, { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 }
      ],
      continuing: [{ course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }],
      remedial: [{ course: 'MATH-A', term: 1 }]
    }]
  };
  store.execute(who.input('PILOT-01', 'transition', boundaryTransition));
  const transitionReview = store.review('PILOT-01');
  assert.equal(transitionReview.degree.passed, true, JSON.stringify(transitionReview.degree.evidence));
  who.sign('PILOT-01', 'degree', transitionReview.fingerprint);
  who.sign('PILOT-01', 'capacity', transitionReview.fingerprint);
  who.publish('PILOT-01');

  // 过渡期内该专业之外的协作方案发布：第 1 学期 MATH-A 18 人与过渡补修 20 人合班
  const partner = {
    title: '数据协作方向', entrants: 18,
    offerings: [
      { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
      { course: 'MATH-B', term: 2 }, { course: 'CODE-A', term: 2 }, { course: 'WORK-A', term: 2 },
      { course: 'WORK-B', term: 3 }
    ]
  };
  who.create('PART-1', partner);
  who.approve('PART-1');

  const before = store.publishedPool(1, 'teacher', 'math');
  const mathA = before.offerings.find(row => row.course === 'MATH-A');
  assert.equal(mathA.sections, 2);
  assert.equal(mathA.hours, 12);
  assert.deepEqual(mathA.entries.map(entry => [entry.program, entry.entrants]),
    [['PART-1', 18], ['PILOT-01', 20]]);
  assert.equal(before.budget.committed, 19); // MATH-A 12 + PHY-A 7(PART-1)

  store.execute(settleCommand('PILOT-01', 'BOUND-SETTLE', { group: 'G1', term: 1 }));
  const after = store.publishedPool(1, 'teacher', 'math');
  const mathANow = after.offerings.find(row => row.course === 'MATH-A');
  assert.equal(mathANow.sections, 1);
  assert.equal(mathANow.hours, 6);
  assert.deepEqual(mathANow.entries.map(entry => entry.program), ['PART-1']);
  assert.equal(after.budget.committed, 13); // 仅剩 PART-1 的 MATH-A 6 + PHY-A 7
  assert.equal(after.budget.remaining, 44 - 20 - 13);
});

test('HTTP 暴露过渡工作区、列表标记与核销动作并保持小载荷', async context => {
  const dist = await mkdtemp(join(tmpdir(), 'curriculum-transition-'));
  const store = new Store(':memory:', clock);
  const server = application(store, dist);
  context.after(async () => {
    if (server.listening) {
      const closed = once(server, 'close');
      server.close();
      await closed;
    }
    store.close();
    await rm(dist, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const json = async (path, options) => {
    const response = await fetch(origin + path, options);
    const body = await response.json();
    return { status: response.status, body };
  };
  const post = value => ({ method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value) });

  const who = actor(store, 'HTTP');
  who.create('PILOT-01', manufacturing(20));
  who.approve('PILOT-01');

  const plans = await json('/api/plans');
  assert.ok(Buffer.byteLength(JSON.stringify(plans.body)) < 1900);
  assert.equal(plans.body.plans[0].transition, undefined);

  const transition = await json('/api/plans/PILOT-01/transition');
  assert.equal(transition.status, 200);
  assert.equal(transition.body.release.mode, 'normal');
  assert.equal(transition.body.base.entrants, 20);

  const version = store.plan('PILOT-01').version;
  const registered = await json('/api/actions', post({
    id: 'PILOT-01', request: 'HTTP-TRANSITION-1', version, action: 'transition',
    data: canonicalTransition()
  }));
  assert.equal(registered.status, 201);
  assert.equal(registered.body.plan.transition, true);

  const list = await json('/api/plans');
  assert.equal(list.body.plans[0].transition, true);
  assert.ok(!('groups' in list.body.plans[0]));

  const workspace = await json('/api/plans/PILOT-01/transition');
  assert.equal(workspace.body.candidate.audit.passed, true);
  assert.equal(workspace.body.candidate.groups.length, 3);

  const review = await json('/api/plans/PILOT-01/review');
  const fp = review.body.fingerprint;
  for (const key of ['degree', 'capacity']) {
    const sign = await json('/api/actions', post({ id: 'PILOT-01', request: 'HTTP-SIGN-' + key.toUpperCase(),
      version: review.body.version, action: 'sign', data: { key, note: '接口签署', fingerprint: fp } }));
    assert.equal(sign.status, 201, JSON.stringify(sign.body));
  }
  const published = await json('/api/actions', post({ id: 'PILOT-01', request: 'HTTP-PUBLISH',
    version: review.body.version, action: 'publish', data: { note: '接口发布过渡' } }));
  assert.equal(published.status, 201, JSON.stringify(published.body));
  assert.equal(published.body.published, 2);

  // 兼容别名动作名 writeoff
  const settled = await json('/api/actions', post({ id: 'PILOT-01', request: 'HTTP-SETTLE-1',
    version: review.body.version, action: 'writeoff',
    data: { edition: 2, group: 'G2', term: 2 } }));
  assert.equal(settled.status, 201);
  assert.equal(settled.body.settlement.group, 'G2');
  const settlements = await json('/api/plans/PILOT-01/settlements');
  assert.deepEqual(settlements.body.settlements.map(row => [row.group, row.term]), [['G2', 2]]);

  const supply = await json('/api/portfolio?term=2&type=all');
  // G2 的 PHY-A 补修已核销；G3 的 MATH-B/MATE-A 仍在第 2 学期
  assert.ok(supply.body.budgets.some(row => row.id === 'math' && row.committed === 6));
  assert.equal((await json('/api/plans/UNKNOWN/transition')).status, 404);
});
