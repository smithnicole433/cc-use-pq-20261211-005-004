import { button, el, labeled, listing } from '../elements.js';

const MAX_GROUPS = 12;

function issueText(item, names) {
  const course = names.get(item.course) ?? item.course;
  const prerequisite = names.get(item.prerequisite) ?? item.prerequisite;
  switch (item.code) {
    case 'TRANSITION_PREREQ_GAP':
      return '人群 ' + item.group + '：' + course + '（第 ' + item.term + ' 学期）缺少先修 ' + prerequisite
        + '，未声明已修毕，也未在更早学期排入';
    case 'TRANSITION_PREREQ_ORDER':
      return item.basis === 'completed'
        ? '人群 ' + item.group + '：' + prerequisite + ' 原修第 ' + item.completedTerm + ' 学期，不早于 '
          + course + ' 的第 ' + item.term + ' 学期'
        : '人群 ' + item.group + '：' + prerequisite + ' 排在第 ' + item.prerequisiteTerm
          + ' 学期，不早于 ' + course + ' 的第 ' + item.term + ' 学期';
    case 'TRANSITION_TERM_CREDITS':
      return '人群 ' + item.group + ' 第 ' + item.term + ' 学期合并 ' + item.credits + ' 学分，超过 12 学分上限';
    default:
      return item.code;
  }
}

function courseOptions(catalog, current) {
  const select = el('select');
  for (const course of catalog) {
    const option = el('option', course.id + ' · ' + course.title);
    option.value = course.id;
    select.append(option);
  }
  if (current) select.value = current;
  select.required = true;
  return select;
}

function courseRow(catalog, item = { course: catalog[0].id, term: 1 }, labelName) {
  const row = el('div', undefined, 'course-row');
  const course = courseOptions(catalog, item.course);
  const term = el('input');
  term.type = 'number';
  term.name = 'term';
  term.min = '1';
  term.max = '6';
  term.value = String(item.term ?? 1);
  term.required = true;
  const remove = button('移除', () => {
    if (row.parentElement.children.length > 1) row.remove();
  });
  row.append(labeled(labelName + '课程', course), labeled('开设学期', term), remove);
  return row;
}

function courseBlock(catalog, kind, title, rows, labelName) {
  const block = el('div', undefined, 'course-block');
  block.dataset.kind = kind;
  block.append(el('p', title, 'block-title'));
  const list = el('div', undefined, 'course-rows');
  for (const item of rows) list.append(courseRow(catalog, item, labelName));
  const add = button('添加' + title, () => {
    list.append(courseRow(catalog, undefined, labelName));
  });
  add.type = 'button';
  block.append(list, add);
  return block;
}

function groupCard(catalog, group, index) {
  const card = el('div', undefined, 'group-card');
  card.dataset.groupCard = String(index);
  const id = el('input');
  id.type = 'text';
  id.maxLength = 24;
  id.value = group?.id ?? 'G' + (index + 1);
  id.required = true;
  const size = el('input');
  size.type = 'number';
  size.min = '1';
  size.max = '240';
  size.value = String(group?.size ?? 1);
  size.required = true;
  const remove = button('移除人群', () => {
    if (card.parentElement.querySelectorAll('[data-group-card]').length > 1) card.remove();
  });
  remove.type = 'button';
  const head = el('div', undefined, 'group-head');
  head.append(labeled('人群编号', id), labeled('在读人数', size), remove);
  card.append(head);
  card.append(
    courseBlock(catalog, 'completed', '原版已修毕', group?.completed ?? [], '已修'),
    courseBlock(catalog, 'continuing', '待修续修', group?.continuing ?? [], '续修'),
    courseBlock(catalog, 'remedial', '补修课程', group?.remedial ?? [], '补修'));
  return card;
}

function collectGroup(card) {
  const pick = kind => [...card.querySelector('[data-kind="' + kind + '"] .course-rows')
    .querySelectorAll('.course-row')].map(row => ({
      course: row.querySelector('select').value,
      term: Number(row.querySelector('input[type=number]').value)
    }));
  return {
    id: card.querySelector('input[type=text]').value.trim(),
    size: Number(card.querySelector('input[type=number]').value),
    completed: pick('completed'),
    continuing: pick('continuing'),
    remedial: pick('remedial')
  };
}

function editor(catalog, initialGroups, onSubmit) {
  const wrap = el('div');
  const cards = el('div');
  const groups = initialGroups.length ? initialGroups : [undefined];
  groups.forEach((group, index) => cards.append(groupCard(catalog, group, index)));
  const addGroup = button('添加在读人群', () => {
    if (cards.querySelectorAll('[data-group-card]').length >= MAX_GROUPS) return;
    cards.append(groupCard(catalog, undefined, cards.querySelectorAll('[data-group-card]').length));
  });
  addGroup.type = 'button';
  const form = el('form');
  const submit = el('button', '保存过渡登记');
  submit.type = 'submit';
  const status = el('output');
  status.className = '';
  form.append(cards, addGroup, submit, status);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const payloadGroups = [...cards.querySelectorAll('[data-group-card]')].map(collectGroup);
    submit.disabled = true;
    status.className = '';
    status.textContent = '正在提交过渡登记';
    try {
      await onSubmit({ groups: payloadGroups });
      status.textContent = '已保存';
    } catch (error) {
      status.className = 'problem';
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
  wrap.append(form);
  return wrap;
}

function renderCandidate(data, names, context) {
  const candidate = data.candidate;
  const pane = el('div');
  const audit = candidate.audit;
  const summary = el('div', undefined, 'facts');
  summary.append(
    el('span', '新生招生登记 0 人', 'fact'),
    el('span', '在读合计 ' + audit.totalStudents + ' / 原规模 ' + data.base.entrants + ' 人', 'fact'),
    el('span', audit.passed ? '逐组闭环通过' : '闭环问题 ' + audit.evidence.length + ' 项',
      'fact' + (audit.passed ? '' : ' problem')));
  pane.append(el('h3', '在读续修与补修人群'), summary);

  for (const group of audit.groups) {
    const card = el('div', undefined, 'group-card');
    card.append(el('h4', '人群 ' + group.id + ' · ' + group.size + ' 人'));
    for (const bucket of group.terms) {
      const items = bucket.courses.map(course => course.title + ' · ' + course.credits + ' 学分'
        + (course.kind === 'remedial' ? '（补修）' : '（续修）'));
      card.append(el('p', '第 ' + bucket.term + ' 学期 · 合并 ' + bucket.credits + ' 学分', 'block-title'),
        listing(items));
    }
    if (group.issues.length) {
      card.append(listing(group.issues.map(issue => issueText(issue, names)), 'records problem'));
    } else {
      card.append(el('p', '先修链路闭合，单学期学分未超限。', 'muted'));
    }
    pane.append(card);
  }

  if (audit.evidence.length) {
    pane.append(el('p', '存在先修断档、倒置或学分超限：培养审阅无法签署，发布将被拦截。', 'problem'));
  } else {
    pane.append(el('p', '请到「签署发布」依次完成培养审阅与资源审阅，然后签署发布停招过渡版。', 'muted'));
  }

  const details = el('details');
  details.append(el('summary', '登记 / 修改在读人群'));
  details.append(editor(data.catalog, candidate.groups, payload =>
    context.submit('transition', { title: candidate.title, baseEdition: candidate.baseEdition, ...payload },
      data.version)));
  pane.append(details);
  return pane;
}

function renderExecution(data, context) {
  const release = data.release;
  const settled = new Set(data.settlements.map(row => row.group + '|' + row.term));
  const pane = el('div');
  pane.append(el('h3', '过渡执行 · 阶段修毕核销'));
  pane.append(el('p', '停招过渡发布版 ' + release.edition + ' 已生效；按人群学期核销已完成教学的阶段，对应容量按期退坡。核销不会改动已冻结的发布快照。', 'muted'));
  for (const group of release.groups ?? []) {
    const stages = [...new Map(
      [...group.continuing, ...group.remedial].map(row => [row.term, row.term])
    ).keys()].sort((a, b) => a - b);
    const card = el('div', undefined, 'group-card');
    card.append(el('h4', '人群 ' + group.id + ' · ' + group.size + ' 人'));
    for (const term of stages) {
      const row = el('div', undefined, 'stage-row');
      const done = data.settlements.find(item => item.group === group.id && item.term === term);
      if (done) {
        row.append(el('span', '第 ' + term + ' 学期 · 已核销', 'stage-done'),
          el('small', done.stamp, 'muted'));
      } else {
        const label = el('span', '第 ' + term + ' 学期教学已完成？');
        const btn = button('核销 ' + group.id + ' 第' + term + '学期', async () => {
          btn.disabled = true;
          try {
            await context.submit('settle', { edition: release.edition, group: group.id, term }, data.version);
          } catch (error) {
            btn.disabled = false;
            row.querySelector('.stage-status')?.remove();
            const status = el('p', error.message, 'problem stage-status');
            row.append(status);
          }
        });
        row.append(label, btn);
      }
      card.append(row);
    }
    pane.append(card);
  }
  pane.append(el('p', '核销或过渡发版引起共享课合班边界、资源余量变化后，所有未发布候选依赖旧供给的签署会自动失效，需重新审阅。', 'muted'));
  return pane;
}

export async function render(context) {
  const data = await context.get('transition');
  const names = new Map((data.catalog ?? []).map(course => [course.id, course.title]));
  const pane = el('section', undefined, 'pane');
  pane.append(el('h2', '停招过渡'));

  if (data.release.edition === 0 && !data.candidate) {
    pane.append(el('p', '该方案还没有任何已生效发布版本，不能直接登记零生源停招过渡。请先完成并发布一个正常培养方案，再基于其上一版登记在读人群。', 'problem'));
    return pane;
  }

  if (data.base) {
    pane.append(el('p', '基准：发布版 ' + data.base.edition + '《' + data.base.title
      + '》· 原招生规模 ' + data.base.entrants + ' 人；新生招生登记为 0。', 'muted'));
  }

  if (data.candidate) pane.append(renderCandidate(data, names, context));

  if (data.release.mode === 'transition') pane.append(renderExecution(data, context));

  if (!data.candidate && data.release.mode !== 'transition' && data.base) {
    pane.append(el('h3', '发起停招过渡候选'));
    pane.append(el('p', '录入一至多组基于发布版 ' + data.base.edition + ' 的在读续修与补修人群；各组人数之和不得超过 '
      + data.base.entrants + ' 人，并逐组核验收尾路径。', 'muted'));
    const initial = partitionBase(data.base);
    pane.append(editor(data.catalog, initial, payload =>
      context.submit('transition', { baseEdition: data.base.edition, ...payload }, data.version)));
  }

  return pane;
}

function partitionBase(base) {
  const offerings = base.offerings ?? [];
  const low = offerings.filter(row => row.term <= 2).map(row => ({ course: row.course, term: row.term }));
  const high = offerings.filter(row => row.term >= 3).map(row => ({ course: row.course, term: row.term }));
  return [{ id: 'G1', size: base.entrants ?? 1, completed: low, continuing: high, remedial: [] }];
}
