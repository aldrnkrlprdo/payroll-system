import type { AddOnAppliesTo, AddOnType, HourCategory } from '@payroll/shared';

export interface Client {
  id: number;
  code: string;
  name: string;
  address: string | null;
  tin: string | null;
  vatRegistered: boolean;
  paymentTermsDays: number;
  isActive: boolean;
}

export interface ClientListRow extends Client {
  activeDetachments: number;
}

export interface Detachment {
  id: number;
  name: string;
  buCode: string | null;
  dayShiftStart: string;
  nightShiftStart: string;
  /** The DTR comes as Zen Hours rather than the OIC/SIC DTR Summary. */
  zenHours: boolean;
  isActive: boolean;
  /** Null only for a detachment not saved since approvers were added. */
  primaryApproverId: number | null;
  secondaryApproverIds: number[];
  /** Approver and Billing users who upload this detachment's DTR (DTR Upload for it only). */
  dtrUploaderIds: number[];
  dtrUploaders: Array<{ id: number; fullName: string }>;
  /** The users who approve its DTR. */
  primaryApprover: { id: number; fullName: string } | null;
  secondaryApprovers: Array<{ id: number; fullName: string }>;
  /** The minimum wage in force today, from Rates and holidays. */
  minimumWage: string | null;
  deployedGuards: number;
}

export interface ClientDetail extends Client {
  detachments: Detachment[];
}

/** A client's add-on rate, as GET /clients/:id/add-on-rates returns it. */
export interface AddOnRate {
  id: number;
  detachmentId: number | null;
  detachment: string | null;
  name: string;
  appliesTo: AddOnAppliesTo;
  type: AddOnType;
  /** e.g. "7.00" for 7%. */
  percent: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  isActive: boolean;
}

export interface BillingRate {
  id: number;
  detachment: string | null;
  detachmentId: number | null;
  position: string | null;
  positionId: number | null;
  category: HourCategory;
  wageRate: string;
  agencyFeeRate: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}
