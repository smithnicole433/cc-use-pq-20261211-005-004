import { number, select } from '../curriculum/input.js';
import { departmentNames } from '../curriculum/catalog.js';
import { resourceAuditUnits } from './budget.js';

const modes = ['all', 'teacher', 'lab'];

function termDemand(audit, term, type) {
  return audit.budgets.filter(row => row.term === term
    && (type === 'all' || row.type === type)).map(row => ({
    id: row.id,
    title: row.title,
    type: row.type,
    available: row.available,
    reserved: row.protectedHours,
    committed: row.hours,
    remaining: row.remaining,
    programCount: new Set(row.uses.flatMap(use => use.members)).size
  }));
}

function roster(portfolio, units, catalog, term) {
  const departmentFor = new Map(catalog.inDependencyOrder().map(course => [course.id, course.department]));
  const byOwner = new Map();
  for (const unit of units) {
    if (unit.term !== term) continue;
    if (!byOwner.has(unit.owner)) {
      byOwner.set(unit.owner, { departments: new Set(), groups: new Map() });
    }
    const entry = byOwner.get(unit.owner);
    entry.departments.add(departmentFor.get(unit.course));
    if (unit.group) {
      entry.groups.set(unit.group, unit.entrants);
    }
  }
  return portfolio.flatMap(program => {
    const entry = byOwner.get(program.id);
    if (!entry) return [];
    const transition = program.mode === 'transition';
    const groupRows = [...entry.groups.entries()].map(([id, entrants]) => ({ id, entrants }));
    return [{
      id: program.id, title: program.title, edition: program.edition,
      entrants: transition ? groupRows.reduce((sum, group) => sum + group.entrants, 0) : program.entrants,
      mode: transition ? 'transition' : 'normal',
      ...(transition ? { groups: groupRows } : {}),
      departments: [...entry.departments].map(id => departmentNames[id])
    }];
  });
}

export function portfolioTerm(portfolio, units, catalog, term = 1, type = 'all') {
  number(term, '供给学期', 1, 6);
  select(type, modes, '资源类别');
  const audit = resourceAuditUnits(units, catalog);
  const budgets = termDemand(audit, term, type);
  return {
    term,
    type,
    budgets,
    portfolio: roster(portfolio, units, catalog, term)
  };
}

export function portfolioPool(portfolio, units, catalog, term, type, id) {
  const summary = portfolioTerm(portfolio, units, catalog, term, type);
  const budget = summary.budgets.find(item => item.id === id);
  if (!budget) return undefined;
  const audit = resourceAuditUnits(units, catalog);
  const key = budget.type === 'teacher' ? 'department' : 'lab';
  const rows = audit.offerings.filter(group => group.term === term && group[key] === id).map(group => ({
    course: group.course, title: group.title, entries: group.entries, sections: group.sections,
    seats: group.seats, hours: key === 'lab' ? group.labHours : group.teachingHours
  }));
  return { term, budget, offerings: rows };
}
