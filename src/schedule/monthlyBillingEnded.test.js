import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBulkRevenueDrafts, isRevenueBlockedForMonth } from './monthlyBilling.js';

test('종료 기관은 종료월까지 표시하고 이후 월에는 매출 초안도 만들지 않는다', () => {
  const institutions = [
    { id: 'active', is_active: true, billing_type: 'monthly_fixed' },
    { id: 'ended', is_active: false, contract_end_date: '2026-11-15', billing_type: 'monthly_fixed' },
    { id: 'no-date', is_active: false, billing_type: 'per_session' },
  ];
  const contracts = [{ institution_id: 'ended', year_month: '2026-11-01', contract_amount: 500000 }];
  const drafts = yearMonth => buildBulkRevenueDrafts({ institutions, contracts, sessionCounts: [], prevSessionCounts: [], sessionRates: [], yearMonth });
  assert.ok(drafts('2026-11').ended);
  assert.ok(drafts('2026-10').ended);
  assert.equal(drafts('2026-12').ended, undefined);
  assert.equal(drafts('2026-12')['no-date'], undefined);
  assert.ok(drafts('2026-12').active);
  assert.equal(isRevenueBlockedForMonth(institutions[1], '2026-12'), true);
});
