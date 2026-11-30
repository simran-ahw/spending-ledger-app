import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../supabase/functions/_shared/logic.js';

const S = L.withDefaults({ income: 5000, target: 800 }); // fixed: Rent, Loan, Bills
let n = 0; const it = (date, amount, category, extra = {}) => ({ id: 'x' + (n++), date, amount, category, ...extra });
const daily = (from, to, amt, cat = 'Groceries') => { const out = []; for (let d = from; d <= to; d = L.addDays(d, 1)) out.push(it(d, amt, cat)); return out; };
const close = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.006, `${msg}: got ${a}, expected ${b}`);
const octFixed = [it('2026-10-01', 1800, 'Rent'), it('2026-10-10', 200, 'Bills')];

test('A. steady spending mid-month', () => {
  const items = [...octFixed, ...daily('2026-10-01', '2026-10-31', 30), it('2026-11-01', 1800, 'Rent'), ...daily('2026-11-01', '2026-11-15', 40)];
  const O = L.savingsOutlook(items, S, '2026-11', '2026-11-15');
  close(O.flex, 600, 'flex so far'); close(O.fixed, 1800, 'fixed so far'); close(O.fixedExp, 2000, 'expected fixed'); close(O.remFixed, 200, 'fixed still to come');
  close(O.avgDay, 40, '7-day average'); assert.equal(O.left, 15);
  close(O.projSpend, 1800 + 600 + 200 + 40 * 15, 'projected spend'); close(O.projSaved, 1800, 'projected savings'); close(O.gap, 1000, 'vs target');
  close(O.neededDay, (5000 - 800 - 2000 - 600) / 15, 'max per day to hit target');
});

test('B. recent spike pulls the projection below target', () => {
  const items = [...octFixed, it('2026-11-01', 1800, 'Rent'), ...daily('2026-11-01', '2026-11-08', 20), ...daily('2026-11-09', '2026-11-15', 100, 'Eating out')];
  const O = L.savingsOutlook(items, S, '2026-11', '2026-11-15');
  close(O.flex, 860, 'flex'); close(O.avgDay, 100, 'avg uses only the past 7 days');
  close(O.projSaved, 5000 - (1800 + 860 + 200 + 1500), 'projected'); close(O.gap, -160, 'short of target');
  close(O.neededDay, 1340 / 15, 'needed per day');
});

test('C. last day of the month: projection equals actual plus fixed still due', () => {
  const items = [...octFixed, it('2026-11-01', 1800, 'Rent'), ...daily('2026-11-01', '2026-11-30', 25)];
  const O = L.savingsOutlook(items, S, '2026-11', '2026-11-30');
  assert.equal(O.left, 0); assert.equal(O.neededDay, null);
  close(O.projSpend, 1800 + 750 + 200, 'projected = spent + remaining fixed');
});

test('D. new user with 3 days of data averages over 3 days, not 7', () => {
  const items = daily('2026-11-13', '2026-11-15', 30);
  const O = L.savingsOutlook(items, S, '2026-11', '2026-11-15');
  assert.equal(O.avgDays, 3); close(O.avgDay, 30, 'avg');
  close(O.projSaved, 5000 - (90 + 30 * 15), 'no fixed history → none expected');
});

test('E. target out of reach even with no more everyday spending', () => {
  const s = { ...S, income: 3000 };
  const items = [it('2026-11-01', 1800, 'Rent'), ...daily('2026-11-01', '2026-11-15', 40)];
  const O = L.savingsOutlook(items, s, '2026-11', '2026-11-15');
  assert.ok(O.neededDay < 0, 'needed per day is negative'); assert.ok(O.gap < 0);
});

test('F. past month uses the actual result', () => {
  const items = [...octFixed, ...daily('2026-10-01', '2026-10-31', 30)];
  const O = L.savingsOutlook(items, S, '2026-10', '2026-11-15');
  assert.equal(O.kind, 'past'); close(O.spent, 2930, 'spent'); close(O.saved, 2070, 'saved'); close(O.gap, 1270, 'gap');
  close(O.avgDay, 30, 'avg/day'); close(O.neededDay, (5000 - 800 - 2000) / 31, 'per day that would hit target');
});

test('G. early in the month the 7-day window reaches back into last month', () => {
  const items = [...daily('2026-11-27', '2026-12-03', 50)];
  const O = L.savingsOutlook(items, S, '2026-12', '2026-12-03');
  assert.equal(O.avgDays, 7); close(O.avgDay, 50, 'avg spans Nov 27–Dec 3'); close(O.flex, 150, 'December flex only');
  close(O.projSaved, 5000 - (150 + 50 * 28), 'projection');
});

test('H. split receipts and future-dated entries', () => {
  const items = [it('2026-11-01', 1800, 'Rent'), it('2026-11-10', 100, 'Groceries', { splits: [{ category: 'Groceries', amount: 70 }, { category: 'Bills', amount: 30 }] }), it('2026-11-25', 500, 'Shopping')];
  const O = L.savingsOutlook(items, S, '2026-11', '2026-11-15');
  close(O.fixed, 1830, 'fixed part of split counted as fixed'); close(O.flex, 70, 'future-dated Nov 25 excluded');
  close(O.avgDay, 70 / 7, 'avg'); assert.equal(L.savingsOutlook(items, S, '2026-12', '2026-11-15'), null);
});

test('daily notification uses the same pace', () => {
  const items = [...octFixed, it('2026-11-01', 1800, 'Rent'), ...daily('2026-11-01', '2026-11-08', 20), ...daily('2026-11-09', '2026-11-15', 100, 'Eating out')];
  const d = L.dailySummary(items, S, '2026-11-15', null);
  assert.match(d.body, /At \$100\.00\/day you're on pace to miss your savings target by \$160\.00/);
});
