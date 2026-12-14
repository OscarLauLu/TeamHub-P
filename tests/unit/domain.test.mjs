// Pruebas unitarias de reglas de dominio (sin infraestructura). Ejecutar: pnpm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTransition, eventFor, normalizeRule, expand, parseDuration, parseQuickTask, localToUtc } from '../../services/productivity/logic.js';
import { hashPassword, verifyPassword, checkPasswordPolicy, newTotpSecret, totpNow, verifyTotp, base32Encode, base32Decode } from '../../services/auth/crypto.js';
import { patternToRegex } from '../../packages/common/bus.js';
import { encrypt, decrypt, signToken, verifyToken, isoWeek, weekRange, addDays } from '../../packages/common/util.js';

test('máquina de estados: transiciones válidas e inválidas (sección 2.5)', () => {
  assert.equal(applyTransition('PENDING', 'start'), 'IN_PROGRESS');
  assert.equal(applyTransition('IN_PROGRESS', 'complete'), 'DONE');
  assert.equal(applyTransition('DONE', 'reopen'), 'IN_PROGRESS');
  assert.throws(() => applyTransition('CANCELLED', 'start'), /ACT-002|No se puede/);
  assert.throws(() => applyTransition('IN_PROGRESS', 'block'), (e) => e.code === 'ACT-004'); // motivo obligatorio
  assert.equal(applyTransition('IN_PROGRESS', 'block', { reason: 'Proveedor' }), 'BLOCKED');
  assert.equal(eventFor('IN_PROGRESS', 'PENDING'), 'return');
  assert.equal(eventFor('BLOCKED', 'DONE'), null);
});

test('recurrencia RRULE: semanal L y V y último día hábil del mes', () => {
  const r = normalizeRule('FREQ=WEEKLY;BYDAY=MO,FR', '2026-12-14');
  assert.deepEqual(expand(r, '2026-12-14', '2026-12-14', '2026-12-27'), ['2026-12-14', '2026-12-18', '2026-12-21', '2026-12-25']);
  const m = normalizeRule('FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '2026-01-01');
  assert.deepEqual(expand(m, '2026-01-01', '2026-01-01', '2026-03-31'), ['2026-01-30', '2026-02-27', '2026-03-31']);
  assert.throws(() => normalizeRule('FREQ=DAILY;COUNT=1', '2026-12-10', '2026-12-09'), (e) => e.code === 'ACT-003');
  assert.throws(() => normalizeRule('cualquier cosa', '2026-12-10'), (e) => e.code === 'ACT-005');
});

test('duraciones de registro de tiempo', () => {
  assert.equal(parseDuration('1h30'), 90);
  assert.equal(parseDuration('90m'), 90);
  assert.equal(parseDuration('1.5'), 90);
  assert.equal(parseDuration('1,5'), 90);
  assert.equal(parseDuration('2h'), 120);
  assert.equal(parseDuration('1:15'), 75);
  assert.ok(Number.isNaN(parseDuration('mucho')));
});

test('pendiente rápido con atajos (UC-23)', () => {
  const t = parseQuickTask('Enviar informe viernes 5pm !alta #Seguridad', '2026-12-10'); // jueves
  assert.equal(t.title, 'Enviar informe');
  assert.equal(t.date, '2026-12-11');
  assert.equal(t.time, '17:00');
  assert.equal(t.priority, 'HIGH');
  assert.equal(t.project, 'Seguridad');
  assert.equal(parseQuickTask('Llamar mañana', '2026-12-10').date, '2026-12-11');
  assert.equal(parseQuickTask('Pagar 05/01', '2026-12-10').date, '2027-01-05');
  assert.equal(localToUtc('2026-12-11', '17:00'), '2026-12-11T22:00:00.000Z'); // Lima UTC-5
});

test('Argon2id y política de contraseñas (RF-006)', async () => {
  const h = await hashPassword('Clave#Segura2026');
  assert.match(h, /^\$argon2id\$/);
  assert.ok(await verifyPassword('Clave#Segura2026', h));
  assert.ok(!(await verifyPassword('otra', h)));
  assert.ok((await checkPasswordPolicy('corta')).length > 0);
  assert.ok((await checkPasswordPolicy('anatorres2026A!', 'anatorres@x.pe')).some((e) => e.includes('usuario')));
  assert.equal((await checkPasswordPolicy('Clave#Segura2026', 'ana@x.pe')).length, 0);
});

test('TOTP RFC 6238 y base32', () => {
  const s = newTotpSecret();
  assert.ok(verifyTotp(s, totpNow(s)));
  assert.ok(!verifyTotp(s, '000000') || totpNow(s) === '000000');
  assert.equal(base32Decode(base32Encode(Buffer.from('hola mundo'))).toString(), 'hola mundo');
});

test('utilidades: cifrado de secretos, URLs firmadas, semanas ISO, patrones de eventos', () => {
  assert.equal(decrypt(encrypt('secreto')), 'secreto');
  const tk = signToken({ op: 'get', id: 'x' }, 60);
  assert.equal(verifyToken(tk).id, 'x');
  assert.equal(verifyToken(tk.slice(0, -2) + 'aa'), null);
  assert.equal(isoWeek('2026-12-10'), '2026-W50');
  assert.deepEqual(weekRange('2026-W50'), { from: '2026-12-07', to: '2026-12-13' });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.ok(patternToRegex('expense.*').test('expense.created'));
  assert.ok(!patternToRegex('expense.*').test('income.created'));
  assert.ok(patternToRegex('#').test('lo.que.sea'));
});
