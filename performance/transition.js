import assert from 'node:assert/strict';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { application } from '../server/http.js';
import { Store } from '../editions/store.js';
import { canonicalTransition, manufacturing } from '../editions/demo.js';
import { actor, clock } from '../tests/scenario.js';
import { handset, sample } from './device.js';

async function openTab(page, title) {
  await page.getByRole('button', { name: title, exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).first().waitFor();
}

async function sign(page, section) {
  const label = section + '意见';
  await page.getByLabel(label).fill('已核对当前依据');
  await page.getByRole('button', { name: '签署' + section }).click();
  await page.getByText('已保存', { exact: true }).waitFor();
}

async function assertNoOverflow(page, stage) {
  const size = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  assert.ok(size.sw <= size.iw, stage + ' 横向溢出: ' + JSON.stringify(size));
}


export async function transitionScenario(browser, mode) {
  const store = new Store(':memory:', clock);
  const seed = actor(store, 'SEED');
  seed.create('PILOT-01', manufacturing(20));
  seed.approve('PILOT-01'); // 生效发布版 1：二十名在读生的原版课表
  const server = application(store, resolve('dist'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const { page, context } = await handset(browser, origin);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const profile = [];
  try {
    await page.goto(origin + '/' + mode + '/');
    await page.getByRole('button', { name: /^PILOT-01/ }).waitFor();
    profile.push(await sample(page, 'directory-ready'));
    assert.equal(profile[0].scripts.requests, 1);
    assert.equal(profile[0].data.requests, 1);
    assert.ok(profile[0].data.body < 1900);

    await page.getByRole('button', { name: /^PILOT-01/ }).click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await assertNoOverflow(page, 'plan-open');

    // 首次进入停招过渡：表单按原版课表预填单组 20 人
    await openTab(page, '停招过渡');
    await page.getByText('基准：发布版 1').waitFor();
    await page.getByLabel('在读人数', { exact: true }).waitFor();

    // 负向：人数之和超过原规模，服务器拦截并在表单内显示原因
    await page.getByLabel('在读人数', { exact: true }).fill('21');
    await page.getByRole('button', { name: '保存过渡登记', exact: true }).click();
    await page.getByText(/超过原生效版本招生规模 20 人/).waitFor();
    await assertNoOverflow(page, 'transition-reject');

    // 修正后登记成功
    await page.getByLabel('在读人数', { exact: true }).fill('20');
    await page.getByRole('button', { name: '保存过渡登记', exact: true }).click();
    await page.getByText('已保存', { exact: true }).waitFor();

    // 重新打开页签，看到单组闭环通过
    await openTab(page, '停招过渡');
    await page.getByText('逐组闭环通过').waitFor();
    await page.getByText('人群 G1 · 20 人').waitFor();
    profile.push(await sample(page, 'transition-single'));
    if (mode === 'split') {
      assert.ok(profile.at(-1).resources.some(item => /\/transition-.*\.js$/.test(item.path)));
    }

    // 测试夹具：把登记替换为题目叙述的三组 canonical 数据（14+4+2=20，含延期/转段补修）
    const draftVersion = store.plan('PILOT-01').version;
    store.execute({ id: 'PILOT-01', request: 'CANONICAL-TRANSITION', version: draftVersion,
      action: 'transition', data: canonicalTransition() });

    await openTab(page, '停招过渡');
    await page.getByText('在读合计 20 / 原规模 20 人').waitFor();
    await page.getByText('人群 G2 · 4 人').waitFor();
    await page.getByText('人群 G3 · 2 人').waitFor();
    await page.getByText('实验物理 · 3 学分（补修）', { exact: true }).first().waitFor();
    await page.getByText('逐组闭环通过').waitFor();
    assert.equal(await page.getByText(/先修断档|学分超过/).count(), 0);
    await assertNoOverflow(page, 'transition-groups');
    profile.push(await sample(page, 'transition-groups'));

    // 走既有签署发布流程：两项签署 + 发布停招过渡版（发布版 2）
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('批准停招过渡与存量闭环');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 2', { exact: true }).waitFor();

    // 执行期阶段核销：G3 第 1 学期（补修实验物理）与 G1 第 3 学期（桥梁课信号与测量）
    await openTab(page, '停招过渡');
    await page.getByRole('button', { name: '核销 G3 第1学期' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    await openTab(page, '停招过渡');
    await page.getByText(/第 1 学期 · 已核销/).waitFor();
    await page.getByRole('button', { name: '核销 G1 第3学期' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();
    await openTab(page, '停招过渡');
    await page.getByText(/第 3 学期 · 已核销/).waitFor();
    await assertNoOverflow(page, 'settled');
    profile.push(await sample(page, 'settled'));

    // 生效供给核对：G3t1 退坡后第 1 学期全空；第 4 学期综合实验室仍为 G1+G3 的 LAB-B 16 人 1 班 8h
    await openTab(page, '生效供给');
    await page.getByLabel('资源类别').selectOption('lab');
    await page.getByLabel('学期').selectOption('1');
    await page.getByText(/基础实验室 · 已用 0h · 保留 14h · 余量 17h/).waitFor();
    await page.getByLabel('学期').selectOption('4');
    await page.getByText(/综合实验室 · 已用 8h · 保留 10h · 余量 12h/).waitFor();
    await page.getByRole('button', { name: '综合实验室', exact: true }).click();
    const poolDetail = page.locator('div.details').last();
    await poolDetail.getByText(/智能制造实验 · 1 个班 · 8h/).waitFor();
    await poolDetail.getByText(/人群 G1/).waitFor();
    await poolDetail.getByText(/人群 G3/).waitFor();
    await assertNoOverflow(page, 'supply-pool');
    profile.push(await sample(page, 'supply-pool'));

    // 回到该专业工作区，起草并行的后续年度改版候选（正常培养方案，基于冻结首版预填）
    await page.getByRole('button', { name: /^PILOT-01/ }).first().click();
    await page.getByRole('heading', { name: /PILOT-01 · 智能制造/ }).waitFor();
    await openTab(page, '培养安排');
    await page.getByText('起草后续年度改版候选').click();
    await page.getByLabel('招生人数', { exact: true }).fill('12');
    await page.getByRole('button', { name: '保存候选' }).click();
    await page.getByText('当前候选 v6 · 12 人').waitFor();
    await assertNoOverflow(page, 'future-draft');

    // 对在途改版完成两项签署；随后再核销 G2 第 2 学期，供给依据变动使旧签署失效
    await openTab(page, '签署发布');
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '停招过渡');
    await page.getByRole('button', { name: '核销 G2 第2学期' }).click();
    await page.getByText('已保存', { exact: true }).waitFor();

    await openTab(page, '签署发布');
    await page.getByText('签署依据已变化，需重新确认').first().waitFor();
    await assertNoOverflow(page, 'stale-signatures');
    // 按新供给重核并重签，后续改版方可发布为版本 3
    await sign(page, '培养审阅');
    await openTab(page, '签署发布');
    await sign(page, '资源审阅');
    await openTab(page, '签署发布');
    await page.getByLabel('发布说明').fill('后续年度课程改版核定');
    await page.getByRole('button', { name: '发布版本' }).click();
    await page.getByText('已发布版本 3', { exact: true }).waitFor();
    profile.push(await sample(page, 'future-published'));

    // 历史快照与跨版比较：1→2 必须呈现 20 → 0 与三组人群；2→3 呈现过渡→改版
    await openTab(page, '发布历史');
    await page.getByRole('button', { name: '版本 2', exact: true }).click();
    await page.getByRole('heading', { name: '版本 2 · 智能制造试点 · 停招过渡', exact: true }).waitFor();
    await page.getByText(/人群 G3 · 2 人/).waitFor();
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 2 → 3' }).waitFor();
    await page.getByText('招生 0 → 12 人', { exact: true }).waitFor();
    await page.getByLabel('基准版').selectOption('1');
    await page.getByLabel('对照版').selectOption('2');
    await page.getByRole('button', { name: '比较版本' }).click();
    await page.getByRole('heading', { name: '比较版本 1 → 2' }).waitFor();
    await page.getByText('招生 20 → 0 人', { exact: true }).waitFor();
    await page.getByText('停招过渡人群').waitFor();
    await page.getByText(/人群 G2 · 4 人/).waitFor();
    await page.getByRole('button', { name: '版本 1', exact: true }).click();
    await page.getByRole('heading', { name: '版本 1 · 智能制造试点', exact: true }).waitFor();
    await page.getByText('招生 20 人', { exact: true }).waitFor();
    await assertNoOverflow(page, 'history-compare');
    profile.push(await sample(page, 'history-compare'));

    assert.deepEqual(errors, []);
    return {
      mode, profile,
      outcomes: {
        editions: store.history('PILOT-01'),
        frozen1: store.edition('PILOT-01', 1),
        frozen2: store.edition('PILOT-01', 2),
        frozen3: store.edition('PILOT-01', 3),
        diff12: store.difference('PILOT-01', 1, 2),
        diff23: store.difference('PILOT-01', 2, 3),
        supplyTerm4: store.publishedTerm(4, 'lab'),
        settlements: store.settlements('PILOT-01').settlements,
        candidates: store.candidates({ limit: 24 })
      }
    };
  } finally {
    await context.close();
    const closed = once(server, 'close');
    server.close();
    await closed;
    store.close();
  }
}
