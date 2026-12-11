import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { buildCatalog } from '../curriculum/catalog.js';
import { fields, identifier, label, lookup, number, select, conflict, assertFact } from '../curriculum/input.js';
import { degreeAudit, normalizeProgram } from '../curriculum/program.js';
import { normalizeTransitionData, transitionAudit } from '../curriculum/transition.js';
import { auditCandidate, relevantSignatures } from './audit.js';
import { compareEditions } from './compare.js';
import { portfolioPool, portfolioTerm } from '../allocation/portfolio.js';
import { effectiveUnits, settledSet, supplyToken } from '../allocation/demand.js';

const schema = `
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=4000;
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, version INTEGER NOT NULL, release INTEGER NOT NULL, draft TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS editions (
    id TEXT NOT NULL REFERENCES plans(id), edition INTEGER NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY(id,edition)
  );
  CREATE TABLE IF NOT EXISTS actions (
    request TEXT PRIMARY KEY, digest TEXT NOT NULL, id TEXT NOT NULL REFERENCES plans(id),
    stamp TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS plan_actions ON actions(id, stamp);
  CREATE TABLE IF NOT EXISTS settlements (
    id TEXT NOT NULL REFERENCES plans(id),
    edition INTEGER NOT NULL,
    group_id TEXT NOT NULL,
    term INTEGER NOT NULL,
    stamp TEXT NOT NULL,
    PRIMARY KEY(id,edition,group_id,term)
  );
`;

const actionNames = ['create', 'revise', 'sign', 'publish', 'transition', 'settle'];

const actionAliases = {
  transition: 'transition',
  registerTransition: 'transition',
  'register-transition': 'transition',
  startTransition: 'transition',
  'start-transition': 'transition',
  suspend: 'transition',
  suspension: 'transition',
  stop: 'transition',
  stopEnrollment: 'transition',
  'stop-enrollment': 'transition',
  halt: 'transition',
  settle: 'settle',
  writeoff: 'settle',
  writeOff: 'settle',
  'write-off': 'settle',
  'write_off': 'settle',
  stageSettle: 'settle',
  'stage-settle': 'settle',
  completeStage: 'settle',
  'complete-stage': 'settle',
  核销: 'settle',
  阶段核销: 'settle'
};

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, data]) => [key, sortKeys(data)]));
  }
  return value;
}

function commandDigest(input) {
  return createHash('sha256').update(JSON.stringify(sortKeys(input))).digest('hex');
}

function brief({ id, version, edition, title, entrants, offerings, groups, signatures, mode }) {
  const courseCount = Array.isArray(offerings)
    ? offerings.length
    : Array.isArray(groups)
      ? groups.reduce((total, group) => total + group.completed.length + group.continuing.length + group.remedial.length, 0)
      : 0;
  return {
    id, version, edition, title, entrants, courseCount, signed: Object.keys(signatures ?? {}).length,
    ...(mode === 'transition' ? { transition: true } : {})
  };
}

export class Store {
  constructor(path, clock = () => new Date()) {
    this.db = new DatabaseSync(path);
    this.db.exec(schema);
    this.clock = clock;
    this.catalog = buildCatalog();
  }

  close() {
    this.db.close();
  }

  raw(id) {
    const row = this.db.prepare('SELECT draft FROM plans WHERE id=?').get(id);
    return row ? JSON.parse(row.draft) : undefined;
  }

  plan(id) {
    return lookup(this.raw(identifier(id, '方案编号')), '培养方案');
  }

  portfolio() {
    return this.db.prepare(`
      SELECT e.snapshot FROM plans p JOIN editions e ON e.id=p.id AND e.edition=p.release
      ORDER BY p.id
    `).all().map(row => JSON.parse(row.snapshot).plan);
  }

  settlementRows(id) {
    if (id === undefined) {
      return this.db.prepare('SELECT id,edition,group_id AS "group",term,stamp FROM settlements ORDER BY rowid')
        .all();
    }
    return this.db.prepare('SELECT id,edition,group_id AS "group",term,stamp FROM settlements WHERE id=? ORDER BY rowid')
      .all(id);
  }

  supplyContext() {
    const rows = this.settlementRows();
    const portfolio = this.portfolio();
    const units = effectiveUnits(portfolio, rows);
    return { settled: settledSet(rows), supplyToken: supplyToken(units) };
  }

  audit(plan) {
    return auditCandidate(plan, this.portfolio(), this.catalog, this.supplyContext());
  }

  publishedTerm(term, type) {
    const portfolio = this.portfolio();
    const units = effectiveUnits(portfolio, this.settlementRows());
    return portfolioTerm(portfolio, units, this.catalog, term, type);
  }

  publishedPool(term, type, rawId) {
    const id = select(rawId, ['math', 'systems', 'design', 'basic', 'advanced', 'compute'], '资源编号');
    const portfolio = this.portfolio();
    const units = effectiveUnits(portfolio, this.settlementRows());
    return lookup(portfolioPool(portfolio, units, this.catalog, term, type, id), '该资源池');
  }

  save(plan) {
    this.db.prepare(`
      INSERT INTO plans(id,version,release,draft) VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET version=excluded.version,release=excluded.release,draft=excluded.draft
    `).run(plan.id, plan.version, plan.edition, JSON.stringify(plan));
  }

  candidates({ after = '', limit = 10 } = {}) {
    if (after) identifier(after, '页码位置');
    number(limit, '每页数量', 1, 24);
    const rows = this.db.prepare('SELECT draft FROM plans WHERE id>? ORDER BY id LIMIT ?').all(after, limit + 1);
    const plans = rows.slice(0, limit).map(row => brief(JSON.parse(row.draft)));
    return { plans, next: rows.length > limit ? plans.at(-1).id : null };
  }

  overview(id) {
    const plan = this.plan(id);
    const audit = this.audit(plan);
    return {
      ...brief(plan),
      degreePassed: audit.degree.passed,
      capacityPassed: audit.capacity.passed,
      foundationCredits: audit.degree.foundationCredits,
      practiceCredits: audit.degree.practiceCredits,
      degreeIssues: audit.degree.evidence.length,
      capacityIssues: audit.capacity.overbooked.length,
      signatures: relevantSignatures(plan.signatures, audit.fingerprint)
    };
  }

  curriculum(id) {
    const plan = this.plan(id);
    const catalogPayload = this.catalog.inDependencyOrder().map(course => ({ id: course.id, title: course.title }));
    if (plan.mode === 'transition') {
      const audit = transitionAudit(plan, this.catalog);
      const base = this.edition(id, plan.baseEdition).plan;
      return {
        version: plan.version,
        mode: 'transition',
        plan: { title: plan.title, entrants: 0, offerings: [] },
        basePlan: { title: base.title, entrants: base.entrants, offerings: base.offerings },
        catalog: catalogPayload,
        ...audit
      };
    }
    const degree = degreeAudit(plan, this.catalog);
    return {
      version: plan.version, plan: { title: plan.title, entrants: plan.entrants, offerings: plan.offerings },
      catalog: catalogPayload,
      ...degree
    };
  }

  allocation(id) {
    const plan = this.plan(id);
    const audit = this.audit(plan);
    return { version: plan.version, ...audit.capacity, changes: audit.changes,
      compared: audit.comparableEditions };
  }

  transition(id) {
    const plan = this.plan(id);
    const audit = this.audit(plan);
    const releaseRow = this.db.prepare('SELECT snapshot FROM editions WHERE id=? AND edition=?').get(id, plan.edition);
    const releaseSnapshot = releaseRow ? JSON.parse(releaseRow.snapshot) : null;
    const settlements = this.settlementRows(id)
      .filter(row => row.edition === plan.edition)
      .map(row => ({ group: row.group, term: row.term, stamp: row.stamp }));

    const candidate = plan.mode === 'transition'
      ? {
          title: plan.title,
          baseEdition: plan.baseEdition,
          groups: plan.groups,
          audit: transitionAudit(plan, this.catalog)
        }
      : null;

    let base = null;
    const baseEdition = plan.mode === 'transition'
      ? plan.baseEdition
      : releaseSnapshot?.plan.mode === 'transition' ? releaseSnapshot.plan.baseEdition : plan.edition;
    if (baseEdition && baseEdition >= 1) {
      const snapshot = this.edition(id, baseEdition);
      base = {
        edition: baseEdition, title: snapshot.plan.title,
        entrants: snapshot.plan.entrants, offerings: snapshot.plan.offerings
      };
    }

    return {
      id,
      version: plan.version,
      draftMode: plan.mode ?? 'normal',
      fingerprint: audit.fingerprint,
      catalog: this.catalog.inDependencyOrder().map(course => ({ id: course.id, title: course.title })),
      review: {
        degree: { passed: audit.degree.passed, evidence: audit.degree.evidence },
        capacity: { passed: audit.capacity.passed, evidence: audit.capacity.overbooked },
        signatures: relevantSignatures(plan.signatures, audit.fingerprint)
      },
      candidate,
      base,
      release: releaseSnapshot ? {
        edition: plan.edition,
        mode: releaseSnapshot.plan.mode ?? 'normal',
        title: releaseSnapshot.plan.title,
        groups: releaseSnapshot.plan.mode === 'transition' ? releaseSnapshot.plan.groups : null
      } : { edition: 0, mode: 'none', title: null, groups: null },
      settlements,
      supplyToken: audit.fingerprint
    };
  }

  settlements(id) {
    this.plan(id);
    return { settlements: this.settlementRows(id) };
  }

  history(id) {
    this.plan(id);
    return this.db.prepare('SELECT edition,snapshot FROM editions WHERE id=? ORDER BY edition DESC').all(id)
      .map(row => {
        const { plan, stamp, audit } = JSON.parse(row.snapshot);
        return { edition: row.edition, title: plan.title, entrants: plan.entrants, stamp,
          mode: plan.mode ?? 'normal',
          foundationCredits: audit.degree.foundationCredits, practiceCredits: audit.degree.practiceCredits };
      });
  }

  edition(id, edition) {
    this.plan(id);
    number(edition, '发布版号', 1, Number.MAX_SAFE_INTEGER);
    const row = this.db.prepare('SELECT snapshot FROM editions WHERE id=? AND edition=?').get(id, edition);
    return JSON.parse(lookup(row, '发布版').snapshot);
  }

  activity(id, before = Number.MAX_SAFE_INTEGER) {
    this.plan(id);
    number(before, '操作记录截点', 1, Number.MAX_SAFE_INTEGER);
    const rows = this.db.prepare(`
      SELECT rowid AS sequence,action,stamp,result FROM actions WHERE id=? AND rowid<?
      ORDER BY rowid DESC LIMIT 13
    `).all(id, before);
    const events = rows.slice(0, 12).map(row => {
      const result = JSON.parse(row.result);
      return { number: row.sequence, action: row.action, stamp: row.stamp,
        version: result.plan.version, publication: result.published };
    });
    return { events, before: rows.length > 12 ? events.at(-1).number : null };
  }

  difference(id, before, after) {
    return compareEditions(this.edition(id, before), this.edition(id, after));
  }

  execute(input) {
    fields(input, ['id', 'request', 'version', 'action', 'data'], '操作');
    const id = identifier(input.id, '方案编号');
    const request = identifier(input.request, '请求编号');
    number(input.version, '候选版次', 0, Number.MAX_SAFE_INTEGER);
    const action = actionAliases[input.action] ?? input.action;
    select(action, actionNames, '操作类型');
    const command = { ...input, action };
    const fingerprint = commandDigest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT digest,result FROM actions WHERE request=?').get(request);
      if (previous) {
        conflict(previous.digest === fingerprint, 'REQUEST_USED', '请求编号已用于其他操作');
        this.db.exec('COMMIT');
        return { ...JSON.parse(previous.result), replayed: true };
      }
      const plan = this.raw(id);
      if (action === 'create') {
        conflict(!plan && input.version === 0, 'DUPLICATE_PLAN', '同名方案已经存在或初始版次有误');
      } else {
        lookup(plan, '培养方案');
        if (action !== 'settle') {
          conflict(plan.version === input.version, 'STALE_PLAN', '候选版本已变更，请读取最新版',
            { version: plan.version });
        }
      }

      const stamp = this.clock().toISOString();

      if (action === 'settle') {
        const settlement = this.applySettle(id, plan, command.data, stamp);
        const result = { plan: brief(plan), published: null, stamp, settlement };
        this.db.prepare('INSERT INTO actions(request,digest,id,stamp,action,result) VALUES(?,?,?,?,?,?)')
          .run(request, fingerprint, id, stamp, action, JSON.stringify(result));
        this.db.exec('COMMIT');
        return { ...result, replayed: false };
      }

      const { current, published } = this.apply(id, plan, command, stamp);
      this.save(current);
      if (published) {
        this.db.prepare('INSERT INTO editions(id,edition,snapshot) VALUES(?,?,?)')
          .run(id, published.plan.edition, JSON.stringify(published));
      }
      const result = { plan: brief(current), published: published?.plan.edition ?? null, stamp };
      this.db.prepare('INSERT INTO actions(request,digest,id,stamp,action,result) VALUES(?,?,?,?,?,?)')
        .run(request, fingerprint, id, stamp, action, JSON.stringify(result));
      this.db.exec('COMMIT');
      return { ...result, replayed: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  apply(id, plan, input, stamp) {
    if (input.action === 'create' || input.action === 'revise') {
      return { current: { ...normalizeProgram(input.data, this.catalog), id,
        version: (plan?.version ?? 0) + 1, edition: plan?.edition ?? 0, signatures: {} } };
    }
    if (input.action === 'transition') {
      const data = input.data;
      const requestedBase = data?.baseEdition ?? data?.base ?? data?.fromEdition ?? data?.sourceEdition;
      const baseEdition = requestedBase === undefined || requestedBase === null || requestedBase === ''
        ? (plan.mode === 'transition' ? plan.baseEdition : plan.edition)
        : number(requestedBase, '基准发布版', 1, Number.MAX_SAFE_INTEGER);
      conflict(baseEdition >= 1 && baseEdition <= plan.edition, 'TRANSITION_NO_BASE',
        '该方案尚无对应生效发布版本，不能登记停招过渡；零生源过渡必须基于已发布版本',
        { edition: baseEdition, current: plan.edition });
      const baseSnapshot = this.edition(id, baseEdition);
      const normalized = normalizeTransitionData(data, this.catalog, baseSnapshot.plan, baseEdition);
      return { current: { ...normalized, id, version: plan.version + 1, edition: plan.edition, signatures: {} } };
    }
    const audit = this.audit(plan);
    if (input.action === 'sign') {
      fields(input.data, ['key', 'note', 'fingerprint'], '签署');
      const key = select(input.data.key, ['degree', 'capacity'], '论证岗位');
      const note = label(input.data.note, '审阅意见', 160);
      conflict(audit[key].passed, 'AUDIT_FAILED', '论证有未解决事项', { key });
      conflict(input.data.fingerprint === audit.fingerprint, 'STALE_AUDIT', '论证依据已变更，请重新阅读');
      return { current: { ...plan, signatures: { ...plan.signatures,
        [key]: { key, note, stamp, fingerprint: audit.fingerprint } } } };
    }

    fields(input.data, ['note'], '发布');
    const note = label(input.data.note, '发布说明', 160);
    conflict(audit.degree.passed && audit.capacity.passed, 'AUDIT_FAILED', '先修与资源检查须全部通过',
      { degree: audit.degree.evidence, capacity: audit.capacity.overbooked });
    conflict(relevantSignatures(plan.signatures, audit.fingerprint).every(item => item.valid),
      'SIGNATURE_REQUIRED', '需要当前候选与有效供给下的两项签署');
    const current = { ...plan, version: plan.version + 1, edition: plan.edition + 1, signatures: {} };
    const published = { plan: { ...current, signatures: plan.signatures }, audit, note, stamp };
    return { current, published };
  }

  applySettle(id, plan, data, stamp) {
    assertFact(data && typeof data === 'object' && !Array.isArray(data), 'FIELDS', '阶段核销');
    const rawEdition = data.edition ?? data.editionNumber ?? data.release;
    const edition = rawEdition === undefined || rawEdition === null || rawEdition === ''
      ? plan.edition : number(rawEdition, '过渡发布版', 1, Number.MAX_SAFE_INTEGER);
    conflict(edition === plan.edition, 'SETTLE_EDITION', '只能核销当前生效的停招过渡发布版',
      { edition, current: plan.edition });

    const snapshotRow = this.db.prepare('SELECT snapshot FROM editions WHERE id=? AND edition=?').get(id, edition);
    const snapshot = JSON.parse(lookup(snapshotRow, '发布版').snapshot);
    conflict(snapshot.plan.mode === 'transition', 'NOT_TRANSITION', '当前生效发布版不是停招过渡方案');

    let groupId = data.group ?? data.groupId ?? data.group_id ?? data.cohort ?? data.population;
    if (groupId === undefined && data.groupIndex !== undefined) {
      const index = number(data.groupIndex, '人群序号', 0, snapshot.plan.groups.length - 1);
      groupId = snapshot.plan.groups[index].id;
    }
    if (groupId === undefined && data.groupNo !== undefined) {
      const index = number(data.groupNo, '人群编号', 1, snapshot.plan.groups.length) - 1;
      groupId = snapshot.plan.groups[index].id;
    }
    groupId = label(String(groupId), '在读人群编号', 24);
    const group = snapshot.plan.groups.find(item => item.id === groupId);
    lookup(group, '在读人群');

    const term = number(data.term ?? data.semester ?? data.stageTerm, '核销学期', 1, 6);
    const hasStage = [...group.continuing, ...group.remedial].some(row => row.term === term);
    assertFact(hasStage, 'SETTLE_STAGE_EMPTY',
      '人群 ' + group.id + ' 第 ' + term + ' 学期没有续修或补修课程', { group: group.id, term });

    const existing = this.db.prepare(
      'SELECT stamp FROM settlements WHERE id=? AND edition=? AND group_id=? AND term=?').get(id, edition, group.id, term);
    conflict(!existing, 'STAGE_SETTLED', '该人群该学期已办理阶段核销', { group: group.id, term });

    this.db.prepare('INSERT INTO settlements(id,edition,group_id,term,stamp) VALUES(?,?,?,?,?)')
      .run(id, edition, group.id, term, stamp);
    return { id, edition, group: group.id, term, stamp };
  }

  review(id) {
    const plan = this.plan(id);
    const { fingerprint, degree, capacity } = this.audit(plan);
    return {
      version: plan.version, fingerprint,
      degree: { passed: degree.passed, evidence: degree.evidence },
      capacity: { passed: capacity.passed, evidence: capacity.overbooked },
      signatures: relevantSignatures(plan.signatures, fingerprint)
    };
  }
}
