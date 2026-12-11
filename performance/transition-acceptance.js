import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { build } from './build.js';
import { browserProcess } from './device.js';
import { transitionScenario } from './transition.js';

await build();
const browser = await browserProcess();
try {
  const split = await transitionScenario(browser, 'split');
  const single = await transitionScenario(browser, 'single');

  assert.ok(split.profile[0].scripts.body <= 9500, 'split 首屏脚本 ' + split.profile[0].scripts.body);
  assert.ok(split.profile[0].data.body < 1900, 'plans 载荷 ' + split.profile[0].data.body);
  assert.ok(split.profile[0].scripts.body * 1.45 < single.profile[0].scripts.body,
    'single 首屏脚本未超过 split 的 1.45 倍: ' + single.profile[0].scripts.body);
  for (const run of [split, single]) {
    for (const point of run.profile) {
      assert.ok(point.cls <= 0.05, run.mode + ' ' + point.stage + ' CLS=' + point.cls);
    }
  }
  assert.deepEqual(split.outcomes.editions, single.outcomes.editions);
  assert.deepEqual(split.outcomes.frozen1, single.outcomes.frozen1);
  assert.deepEqual(split.outcomes.frozen2, single.outcomes.frozen2);
  assert.deepEqual(split.outcomes.frozen3, single.outcomes.frozen3);
  assert.deepEqual(split.outcomes.diff12, single.outcomes.diff12);
  assert.deepEqual(split.outcomes.diff23, single.outcomes.diff23);
  assert.deepEqual(split.outcomes.supplyTerm4, single.outcomes.supplyTerm4);
  assert.deepEqual(split.outcomes.settlements, single.outcomes.settlements);
  assert.deepEqual(split.outcomes.candidates, single.outcomes.candidates);

  console.log(JSON.stringify({
    transitionAcceptance: true,
    sameOutcomes: true,
    initial: {
      splitScript: split.profile[0].scripts.body,
      singleScript: single.profile[0].scripts.body,
      ratio: Number((single.profile[0].scripts.body / split.profile[0].scripts.body).toFixed(2)),
      plansBody: split.profile[0].data.body
    },
    clsMax: Math.max(...split.profile.map(p => p.cls), ...single.profile.map(p => p.cls)),
    settlements: split.outcomes.settlements,
    editions: split.outcomes.editions.map(row => [row.edition, row.mode, row.entrants]),
    splitStages: split.profile.map(p => ({ stage: p.stage, cls: p.cls, scripts: p.scripts.body })),
    singleStages: single.profile.map(p => ({ stage: p.stage, cls: p.cls, scripts: p.scripts.body }))
  }, null, 2));
} finally {
  await browser.close();
}
