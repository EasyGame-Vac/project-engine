import type { ItemRecord, ProjectState, SystemRecord, VersionRecord } from '@project-engine/core';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import { toProjectState } from './mappers.js';
import { StoreError } from './repository.js';

type Tx = Prisma.TransactionClient;

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export class PrismaProjectRepository {
  readonly kind = 'prisma';

  constructor(private readonly prisma: PrismaClient) {}

  async init(): Promise<void> {
    await this.prisma.$connect();
  }

  async close(): Promise<void> {
    await this.prisma.$disconnect();
  }

  async list(): Promise<Array<{ id: string; name: string; revision: number; updatedAt: string; nodeCount: number }>> {
    const rows = await this.prisma.project.findMany({
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { items: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      revision: row.revision,
      updatedAt: row.updatedAt,
      nodeCount: row._count.items,
    }));
  }

  async load(projectId: string): Promise<ProjectState | null> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return null;

    const [
      items,
      systems,
      versions,
      itemParents,
      criteria,
      evidence,
      dependencies,
      systemLinks,
      systemRelations,
      events,
      goals,
      progressRecords,
      expectations,
      itemActivities,
      expectationEntries,
      goalDeltas,
    ] = await Promise.all([
      this.prisma.item.findMany({ where: { projectId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      this.prisma.system.findMany({ where: { projectId }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
      this.prisma.version.findMany({ where: { projectId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      this.prisma.itemParent.findMany({ where: { projectId } }),
      this.prisma.criterion.findMany({ where: { projectId } }),
      this.prisma.evidence.findMany({ where: { projectId }, include: { criterionLinks: true } }),
      this.prisma.dependency.findMany({ where: { projectId } }),
      this.prisma.systemLink.findMany({ where: { projectId } }),
      this.prisma.systemRelation.findMany({ where: { projectId } }),
      this.prisma.event.findMany({
        where: { projectId },
        orderBy: [{ projectRevision: 'asc' }, { occurredAt: 'asc' }, { eventId: 'asc' }],
      }),
      this.prisma.goal.findMany({ where: { projectId } }),
      this.prisma.progressRecord.findMany({
        where: { projectId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.versionExpectation.findMany({ where: { projectId } }),
      this.prisma.itemActivity.findMany({ where: { projectId } }),
      this.prisma.expectationEntry.findMany({
        where: { projectId },
        orderBy: [{ changedAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.goalDelta.findMany({ where: { projectId }, orderBy: [{ id: 'asc' }] }),
    ]);

    const goalIds = goals.map((goal) => goal.id);
    const goalItems = goalIds.length > 0
      ? await this.prisma.goalItem.findMany({ where: { goalId: { in: goalIds } } })
      : [];

    return toProjectState({
      project,
      items,
      systems,
      versions,
      itemParents,
      criteria,
      evidence,
      dependencies,
      systemLinks,
      systemRelations,
      events,
      goals,
      progressRecords,
      expectations,
      itemActivities,
      expectationEntries,
      goalItems,
      goalDeltas,
    });
  }

  async create(state: ProjectState): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.insertProject(tx, state);
        await this.writeEntities(tx, state, state, true);
        await this.syncRelations(tx, state, state, true);
        await this.writeEvolution(tx, state);
        await this.writeEvents(tx, state, []);
      }, { timeout: 60000 });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new StoreError('DUPLICATE', `项目已存在：${state.project.id}`);
      }
      throw error;
    }
  }

  async save(previous: ProjectState, next: ProjectState, expectedRevision: number): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.project.updateMany({
          where: { id: next.project.id, revision: expectedRevision },
          data: {
            name: next.project.name,
            revision: next.project.revision,
            updatedAt: next.project.updatedAt,
          },
        });
        if (updated.count !== 1) throw new StoreError('CONFLICT', '版本冲突');

        await this.writeEntities(tx, previous, next, false);
        await this.syncRelations(tx, previous, next, false);
        await this.syncEvolution(tx, previous, next);
        await this.writeEvents(tx, next, previous.events);
      }, { timeout: 60000 });
    } catch (error) {
      if (error instanceof StoreError) throw error;
      if (isUniqueViolation(error)) throw new StoreError('DUPLICATE', '数据唯一约束冲突');
      throw error;
    }
  }

  async replace(state: ProjectState): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.deleteChildren(tx, state.project.id);
      await this.insertProject(tx, state);
      await this.writeEntities(tx, state, state, true);
      await this.syncRelations(tx, state, state, true);
      await this.writeEvolution(tx, state);
      await this.writeEvents(tx, state, []);
    }, { timeout: 60000 });
  }

  async delete(projectId: string): Promise<void> {
    await this.prisma.project.delete({ where: { id: projectId } });
  }

  private async insertProject(tx: Tx, state: ProjectState): Promise<void> {
    await tx.project.create({
      data: {
        id: state.project.id,
        name: state.project.name,
        rootId: state.project.rootId,
        revision: state.project.revision,
        createdAt: state.project.createdAt,
        updatedAt: state.project.updatedAt,
      },
    });
  }

  /**
   * 实体写入：只写相对 previous 发生变化的实体。
   * core 用不可变更新（未变实体对象引用保持不变），因此引用比较即可精确 diff；
   * 全量 upsert 会把并发写入的无关实体也写回，造成丢失更新。
   */
  private async writeEntities(
    tx: Tx,
    previous: ProjectState,
    next: ProjectState,
    full: boolean,
  ): Promise<void> {
    const projectId = next.project.id;
    const changed = <T extends { id: string }>(
      before: Record<string, T>,
      after: Record<string, T>,
    ): T[] => {
      if (full) return Object.values(after);
      return Object.values(after).filter((entity) => before[entity.id] !== entity);
    };
    const items = changed(previous.items, next.items);
    const systems = changed(previous.systems, next.systems);
    const versions = changed(previous.versions, next.versions);

    // 条件/证据按实体整组重建，传变化的实体即可（core 对 criteria/evidence 也是不可变更新）。
    await this.syncCriteriaEvidence(tx, projectId, items, systems);

    for (const item of items) {
      const data = itemData(item);
      await tx.item.upsert({
        where: { id: item.id },
        create: { id: item.id, project: { connect: { id: projectId } }, ...data },
        update: data,
      });
    }
    for (const system of systems) {
      const data = systemData(system);
      await tx.system.upsert({
        where: { id: system.id },
        create: { id: system.id, project: { connect: { id: projectId } }, ...data },
        update: data,
      });
    }
    for (const version of versions) {
      const data = versionData(version);
      await tx.version.upsert({
        where: { id: version.id },
        create: { id: version.id, project: { connect: { id: projectId } }, ...data },
        update: data,
      });
    }
  }

  private async syncCriteriaEvidence(
    tx: Tx,
    projectId: string,
    items: readonly ItemRecord[],
    systems: readonly SystemRecord[],
  ): Promise<void> {
    // 条件与证据按所属实体整组重建，保证双向关联一致。
    const owners = [...items.map((item) => item.id), ...systems.map((system) => system.id)];
    if (owners.length === 0) return;
    await tx.criterion.deleteMany({ where: { projectId, nodeId: { in: owners } } });
    await tx.evidence.deleteMany({ where: { projectId, nodeId: { in: owners } } });

    const criteria = [...items, ...systems].flatMap((entity) =>
      entity.criteria.map((criterion, index) => ({
        nodeId: entity.id,
        id: criterion.id,
        projectId,
        description: criterion.description,
        isRequired: criterion.required,
        status: criterion.status,
        sortOrder: index,
      })),
    );
    if (criteria.length > 0) await tx.criterion.createMany({ data: criteria });

    const evidence = [...items, ...systems].flatMap((entity) =>
      entity.evidence.map((entry) => ({
        id: entry.id,
        nodeId: entity.id,
        projectId,
        uri: entry.uri,
        description: entry.description,
        createdAt: entry.createdAt,
      })),
    );
    if (evidence.length > 0) await tx.evidence.createMany({ data: evidence });

    const links = [...items, ...systems].flatMap((entity) =>
      entity.evidence.flatMap((entry) =>
        entry.criterionIds.map((criterionId) => ({ evidenceId: entry.id, criterionId })),
      ),
    );
    if (links.length > 0) await tx.evidenceCriterion.createMany({ data: links });
  }

  private async syncRelations(
    tx: Tx,
    previous: ProjectState,
    next: ProjectState,
    full: boolean,
  ): Promise<void> {
    const projectId = next.project.id;

    if (full) {
      if (next.itemParents.length > 0) {
        await tx.itemParent.createMany({
          data: next.itemParents.map((link) => ({
            itemId: link.itemId,
            parentId: link.parentId,
            projectId,
          })),
        });
      }
    } else {
      const key = (link: { itemId: string; parentId: string }) => `${link.itemId}\u0000${link.parentId}`;
      const before = new Set(previous.itemParents.map(key));
      const after = new Set(next.itemParents.map(key));
      const removed = previous.itemParents.filter((link) => !after.has(key(link)));
      const added = next.itemParents.filter((link) => !before.has(key(link)));
      if (removed.length > 0) {
        await tx.itemParent.deleteMany({
          where: {
            projectId,
            OR: removed.map((link) => ({ itemId: link.itemId, parentId: link.parentId })),
          },
        });
      }
      if (added.length > 0) {
        await tx.itemParent.createMany({
          data: added.map((link) => ({ itemId: link.itemId, parentId: link.parentId, projectId })),
        });
      }
    }

    await syncEdges(
      tx,
      projectId,
      previous.dependencies,
      next.dependencies,
      (edge) => `${edge.prerequisiteId}\u0000${edge.dependentId}`,
      (edge) => ({ prerequisiteId: edge.prerequisiteId, dependentId: edge.dependentId }),
      (tx2, rows) => tx2.dependency.createMany({ data: rows.map((row) => ({ projectId, ...row })), skipDuplicates: true }),
      (tx2, rows) =>
        tx2.dependency.deleteMany({
          where: { projectId, OR: rows.map((row) => ({ ...row })) },
        }),
    );

    await syncEdges(
      tx,
      projectId,
      previous.systemLinks,
      next.systemLinks,
      (link) => `${link.itemId}\u0000${link.systemId}`,
      (link) => ({ itemId: link.itemId, systemId: link.systemId }),
      (tx2, rows) => tx2.systemLink.createMany({ data: rows.map((row) => ({ projectId, ...row })), skipDuplicates: true }),
      (tx2, rows) =>
        tx2.systemLink.deleteMany({ where: { projectId, OR: rows.map((row) => ({ ...row })) } }),
    );

    await syncEdges(
      tx,
      projectId,
      previous.systemRelations,
      next.systemRelations,
      (relation) => `${relation.fromSystemId}\u0000${relation.toSystemId}\u0000${relation.kind}`,
      (relation) => ({
        fromSystemId: relation.fromSystemId,
        toSystemId: relation.toSystemId,
        kind: relation.kind,
        note: relation.note,
        createdAt: relation.createdAt,
      }),
      (tx2, rows) => tx2.systemRelation.createMany({ data: rows.map((row) => ({ projectId, ...row })) }),
      (tx2, rows) =>
        tx2.systemRelation.deleteMany({
          where: {
            projectId,
            OR: rows.map((row) => ({
              fromSystemId: row.fromSystemId,
              toSystemId: row.toSystemId,
              kind: row.kind,
            })),
          },
        }),
    );
  }

  private async writeEvents(tx: Tx, state: ProjectState, previous: readonly DomainEventLike[]): Promise<void> {
    const known = new Set(previous.map((event) => event.eventId));
    const fresh = state.events.filter((event) => !known.has(event.eventId));
    if (fresh.length === 0) return;
    await tx.event.createMany({
      data: fresh.map((event) => ({
        eventId: event.eventId,
        projectId: state.project.id,
        nodeId: event.nodeId,
        actorId: event.actorId,
        actorType: event.actorType,
        type: event.type,
        projectRevision: event.projectRevision,
        occurredAt: event.occurredAt,
        payload: event.payload as object,
        correlationId: event.correlationId,
        reason: event.reason,
      })),
    });
  }

  private async writeEvolution(tx: Tx, state: ProjectState): Promise<void> {
    const goals = Object.values(state.goals);
    if (goals.length > 0) {
      await tx.goal.createMany({ data: goals.map(goalRow) });
    }
    if (state.progressRecords.length > 0) {
      await tx.progressRecord.createMany({ data: state.progressRecords.map(progressRow) });
    }
    if (state.expectations.length > 0) {
      await tx.versionExpectation.createMany({ data: state.expectations.map(expectationRow) });
    }
    if (state.itemActivities.length > 0) {
      await tx.itemActivity.createMany({
        data: state.itemActivities.map((item) => ({
          id: item.id,
          projectId: item.projectId,
          nodeId: item.nodeId,
          systemId: item.systemId ?? '',
          active: item.active,
          updatedAt: item.updatedAt,
        })),
      });
    }
    const goalItems = goals.flatMap((goal) => goal.itemIds.map((nodeId) => ({ goalId: goal.id, nodeId })));
    if (goalItems.length > 0) await tx.goalItem.createMany({ data: goalItems });
    const goalDeltas = state.progressRecords.flatMap((record) =>
      record.goalDeltas.map((delta, index) => ({
        id: `${record.id}:${index}`,
        projectId: record.projectId,
        recordId: record.id,
        goalId: delta.goalId,
        goalName: delta.goalName,
        goalContent: delta.goalContent,
        beforeValue: delta.before,
        afterValue: delta.after,
      })),
    );
    if (goalDeltas.length > 0) await tx.goalDelta.createMany({ data: goalDeltas });
    const entries = state.expectations.flatMap((entry) =>
      entry.history.map((item, index) => ({
        id: `${entry.id}:${index}`,
        projectId: entry.projectId,
        expectationId: entry.id,
        text: item.text,
        reason: item.reason,
        changedAt: item.changedAt,
      })),
    );
    if (entries.length > 0) await tx.expectationEntry.createMany({ data: entries });
  }

  private async syncEvolution(tx: Tx, previous: ProjectState, next: ProjectState): Promise<void> {
    const projectId = next.project.id;
    const removedGoals = Object.keys(previous.goals).filter((id) => !next.goals[id]);
    if (removedGoals.length > 0) {
      await tx.goal.deleteMany({ where: { projectId, id: { in: removedGoals } } });
      await tx.goalItem.deleteMany({ where: { goalId: { in: removedGoals } } });
    }
    for (const goal of Object.values(next.goals)) {
      if (previous.goals[goal.id]?.updatedAt === goal.updatedAt) continue;
      await tx.goal.upsert({ where: { id: goal.id }, create: goalRow(goal), update: goalRow(goal) });
    }

    const known = new Set(previous.progressRecords.map((record) => record.id));
    const fresh = next.progressRecords.filter((record) => !known.has(record.id));
    if (fresh.length > 0) await tx.progressRecord.createMany({ data: fresh.map(progressRow) });

    const prevExp = new Map(previous.expectations.map((entry) => [entry.id, entry]));
    const removedExp = previous.expectations
      .filter((entry) => !next.expectations.some((candidate) => candidate.id === entry.id))
      .map((entry) => entry.id);
    if (removedExp.length > 0) {
      await tx.versionExpectation.deleteMany({ where: { projectId, id: { in: removedExp } } });
    }
    for (const entry of next.expectations) {
      if (prevExp.get(entry.id)?.updatedAt === entry.updatedAt) continue;
      await tx.versionExpectation.upsert({
        where: { id: entry.id },
        create: expectationRow(entry),
        update: { current: entry.current, updatedAt: entry.updatedAt },
      });
    }

    const prevAct = new Map(previous.itemActivities.map((item) => [item.id, item]));
    const removedAct = previous.itemActivities
      .filter((item) => !next.itemActivities.some((candidate) => candidate.id === item.id))
      .map((item) => item.id);
    if (removedAct.length > 0) await tx.itemActivity.deleteMany({ where: { projectId, id: { in: removedAct } } });
    for (const item of next.itemActivities) {
      const before = prevAct.get(item.id);
      if (before && before.updatedAt === item.updatedAt && before.active === item.active) continue;
      await tx.itemActivity.upsert({
        where: { id: item.id },
        create: {
          id: item.id,
          projectId: item.projectId,
          nodeId: item.nodeId,
          systemId: item.systemId ?? '',
          active: item.active,
          updatedAt: item.updatedAt,
        },
        update: { active: item.active, updatedAt: item.updatedAt },
      });
    }

    const beforePairs: Array<readonly [string, string]> = [];
    for (const goal of Object.values(previous.goals)) {
      for (const id of goal.itemIds) beforePairs.push([goal.id, id]);
    }
    const afterPairs: Array<readonly [string, string]> = [];
    for (const goal of Object.values(next.goals)) {
      for (const id of goal.itemIds) afterPairs.push([goal.id, id]);
    }
    await syncPairTable(
      tx,
      beforePairs,
      afterPairs,
      (tx2, rows) => tx2.goalItem.createMany({ data: rows.map(([goalId, nodeId]) => ({ goalId, nodeId })) }),
      (tx2, rows) =>
        tx2.goalItem.deleteMany({
          where: { OR: rows.map(([goalId, nodeId]) => ({ goalId, nodeId })) },
        }),
    );

    const deltaKey = (recordId: string, index: number) => `${recordId}:${index}`;
    const beforeDeltas = new Set(
      previous.progressRecords.flatMap((record) =>
        record.goalDeltas.map((_, index) => deltaKey(record.id, index)),
      ),
    );
    const freshDeltas = next.progressRecords.flatMap((record) =>
      record.goalDeltas.map((delta, index) => ({ delta, index, record })).filter(({ index }) => {
        const id = deltaKey(record.id, index);
        const knownBefore = beforeDeltas.has(id);
        if (knownBefore) beforeDeltas.delete(id);
        return !knownBefore;
      }),
    );
    if (freshDeltas.length > 0) {
      await tx.goalDelta.createMany({
        data: freshDeltas.map(({ delta, index, record }) => ({
          id: deltaKey(record.id, index),
          projectId: record.projectId,
          recordId: record.id,
          goalId: delta.goalId,
          goalName: delta.goalName,
          goalContent: delta.goalContent,
          beforeValue: delta.before,
          afterValue: delta.after,
        })),
      });
    }
  }

  private async deleteChildren(tx: Tx, projectId: string): Promise<void> {
    await tx.evidenceCriterion.deleteMany({ where: { evidence: { projectId } } });
    await tx.evidence.deleteMany({ where: { projectId } });
    await tx.criterion.deleteMany({ where: { projectId } });
    await tx.itemParent.deleteMany({ where: { projectId } });
    await tx.dependency.deleteMany({ where: { projectId } });
    await tx.systemLink.deleteMany({ where: { projectId } });
    await tx.systemRelation.deleteMany({ where: { projectId } });
    await tx.event.deleteMany({ where: { projectId } });
    const goalIds = (await tx.goal.findMany({ where: { projectId }, select: { id: true } })).map(
      (goal) => goal.id,
    );
    if (goalIds.length > 0) {
      await tx.goalItem.deleteMany({ where: { goalId: { in: goalIds } } });
    }
    await tx.goalDelta.deleteMany({ where: { projectId } });
    await tx.expectationEntry.deleteMany({ where: { projectId } });
    await tx.itemActivity.deleteMany({ where: { projectId } });
    await tx.progressRecord.deleteMany({ where: { projectId } });
    await tx.versionExpectation.deleteMany({ where: { projectId } });
    await tx.goal.deleteMany({ where: { projectId } });
    await tx.item.deleteMany({ where: { projectId } });
    await tx.system.deleteMany({ where: { projectId } });
    await tx.version.deleteMany({ where: { projectId } });
  }
}

interface DomainEventLike {
  eventId: string;
}

function itemData(item: ItemRecord) {
  return {
    name: item.name,
    goal: item.goal,
    type: item.type,
    status: item.status,
    weight: item.weight,
    sortOrder: item.sortOrder,
    evaluationType: item.evaluation.type,
    evaluationConfig: item.evaluation.config as object,
    metadata: item.metadata as object,
    constraints: item.constraints as string[],
    measuredProgress: item.measuredProgress,
    owner: item.owner,
    plannedStart: item.plannedStart,
    plannedEnd: item.plannedEnd,
    version: item.version,
    reopenedCount: item.reopenedCount,
    completedAt: item.completedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt,
  };
}

function systemData(system: SystemRecord) {
  return {
    name: system.name,
    description: system.description,
    status: system.status,
    metadata: system.metadata as object,
    version: system.version,
    completedAt: system.completedAt,
    createdAt: system.createdAt,
    updatedAt: system.updatedAt,
    deletedAt: system.deletedAt,
  };
}

function versionData(version: VersionRecord) {
  return {
    name: version.name,
    description: version.description,
    status: version.status,
    sortOrder: version.sortOrder,
    owner: version.owner,
    plannedStart: version.plannedStart,
    plannedEnd: version.plannedEnd,
    metadata: version.metadata as object,
    version: version.version,
    completedAt: version.completedAt,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
    deletedAt: version.deletedAt,
  };
}

function goalRow(goal: ProjectState['goals'][string]) {
  return {
    id: goal.id,
    projectId: goal.projectId,
    parentGoalId: goal.parentGoalId,
    name: goal.name,
    content: goal.content,
    status: goal.status,
    scope: goal.scope,
    versionId: goal.versionId,
    systemId: goal.systemId,
    kind: goal.kind,
    progress: goal.progress,
    removalKind: goal.removalKind,
    removalReason: goal.removalReason,
    createdAt: goal.createdAt,
    updatedAt: goal.updatedAt,
  };
}

function progressRow(record: ProjectState['progressRecords'][number]) {
  return {
    id: record.id,
    projectId: record.projectId,
    nodeId: record.nodeId,
    kind: record.kind,
    content: record.content,
    outcome: record.outcome,
    cognition: record.cognition,
    decisions: record.decisions,
    createdAt: record.createdAt,
    actorId: record.actorId,
  };
}

function expectationRow(entry: ProjectState['expectations'][number]) {
  return {
    id: entry.id,
    projectId: entry.projectId,
    ownerType: entry.ownerType,
    ownerId: entry.ownerId,
    current: entry.current,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

async function syncEdges<T, R extends Record<string, unknown>>(
  tx: Tx,
  projectId: string,
  previous: readonly T[],
  next: readonly T[],
  key: (value: T) => string,
  row: (value: T) => R,
  add: (tx: Tx, rows: R[]) => Promise<unknown>,
  remove: (tx: Tx, rows: R[]) => Promise<unknown>,
): Promise<void> {
  const before = new Set(previous.map(key));
  const after = new Set(next.map(key));
  const removed = previous.filter((value) => !after.has(key(value))).map(row);
  const added = next.filter((value) => !before.has(key(value))).map(row);
  if (removed.length > 0) await remove(tx, removed);
  if (added.length > 0) await add(tx, added);
  void projectId;
}

async function syncPairTable(
  tx: Tx,
  previous: ReadonlyArray<readonly [string, string]>,
  next: ReadonlyArray<readonly [string, string]>,
  add: (tx: Tx, rows: ReadonlyArray<readonly [string, string]>) => Promise<unknown>,
  remove: (tx: Tx, rows: ReadonlyArray<readonly [string, string]>) => Promise<unknown>,
): Promise<void> {
  const key = (pair: readonly [string, string]) => `${pair[0]}\u0000${pair[1]}`;
  const before = new Set(previous.map(key));
  const after = new Set(next.map(key));
  const removed = previous.filter((pair) => !after.has(key(pair)));
  const added = next.filter((pair) => !before.has(key(pair)));
  if (removed.length > 0) await remove(tx, removed);
  if (added.length > 0) await add(tx, added);
}


