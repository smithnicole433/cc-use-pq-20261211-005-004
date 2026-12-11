const initial = [
  ['MATH-A', 1], ['PHY-A', 1], ['MATH-B', 2], ['MATE-A', 2],
  ['SIGNAL-A', 3], ['LAB-B', 4]
];

export function manufacturing(entrants = 20) {
  return { title: '智能制造试点', entrants, offerings: initial.map(([course, term]) => ({ course, term })) };
}

export function alternative(entrants = 14) {
  const plan = manufacturing(entrants);
  return { ...plan, title: '柔性器件方向', offerings: plan.offerings.map(item =>
    item.course === 'LAB-B' ? { ...item, course: 'LAB-C', term: 5 } : item) };
}

// 二十名在读生拆为三组：14 人标准续修、4 人延期补修实验物理、2 人转段补修。
// 人数合计恰好等于首版招生规模 20；每条收尾路径都在逐组核验下闭合。
export function canonicalTransition() {
  return {
    title: '智能制造试点 · 停招过渡',
    baseEdition: 1,
    groups: [
      {
        id: 'G1', size: 14,
        completed: [
          { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
          { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 }
        ],
        continuing: [{ course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }],
        remedial: []
      },
      {
        id: 'G2', size: 4,
        completed: [{ course: 'MATH-A', term: 1 }, { course: 'MATH-B', term: 2 }],
        continuing: [
          { course: 'MATE-A', term: 3 }, { course: 'SIGNAL-A', term: 4 }, { course: 'LAB-B', term: 5 }
        ],
        remedial: [{ course: 'PHY-A', term: 2 }]
      },
      {
        id: 'G3', size: 2,
        completed: [{ course: 'MATH-A', term: 1 }],
        continuing: [
          { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 },
          { course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }
        ],
        remedial: [{ course: 'PHY-A', term: 1 }]
      }
    ]
  };
}

// 单组、可直接在界面预填的最小闭合过渡：低年级四门已修毕，高年级两门续修。
export function simpleTransition(entrants = 20) {
  return {
    title: '智能制造试点 · 停招过渡',
    baseEdition: 1,
    groups: [{
      id: 'G1', size: entrants,
      completed: [
        { course: 'MATH-A', term: 1 }, { course: 'PHY-A', term: 1 },
        { course: 'MATH-B', term: 2 }, { course: 'MATE-A', term: 2 }
      ],
      continuing: [{ course: 'SIGNAL-A', term: 3 }, { course: 'LAB-B', term: 4 }],
      remedial: []
    }]
  };
}

export function signAndPublish(store, id, prefix, note) {
  const { fingerprint, version } = store.review(id);
  for (const key of ['degree', 'capacity']) {
    store.execute({ id, version, request: prefix + key.toUpperCase(), action: 'sign',
      data: { key, note: '样本审阅', fingerprint } });
  }
  store.execute({ id, version, request: prefix + 'PUBLISH', action: 'publish', data: { note } });
}

export function seed(store, count = 31) {
  if (store.candidates({ limit: 1 }).plans.length) return;
  store.execute({ id: 'PILOT-01', version: 0, request: 'DEMO-FIRST', action: 'create', data: manufacturing() });
  signAndPublish(store, 'PILOT-01', 'DEMO-A-', '批准首版培养方案');
  for (let i = 1; i <= count; i++) {
    const suffix = String(i).padStart(2, '0');
    const id = 'TRACK-' + suffix;
    const plan = alternative(7 + (i % 24));
    store.execute({ id, version: 0, request: 'DEMO-' + suffix, action: 'create',
      data: { ...plan, title: plan.title + ' ' + suffix } });
  }
}

// 在默认演示种子（PILOT-01 首版 20 人已发布）之上，补一套停招过渡执行态：
// 三组人群发布为版本 2，并核销 G3 第 1 学期、G1 第 3 学期两个阶段。
export function seedTransitionDemo(store) {
  if (store.history('PILOT-01').some(row => row.mode === 'transition')) return;
  const version = store.plan('PILOT-01').version;
  store.execute({ id: 'PILOT-01', version, request: 'DEMO-T-REGISTER',
    action: 'transition', data: canonicalTransition() });
  signAndPublish(store, 'PILOT-01', 'DEMO-T-', '批准停招过渡与存量闭环');
  store.execute({ id: 'PILOT-01', request: 'DEMO-T-SETTLE-G3T1', version: 0,
    action: 'settle', data: { edition: 2, group: 'G3', term: 1 } });
  store.execute({ id: 'PILOT-01', request: 'DEMO-T-SETTLE-G1T3', version: 0,
    action: 'settle', data: { edition: 2, group: 'G1', term: 3 } });
}
