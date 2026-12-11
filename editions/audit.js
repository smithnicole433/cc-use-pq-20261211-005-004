import { createHash } from 'node:crypto';
import { degreeAudit } from '../curriculum/program.js';
import { transitionAudit } from '../curriculum/transition.js';
import { capacityChanges, resourceAuditUnits } from '../allocation/budget.js';
import { planDemandUnits } from '../allocation/demand.js';

export function inputFingerprint(plan, portfolio, supplyToken = null) {
  return createHash('sha256').update(JSON.stringify({
    plan: [plan.id, plan.version],
    portfolio: portfolio.map(record => [record.id, record.edition]),
    supply: supplyToken
  })).digest('hex');
}

export function auditCandidate(plan, portfolio, catalog, context = {}) {
  const settled = context.settled ?? new Set();
  const supplyToken = context.supplyToken ?? null;
  const unchanged = portfolio.filter(other => other.id !== plan.id);
  const degree = plan.mode === 'transition' ? transitionAudit(plan, catalog) : degreeAudit(plan, catalog);
  const portfolioUnits = portfolio.flatMap(item => planDemandUnits(item, settled));
  const baseline = resourceAuditUnits(portfolioUnits, catalog);
  const capacity = resourceAuditUnits([
    ...unchanged.flatMap(item => planDemandUnits(item, settled)),
    ...planDemandUnits(plan, new Set())
  ], catalog);
  return {
    fingerprint: inputFingerprint(plan, portfolio, supplyToken),
    degree,
    capacity,
    changes: capacityChanges(baseline, capacity),
    comparableEditions: portfolio.map(item => ({ program: item.id, edition: item.edition, entrants: item.entrants }))
  };
}

export function relevantSignatures(signatures, fingerprint) {
  return ['degree', 'capacity'].map(key => {
    const signature = signatures[key];
    return {
      key,
      recorded: signature ?? null,
      valid: Boolean(signature && signature.fingerprint === fingerprint)
    };
  });
}
