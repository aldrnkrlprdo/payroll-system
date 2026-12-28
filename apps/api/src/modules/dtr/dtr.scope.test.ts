import { canOpen, DetachmentInput, scopeEmpty, scopeHas } from '@payroll/shared';
import { describe, expect, it } from 'vitest';
import { withinScope } from './dtr.scope.js';

describe('DTR scope', () => {
  it('narrows a detachment filter to the detachments a user is assigned', () => {
    expect(withinScope('ALL')).toBeUndefined();
    expect(withinScope('ALL', [3])).toEqual([3]);
    expect(withinScope([1, 2])).toEqual([1, 2]);
    expect(withinScope([1, 2], [2, 5])).toEqual([2]);
    expect(withinScope([], [5])).toEqual([]);
  });

  it('closes a module with no detachment and opens an assigned one only', () => {
    expect(scopeEmpty([])).toBe(true);
    expect(scopeEmpty('ALL')).toBe(false);
    expect(scopeHas([4], 4)).toBe(true);
    expect(scopeHas([4], 5)).toBe(false);
    expect(scopeHas('ALL', 5)).toBe(true);
  });

  it('opens Reports to every role but Viewer', () => {
    expect(['ADMIN', 'PAYROLL_OFFICER', 'APPROVER', 'BILLING'].every((r) => canOpen(r as never, 'reports'))).toBe(true);
    expect(canOpen('VIEWER', 'reports')).toBe(false);
  });

  it("won't have a detachment's DTR uploader also approve it", () => {
    const base = { name: 'RSC IMUS', primaryApproverId: 1, secondaryApproverIds: [2] };
    expect(DetachmentInput.safeParse({ ...base, dtrUploaderIds: [3] }).success).toBe(true);
    expect(DetachmentInput.safeParse({ ...base, dtrUploaderIds: [1] }).success).toBe(false);
    expect(DetachmentInput.safeParse({ ...base, dtrUploaderIds: [2] }).success).toBe(false);
  });
});
