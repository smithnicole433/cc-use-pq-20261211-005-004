import { createHash } from 'node:crypto';

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, data]) => [key, sortKeys(data)]));
  }
  return value;
}

export function settlementKey(row) {
  return [row.id, row.edition, row.group ?? row.group_id, row.term].join('|');
}

export function settledSet(rows) {
  return new Set(rows.map(settlementKey));
}

// A demand unit is one group's (or a normal program's) enrollment in one course at one term.
// Settled group-stages are removed so capacity is released progressively.
export function planDemandUnits(plan, settled = new Set()) {
  if (plan.mode === 'transition') {
    const units = [];
    for (const group of plan.groups ?? []) {
      for (const row of [...(group.continuing ?? []), ...(group.remedial ?? [])]) {
        if (settled.has([plan.id, plan.edition, group.id, row.term].join('|'))) continue;
        units.push({
          owner: plan.id, edition: plan.edition, group: group.id,
          course: row.course, term: row.term, entrants: group.size
        });
      }
    }
    return units;
  }
  return (plan.offerings ?? []).map(row => ({
    owner: plan.id, edition: plan.edition, group: null,
    course: row.course, term: row.term, entrants: plan.entrants
  }));
}

export function effectiveUnits(portfolio, settlementRows) {
  const settled = settledSet(settlementRows);
  return portfolio.flatMap(plan => planDemandUnits(plan, settled));
}

export function supplyToken(units) {
  return createHash('sha256').update(JSON.stringify(sortKeys(units))).digest('hex');
}
