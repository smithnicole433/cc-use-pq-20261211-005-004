import { capacityChanges } from '../allocation/budget.js';

function placementMap(snapshot) {
  return new Map((snapshot.plan.offerings ?? []).map(item => [item.course, item.term]));
}

function transitionView(plan) {
  if (plan.mode !== 'transition') return null;
  return {
    baseEdition: plan.baseEdition,
    entrants: plan.entrants,
    groups: plan.groups.map(group => ({
      id: group.id,
      size: group.size,
      completed: group.completed.map(row => ({ course: row.course, term: row.term })),
      continuing: group.continuing.map(row => ({ course: row.course, term: row.term })),
      remedial: group.remedial.map(row => ({ course: row.course, term: row.term }))
    }))
  };
}

export function compareEditions(before, after) {
  const earlier = placementMap(before);
  const later = placementMap(after);
  const bothNormal = before.plan.mode !== 'transition' && after.plan.mode !== 'transition';
  const courses = bothNormal ? [...new Set([...earlier.keys(), ...later.keys()])].sort() : [];
  return {
    from: before.plan.edition, to: after.plan.edition,
    entrants: { before: before.plan.entrants, after: after.plan.entrants },
    mode: { before: before.plan.mode ?? 'normal', after: after.plan.mode ?? 'normal' },
    transition: { before: transitionView(before.plan), after: transitionView(after.plan) },
    foundation: {
      before: before.audit.degree.foundationCredits,
      after: after.audit.degree.foundationCredits
    },
    offerings: courses.flatMap(course => {
      const previous = earlier.get(course) ?? null;
      const next = later.get(course) ?? null;
      return previous === next ? [] : [{ course, before: previous, after: next }];
    }),
    resources: capacityChanges(before.audit.capacity, after.audit.capacity),
    portfolios: [before.audit.comparableEditions, after.audit.comparableEditions]
  };
}
