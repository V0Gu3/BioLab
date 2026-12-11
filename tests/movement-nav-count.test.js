const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('el menú muestra solo movimientos nuevos pendientes de revisión', () => {
  const html = fs.readFileSync(require.resolve('../index.html'), 'utf8');
  const app = fs.readFileSync(require.resolve('../app.js'), 'utf8');
  assert.match(html, /id="navMovementCount" hidden/);
  assert.match(app, /updateMovementBadge\(integratedMovements\)/);
  assert.match(app, /if\(view==='movimientosView'\)acknowledgeMovements\(\)/);
  assert.doesNotMatch(app, /updateMovementBadge\(integratedMovements\.length\)/);
  assert.doesNotMatch(html, /nav-badge">8</);
});
