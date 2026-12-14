import { AUDIT_ACTIONS } from '@pg-pilot/types';
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTION_DETAILS, ORG_AUDIT_FILTER_ACTIONS } from './actions';

describe('audit action labels', () => {
  it('has a readable label and icon for every action the API can record', () => {
    for (const action of AUDIT_ACTIONS) {
      const details = AUDIT_ACTION_DETAILS[action];
      expect(details.label).toMatch(/^[A-Z][a-z]/);
      expect(details.icon).toBeDefined();
    }
  });

  it('offers org-level actions (including projects) in the filter, but not auth events', () => {
    expect(ORG_AUDIT_FILTER_ACTIONS).toEqual(
      expect.arrayContaining([
        'project.created',
        'project.updated',
        'project.deleted',
        'org.updated',
      ]),
    );
    expect(ORG_AUDIT_FILTER_ACTIONS.some((a) => a.startsWith('auth.'))).toBe(false);
  });
});
