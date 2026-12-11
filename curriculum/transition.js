import { assertFact, label, number } from './input.js';
import { terms } from './catalog.js';

export const maxGroups = 12;
export const maxGroupSize = 240;

function courseRow(raw, labelName, basePlacement) {
  if (typeof raw === 'string') {
    const course = raw;
    assertFact(/^[A-Z][A-Z0-9-]{1,23}$/.test(course), 'IDENTIFIER', labelName + '课程编号格式有误');
    const term = basePlacement?.get(course);
    assertFact(term !== undefined, 'TRANSITION_COURSE_TERM', labelName + '缺少开设学期');
    return { course, term };
  }
  assertFact(raw && typeof raw === 'object' && !Array.isArray(raw), 'FIELDS', labelName + '须为课程行');
  const course = raw.course ?? raw.courseId ?? raw.id;
  assertFact(typeof course === 'string' && /^[A-Z][A-Z0-9-]{1,23}$/.test(course),
    'IDENTIFIER', labelName + '课程编号格式有误');
  const rawTerm = raw.term ?? raw.semester ?? raw.openTerm ?? raw.originalTerm;
  const term = rawTerm === undefined || rawTerm === null || rawTerm === ''
    ? basePlacement?.get(course) : number(rawTerm, labelName + '学期', 1, 6);
  assertFact(term !== undefined, 'TRANSITION_COURSE_TERM', labelName + '缺少开设学期');
  return { course, term };
}

function courseList(value, name, basePlacement) {
  assertFact(Array.isArray(value), 'TRANSITION_LIST', name + '须为课程数组');
  return value.map((row, index) => courseRow(row, name + '第' + (index + 1) + '行', basePlacement));
}

function normalizeGroup(raw, index, catalog, basePlacement, baseEntrants) {
  assertFact(raw && typeof raw === 'object' && !Array.isArray(raw),
    'TRANSITION_GROUP', '第 ' + (index + 1) + ' 组在读人群格式有误');
  const idValue = raw.id ?? raw.key ?? raw.group ?? raw.groupId ?? raw.name ?? ('G' + (index + 1));
  const id = label(String(idValue), '人群编号', 24);
  const size = number(raw.size ?? raw.count ?? raw.entrants ?? raw.students ?? raw.headcount ?? raw.people,
    '人群人数', 1, maxGroupSize);

  const completed = courseList(raw.completed ?? raw.completedCourses ?? raw.done ?? raw.finished ?? [],
    '人群 ' + id + ' 已修毕课程', basePlacement);
  const continuing = courseList(raw.continuing ?? raw.pending ?? raw.continue ?? raw.advanced
    ?? raw.highYear ?? raw.ongoing ?? [], '人群 ' + id + ' 待修续修课程', null);
  const remedial = courseList(raw.remedial ?? raw.remedies ?? raw.makeup ?? raw.makeups
    ?? raw.remedialCourses ?? raw.retake ?? [], '人群 ' + id + ' 补修课程', null);

  for (const row of [...completed, ...continuing, ...remedial]) catalog.byId(row.course);

  for (const row of completed) {
    assertFact(basePlacement.has(row.course), 'COMPLETED_NOT_IN_BASE',
      '人群 ' + id + ' 声明的已修课程 ' + row.course + ' 不在原生效版本课表中',
      { group: id, course: row.course });
  }

  const seen = new Set();
  for (const row of [...completed, ...continuing, ...remedial]) {
    assertFact(!seen.has(row.course), 'GROUP_COURSE_DUPLICATE',
      '人群 ' + id + ' 中课程 ' + row.course + ' 重复声明', { group: id, course: row.course });
    seen.add(row.course);
  }
  assertFact(continuing.length + remedial.length >= 1, 'GROUP_EMPTY_PATH',
    '人群 ' + id + ' 至少安排一门待修续修或补修课程', { group: id });

  const sortRows = rows => [...rows].sort((a, b) => a.term - b.term || a.course.localeCompare(b.course, 'en'));
  return { id, size, completed: sortRows(completed), continuing: sortRows(continuing), remedial: sortRows(remedial) };
}

export function normalizeTransitionData(data, catalog, basePlan, baseEdition) {
  assertFact(data && typeof data === 'object' && !Array.isArray(data), 'FIELDS', '停招过渡登记');
  const rawGroups = data.groups ?? data.cohorts ?? data.populations;
  assertFact(Array.isArray(rawGroups) && rawGroups.length >= 1 && rawGroups.length <= maxGroups,
    'TRANSITION_GROUPS', '停招过渡须录入 1 至 ' + maxGroups + ' 组在读人群');
  const basePlacement = new Map((basePlan.offerings ?? []).map(row => [row.course, row.term]));
  const groups = rawGroups.map((raw, index) =>
    normalizeGroup(raw, index, catalog, basePlacement, basePlan.entrants));

  const ids = new Set();
  let total = 0;
  for (const group of groups) {
    assertFact(!ids.has(group.id), 'GROUP_ID_DUPLICATE', '人群编号重复：' + group.id, { group: group.id });
    ids.add(group.id);
    total += group.size;
  }
  assertFact(total <= basePlan.entrants, 'GROUP_SUM_EXCEEDS',
    '各在读人群人数之和 ' + total + ' 超过原生效版本招生规模 ' + basePlan.entrants + ' 人',
    { total, capacity: basePlan.entrants });

  const title = data.title === undefined || data.title === null || data.title === ''
    ? basePlan.title + ' · 停招过渡' : label(data.title, '过渡方案名称', 80);
  return { mode: 'transition', title, entrants: 0, baseEdition, groups };
}

function issue(code, details) {
  return { code, ...details };
}

export function transitionAudit(transition, catalog) {
  const evidence = [];
  const groupReports = [];
  const coverage = new Map();

  for (const group of transition.groups) {
    for (const row of [...group.completed, ...group.continuing, ...group.remedial]) {
      if (!coverage.has(row.course)) coverage.set(row.course, catalog.byId(row.course));
    }
    const completedTerm = new Map(group.completed.map(row => [row.course, row.term]));
    const scheduled = [...group.continuing, ...group.remedial];
    const scheduledTerm = new Map(scheduled.map(row => [row.course, row.term]));

    const buckets = terms.map(term => ({ term, credits: 0, courses: [] }));
    for (const row of scheduled) {
      const course = catalog.byId(row.course);
      const bucket = buckets[row.term - 1];
      bucket.credits += course.credits;
      bucket.courses.push({ ...course, term: row.term,
        kind: group.continuing.some(item => item.course === row.course) ? 'continue' : 'remedial' });
    }
    for (const bucket of buckets) {
      if (bucket.credits > 12) {
        evidence.push(issue('TRANSITION_TERM_CREDITS',
          { group: group.id, term: bucket.term, credits: bucket.credits, max: 12 }));
      }
    }

    const issues = [];
    for (const row of scheduled) {
      const course = catalog.byId(row.course);
      for (const prerequisite of course.requires) {
        const doneTerm = completedTerm.get(prerequisite);
        if (doneTerm !== undefined) {
          if (doneTerm >= row.term) {
            issues.push(issue('TRANSITION_PREREQ_ORDER', {
              group: group.id, course: course.id, prerequisite, term: row.term,
              basis: 'completed', completedTerm: doneTerm
            }));
          }
          continue;
        }
        const arrangedTerm = scheduledTerm.get(prerequisite);
        if (arrangedTerm !== undefined && arrangedTerm < row.term) continue;
        if (arrangedTerm !== undefined) {
          issues.push(issue('TRANSITION_PREREQ_ORDER', {
            group: group.id, course: course.id, prerequisite, term: row.term,
            basis: 'transition', prerequisiteTerm: arrangedTerm
          }));
        } else {
          issues.push(issue('TRANSITION_PREREQ_GAP', {
            group: group.id, course: course.id, prerequisite, term: row.term
          }));
        }
      }
    }
    evidence.push(...issues);
    groupReports.push({
      id: group.id, size: group.size,
      terms: buckets.filter(bucket => bucket.courses.length),
      issues
    });
  }

  let foundationCredits = 0;
  let practiceCredits = 0;
  const foundationDepartments = new Set();
  for (const course of coverage.values()) {
    if (course.kind === 'basis') {
      foundationCredits += course.credits;
      foundationDepartments.add(course.department);
    }
    if (course.kind === 'practice') practiceCredits += course.credits;
  }

  return {
    passed: evidence.length === 0,
    evidence,
    groups: groupReports,
    totalStudents: transition.groups.reduce((sum, group) => sum + group.size, 0),
    foundationCredits,
    practiceCredits,
    foundationDepartments: [...foundationDepartments]
  };
}

export function transitionIssueText(item, names) {
  const course = names?.get(item.course) ?? item.course;
  const prerequisite = names?.get(item.prerequisite) ?? item.prerequisite;
  switch (item.code) {
    case 'TRANSITION_PREREQ_GAP':
      return '人群 ' + item.group + '：' + course + '（第 ' + item.term + ' 学期）缺少先修 ' + prerequisite
        + '，既未声明已修毕也未在更早学期补修/续修';
    case 'TRANSITION_PREREQ_ORDER':
      if (item.basis === 'completed') {
        return '人群 ' + item.group + '：' + prerequisite + ' 原修于第 ' + item.completedTerm
          + ' 学期，不早于 ' + course + ' 的第 ' + item.term + ' 学期';
      }
      return '人群 ' + item.group + '：' + prerequisite + ' 安排在第 ' + item.prerequisiteTerm
        + ' 学期，不早于 ' + course + ' 的第 ' + item.term + ' 学期';
    case 'TRANSITION_TERM_CREDITS':
      return '人群 ' + item.group + ' 第 ' + item.term + ' 学期续修与补修合并 ' + item.credits
        + ' 学分，超过每学期 12 学分上限';
    default:
      return item.code;
  }
}
