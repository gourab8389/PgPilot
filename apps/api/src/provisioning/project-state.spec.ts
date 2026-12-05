import { ConflictException } from '@nestjs/common';
import {
  canTransition,
  PROJECT_STATUSES,
  PROJECT_TRANSITIONS,
  statusesAllowing,
  type ProjectStatus,
} from '@pg-pilot/types';
import type { PrismaService } from '../prisma/prisma.service';
import { assertTransition, ProjectStateService } from './project-state.service';
import { generateCredentials } from './credentials';

const ALLOWED: [ProjectStatus, ProjectStatus][] = [
  ['PENDING', 'PROVISIONING'],
  ['PENDING', 'DELETING'],
  ['PROVISIONING', 'ACTIVE'],
  ['PROVISIONING', 'RESTORING'],
  ['PROVISIONING', 'FAILED'],
  ['ACTIVE', 'PAUSED'],
  ['ACTIVE', 'RESTORING'],
  ['ACTIVE', 'DELETING'],
  ['RESTORING', 'ACTIVE'],
  ['RESTORING', 'FAILED'],
  ['RESTORING', 'DELETING'],
  ['PAUSED', 'ACTIVE'],
  ['PAUSED', 'DELETING'],
  ['FAILED', 'PENDING'],
  ['FAILED', 'DELETING'],
  ['DELETING', 'DELETED'],
];

describe('project state machine', () => {
  it('allows exactly the documented transitions', () => {
    const allowed = new Set(ALLOWED.map(([from, to]) => `${from}->${to}`));
    for (const from of PROJECT_STATUSES) {
      for (const to of PROJECT_STATUSES) {
        expect([`${from}->${to}`, canTransition(from, to)]).toEqual([
          `${from}->${to}`,
          allowed.has(`${from}->${to}`),
        ]);
      }
    }
  });

  it.each([
    ['PROVISIONING', 'DELETING', 'deleting while provisioning'],
    ['ACTIVE', 'PENDING', 'retrying an active project'],
    ['PENDING', 'ACTIVE', 'skipping provisioning'],
    ['PAUSED', 'PAUSED', 'pausing twice'],
    ['DELETED', 'ACTIVE', 'reviving a deleted project'],
    ['DELETING', 'ACTIVE', 'cancelling a deletion'],
    ['FAILED', 'ACTIVE', 'activating a failed project'],
  ] as [ProjectStatus, ProjectStatus, string][])('rejects %s -> %s (%s)', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => assertTransition(from, to, 'change')).toThrow(ConflictException);
  });

  it('DELETED is terminal and every status has an entry', () => {
    expect(PROJECT_TRANSITIONS.DELETED).toEqual([]);
    expect(Object.keys(PROJECT_TRANSITIONS).sort()).toEqual([...PROJECT_STATUSES].sort());
  });

  it('explains refusals in words', () => {
    expect(() => assertTransition('ACTIVE', 'PENDING', 'retry')).toThrow(
      'Cannot retry a project that is active',
    );
  });
});

describe('ProjectStateService', () => {
  function service(count: number) {
    const updateMany = jest.fn(async () => ({ count }));
    const prisma = { project: { updateMany } } as unknown as PrismaService;
    return { state: new ProjectStateService(prisma), updateMany };
  }

  it('updates only rows whose current status may reach the target', async () => {
    const { state, updateMany } = service(1);
    await expect(state.transition('p1', 'PAUSED', { statusMessage: null })).resolves.toBe(true);
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'p1', status: { in: statusesAllowing('PAUSED') } },
      data: { statusMessage: null, status: 'PAUSED' },
    });
    expect(statusesAllowing('PAUSED')).toEqual(['ACTIVE']);
  });

  it('reports a lost race instead of applying it', async () => {
    const { state } = service(0);
    await expect(state.transition('p1', 'ACTIVE')).resolves.toBe(false);
    await expect(
      state.transitionOrThrow({ id: 'p1', status: 'FAILED' }, 'PENDING', 'retry'),
    ).rejects.toThrow(/changed in the meantime/);
  });

  it('refuses illegal transitions before touching the database', async () => {
    const { state, updateMany } = service(1);
    await expect(
      state.transitionOrThrow({ id: 'p1', status: 'PROVISIONING' }, 'DELETING', 'delete'),
    ).rejects.toThrow('Cannot delete a project that is provisioning');
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('generateCredentials', () => {
  it('creates distinct, protocol-safe names and strong passwords', () => {
    const a = generateCredentials();
    const b = generateCredentials();
    expect(a.databaseName).toMatch(/^spx_db_[a-f0-9]{16}$/);
    expect(a.roleName).toMatch(/^spx_u_[a-f0-9]{16}$/);
    expect(a.password).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(a.password).not.toBe(b.password);
    expect(a.databaseName).not.toBe(b.databaseName);
  });
});
