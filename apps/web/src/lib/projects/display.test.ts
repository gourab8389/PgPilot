import { PROJECT_STATUSES } from '@pg-pilot/types';
import { describe, expect, it } from 'vitest';
import { projectSlugFromPath, projectNavHref } from '@/components/projects/project-nav';
import {
  createProjectBlocker,
  formatCpu,
  formatMemory,
  isBusy,
  PROJECT_STATUS_TONES,
  regionLabel,
  statusLabel,
} from './display';

describe('project display helpers', () => {
  it('labels and colors every status', () => {
    for (const status of PROJECT_STATUSES) {
      expect(statusLabel(status)).toBeTruthy();
      expect(PROJECT_STATUS_TONES[status]).toBeTruthy();
    }
    expect(statusLabel('PENDING')).toBe('Queued');
    expect(PROJECT_STATUS_TONES.FAILED).toBe('danger');
  });

  it('shows only a friendly region name (no provider region codes)', () => {
    expect(regionLabel('REGION_DEFAULT')).toBe('India');
  });
});

describe('createProjectBlocker', () => {
  const ok = { canCreate: true, isVerified: true, projectCount: 3, limit: 10 };

  it('allows creation when nothing blocks it', () => {
    expect(createProjectBlocker(ok)).toBeNull();
    expect(createProjectBlocker({ ...ok, projectCount: undefined })).toBeNull();
  });

  it('explains each reason, role first', () => {
    expect(createProjectBlocker({ ...ok, canCreate: false, isVerified: false })).toMatch(/role/);
    expect(createProjectBlocker({ ...ok, isVerified: false })).toMatch(/Verify your email/);
    expect(createProjectBlocker({ ...ok, projectCount: 10 })).toMatch(/limit of 10 projects/);
  });
});

describe('project routes', () => {
  it('builds tab links and recognizes paths inside a project', () => {
    expect(projectNavHref('acme', 'api', '')).toBe('/dashboard/acme/projects/api');
    expect(projectNavHref('acme', 'api', 'settings')).toBe('/dashboard/acme/projects/api/settings');
    expect(projectSlugFromPath('/dashboard/acme/projects/api/settings')).toBe('api');
    expect(projectSlugFromPath('/dashboard/acme/projects/api')).toBe('api');
    expect(projectSlugFromPath('/dashboard/acme/projects')).toBeNull();
    expect(projectSlugFromPath('/dashboard/acme/members')).toBeNull();
  });
});

describe('lifecycle display', () => {
  it('treats pending, provisioning and deleting as in progress', () => {
    expect(isBusy('PENDING')).toBe(true);
    expect(isBusy('PROVISIONING')).toBe(true);
    expect(isBusy('DELETING')).toBe(true);
    expect(isBusy('ACTIVE')).toBe(false);
    expect(isBusy('FAILED')).toBe(false);
  });

  it('formats limits', () => {
    expect(formatCpu(0.5, 'SHARED_DATABASE')).toBe('0.5 vCPU (shared)');
    expect(formatCpu(1, 'DEDICATED_CONTAINER')).toBe('1 vCPU');
    expect(formatMemory(1024)).toBe('1 GB');
    expect(formatMemory(512)).toBe('512 MB');
  });
});
