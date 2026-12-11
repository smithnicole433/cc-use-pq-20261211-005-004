import { terms, departmentNames } from '../curriculum/catalog.js';
import { planDemandUnits } from './demand.js';

const teachers = [
  ['math', 44, 20],
  ['systems', 50, 22],
  ['design', 43, 13]
];

const laboratories = [
  ['basic', 31, 14, '基础实验室'],
  ['advanced', 30, 10, '综合实验室'],
  ['compute', 35, 12, '计算实验室']
];

export function capacityCalendar() {
  return terms.flatMap(term => [
    ...teachers.map(([id, limit, protectedHours]) => ({
      type: 'teacher', id, title: departmentNames[id], limit, protectedHours, term
    })),
    ...laboratories.map(([id, limit, protectedHours, title]) => ({
      type: 'lab', id, title, limit, protectedHours, term
    }))
  ]);
}

function compareEntries(left, right) {
  return left.program.localeCompare(right.program, 'en')
    || String(left.group ?? '').localeCompare(String(right.group ?? ''), 'en');
}

export function groupedDemand(units, catalog) {
  const groups = new Map();
  for (const unit of units) {
    const course = catalog.byId(unit.course);
    const key = [unit.term, unit.course, course.shareable ? 'shared' : unit.owner].join('/');
    if (!groups.has(key)) {
      groups.set(key, { course, term: unit.term, entries: [] });
    }
    groups.get(key).entries.push({
      program: unit.owner,
      ...(unit.group ? { group: unit.group } : {}),
      entrants: unit.entrants
    });
  }
  return [...groups.values()].map(({ course, term, entries }) => {
    entries.sort(compareEntries);
    const entrants = entries.reduce((total, member) => total + member.entrants, 0);
    const sections = Math.ceil(entrants / course.seats);
    return {
      course: course.id,
      title: course.title,
      term,
      department: course.department,
      lab: course.lab,
      entrants,
      sections,
      seats: sections * course.seats,
      teachingHours: sections * course.teachingHours,
      labHours: sections * course.labHours,
      entries
    };
  }).sort((left, right) => left.term - right.term || left.course.localeCompare(right.course, 'en')
     || left.entries[0].program.localeCompare(right.entries[0].program, 'en'));
}

function groupedOfferings(programs, catalog) {
  const units = programs.flatMap(program => planDemandUnits(program, new Set()));
  return groupedDemand(units, catalog);
}

function budgetKey(type, id, term) {
  return [type, id, term].join('/');
}

function recordUsage(rows, group, type, id, hours) {
  const budget = rows.get(budgetKey(type, id, group.term));
  budget.hours += hours;
  budget.uses.push({
    course: group.course, sections: group.sections, hours,
    members: [...new Set(group.entries.map(entry => entry.program))]
  });
}

export function resourceAuditUnits(units, catalog) {
  const rooms = new Map(capacityCalendar().map(entry => [
    budgetKey(entry.type, entry.id, entry.term), { ...entry, hours: 0, uses: [] }
  ]));
  const offerings = groupedDemand(units, catalog);
  for (const group of offerings) {
    recordUsage(rooms, group, 'teacher', group.department, group.teachingHours);
    if (group.lab) recordUsage(rooms, group, 'lab', group.lab, group.labHours);
  }
  const budgets = [...rooms.values()].map(row => ({
    ...row,
    available: row.limit - row.protectedHours,
    remaining: row.limit - row.protectedHours - row.hours
  }));
  const overbooked = budgets.filter(row => row.remaining < 0).map(row => ({
    code: 'CAPACITY', type: row.type, pool: row.id, term: row.term,
    demand: row.hours, available: row.available, excess: -row.remaining
  }));
  return { offerings, budgets, overbooked, passed: overbooked.length === 0 };
}

export function resourceAudit(programs, catalog) {
  return resourceAuditUnits(programs.flatMap(program => planDemandUnits(program, new Set())), catalog);
}

function demandKey(row) {
  return [row.type, row.id, row.term].join('/');
}

export function capacityChanges(before, after) {
  const previous = new Map(before.budgets.map(row => [demandKey(row), row]));
  return after.budgets.flatMap(row => {
    const prior = previous.get(demandKey(row));
    if (row.hours === prior.hours) return [];
    return [{
      pool: row.title, type: row.type, term: row.term, id: row.id,
      before: prior.hours, after: row.hours, available: row.available,
      remainingBefore: prior.remaining, remainingAfter: row.remaining
    }];
  });
}
