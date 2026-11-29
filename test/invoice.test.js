const assert = require('node:assert/strict');
const test = require('node:test');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder() {
  // Order placement stores HSN and the billed totals, with no rate on the lines.
  return {
    id: 1,
    date: '01/04/2025',
    customer: 'Walk-in',
    status: 'completed',
    items: [
      { id: 1, name: 'Rice', hsn: '1006', price: 600, qty: 2 },
      { id: 2, name: 'Ghee', hsn: '0405', price: 600, qty: 1 }
    ],
    coupon: 'SAVE10',
    subtotal: 1800,
    discount: 150,
    tax: 121,
    total: 1771
  };
}

test('invoice matches the billed total and discounted line GST for a mixed-rate order', () => {
  const order = billedOrder();
  const { rows, ...totals } = invoice.computeInvoiceFigures(order);

  assert.deepEqual({
    ...totals,
    lineGst: rows.map(({ gstPercent, lineTax }) => ({ gstPercent, lineTax }))
  }, {
    subtotal: 1800, discount: 150, tax: 121,
    cgst: 60.5, sgst: 60.5, total: 1771,
    lineGst: [{ gstPercent: 5, lineTax: 55 }, { gstPercent: 12, lineTax: 66 }]
  });
});

test('checkout caps and apportions the coupon before calculating line GST', () => {
  const order = billedOrder();
  const { lines, ...totals } = pricing.computeTotals(order.items, order.coupon);

  assert.deepEqual(totals, {
    subtotal: 1800, discount: 150, taxable: 1650,
    tax: 121, cgst: 60.5, sgst: 60.5, total: 1771
  });
  assert.deepEqual(lines.map(({ gstPercent, discount, taxable, tax }) => (
    { gstPercent, discount, taxable, tax }
  )), [
    { gstPercent: 5, discount: 100, taxable: 1100, tax: 55 },
    { gstPercent: 12, discount: 50, taxable: 550, tax: 66 }
  ]);
});

test('invoice follows the checkout minimum for a flat coupon', () => {
  const items = [{ name: 'Rice', hsn: '1006', price: 100, qty: 1, gstRate: 5 }];

  const { discount, tax, total } = invoice.computeInvoiceFigures({ items, coupon: 'FLAT50' });
  assert.deepEqual({ discount, tax, total }, { discount: 0, tax: 5, total: 105 });
});

test('printed HTML shows billed line GST and totals without a mismatch warning', () => {
  const html = invoice.render(billedOrder());

  assert.ok(html.includes('<td class="r">5%</td><td class="r">₹55.00</td>'));
  assert.ok(html.includes('<td class="r">12%</td><td class="r">₹66.00</td>'));
  assert.ok(html.includes('CGST + SGST (Total GST)</td><td class="r">₹121.00</td>'));
  assert.ok(html.includes('Invoice Total</td><td class="r">₹1771.00</td>'));
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('reconciliation matches checkout figures, flags stale totals, and skips cancelled orders', () => {
  const order = billedOrder();
  const stale = { ...order, id: 2, total: 1761 };
  const result = reports.getGstReconciliation({
    orders: [order, stale, { ...order, id: 3, status: 'cancelled' }]
  });

  assert.equal(result.totalChecked, 2);
  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 10);
  assert.deepEqual(result.rows.map(({ orderId, invoiceTax, invoiceTotal, delta, matched }) => (
    { orderId, invoiceTax, invoiceTotal, delta, matched }
  )), [
    { orderId: 1, invoiceTax: 121, invoiceTotal: 1771, delta: 0, matched: true },
    { orderId: 2, invoiceTax: 121, invoiceTotal: 1771, delta: 10, matched: false }
  ]);
  assert.match(invoice.render(stale), /differs from Order Ledger recorded total .* by \+₹10\.00/);
});

test('CURRENT BEHAVIOUR: a GST-only mismatch is reported without an invoice warning', () => {
  const order = {
    ...billedOrder(),
    items: [{ name: 'Tea', hsn: '0902', price: 100, qty: 1 }],
    coupon: '',
    subtotal: 100,
    discount: 0,
    tax: 17,
    total: 118
  };
  const result = reports.getGstReconciliation({ orders: [order] });

  assert.equal(result.mismatchCount, 1);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].invoiceTax, 18);
  assert.equal(result.rows[0].matched, false);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
