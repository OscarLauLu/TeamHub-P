// Document Service: custodia de boletas y adjuntos. Carga directa al almacenamiento mediante URL firmada de 5 min
// (equivalente a SAS de Azure Blob), validación de tipo por firma mágica, tamaño, hash SHA-256 (duplicados),
// escaneo antimalware (hook) y descargas/previsualizaciones con enlaces temporales.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { bootService, requireUser, requireInternal, audit, notFound, badRequest, forbidden, conflict, isAdmin, inTeam, hasPerm, pageParams, ApiError } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { callService, getSettings, invalidateSettings } from '../../packages/common/client.js';
import { env } from '../../packages/common/config.js';
import { v, signToken, verifyToken, todayLocal } from '../../packages/common/util.js';
import os from 'node:os';
import { createStorage } from './storage.js';

const SVC = 'document';
const TMP_DIR = path.join(os.tmpdir(), 'teamhub-uploads');
const MIME = {
  RECEIPT: ['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif', 'image/webp'],
  ATTACHMENT: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'text/plain', 'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip'],
};
const DOC_TYPES = ['BOLETA', 'FACTURA', 'RECIBO', 'TICKET', 'OTRO'];

const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(10) NOT NULL DEFAULT 'RECEIPT',
  owner_id uuid NOT NULL,
  scope varchar(8) NOT NULL DEFAULT 'PERSONAL',
  team_id uuid,
  transaction_id uuid,
  storage_key varchar(400) NOT NULL,
  file_name varchar(200) NOT NULL,
  mime_type varchar(120) NOT NULL,
  size_bytes int NOT NULL,
  sha256 char(64) NOT NULL,
  status varchar(10) NOT NULL DEFAULT 'UPLOADING',
  scan_status varchar(12) NOT NULL DEFAULT 'PENDING',
  doc_type varchar(10), series varchar(4), number varchar(10), issuer_ruc char(11), issue_date date, total numeric(14,2), igv numeric(14,2), vendor_name varchar(120),
  tx_code varchar(12), tx_amount_pen numeric(14,2), tx_date date, tx_category_id uuid, tx_category_name varchar(50), tx_category_color char(7), tx_vendor varchar(120), tx_description varchar(250), tx_status varchar(18),
  created_at timestamptz NOT NULL DEFAULT now(), uploaded_at timestamptz, deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_files_owner ON files (owner_id, kind, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_files_sha ON files (owner_id, sha256);
CREATE INDEX IF NOT EXISTS ix_files_doc ON files (issuer_ruc, series, number);
CREATE INDEX IF NOT EXISTS ix_files_tx ON files (transaction_id);
`;

// Firmas mágicas para validar que el contenido coincide con el tipo declarado.
function sniff(buf) {
  if (buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.subarray(4, 8).toString() === 'ftyp' && /heic|heix|mif1|heif|msf1/.test(buf.subarray(8, 12).toString())) return 'image/heic';
  if (buf[0] === 0x50 && buf[1] === 0x4b) return 'application/zip'; // docx/xlsx/pptx/zip
  return 'unknown';
}
const compatible = (declared, sniffed) => declared === sniffed || (sniffed === 'image/heic' && declared === 'image/heif') ||
  (sniffed === 'application/zip' && /openxmlformats|zip/.test(declared)) || (/^text\//.test(declared) && sniffed === 'unknown');

// Hook antimalware: en Azure se usa Microsoft Defender for Storage; on-premise, ClamAV (clamd). Aquí: firma EICAR + extensibilidad.
async function scan(filePath) {
  const clamHost = env('CLAMAV_HOST', '');
  const head = fs.readFileSync(filePath).subarray(0, 4096).toString('latin1');
  if (head.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) return 'QUARANTINED';
  if (!clamHost) return 'CLEAN';
  try {
    const net = await import('node:net');
    return await new Promise((resolve) => {
      const sock = net.createConnection({ host: clamHost, port: Number(env('CLAMAV_PORT', 3310)) }, () => {
        sock.write('zINSTREAM\0');
        const data = fs.readFileSync(filePath);
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        sock.write(len); sock.write(data); sock.write(Buffer.alloc(4));
      });
      let out = '';
      sock.on('data', (d) => { out += d.toString(); });
      sock.on('end', () => resolve(/FOUND/.test(out) ? 'QUARANTINED' : 'CLEAN'));
      sock.on('error', () => resolve('CLEAN'));
      sock.setTimeout(10000, () => { sock.destroy(); resolve('CLEAN'); });
    });
  } catch { return 'CLEAN'; }
}

export async function start() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const storage = await createStorage();
  return bootService({
    name: SVC, schema: 'doc', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      const mapFile = (f) => f && ({
        id: f.id, kind: f.kind, ownerId: f.owner_id, scope: f.scope, teamId: f.team_id, transactionId: f.transaction_id, fileName: f.file_name, mimeType: f.mime_type, sizeBytes: f.size_bytes,
        sha256: f.sha256, status: f.status, scanStatus: f.scan_status, docType: f.doc_type, series: f.series, number: f.number, issuerRuc: f.issuer_ruc, issueDate: f.issue_date, total: f.total, igv: f.igv, vendorName: f.vendor_name,
        transaction: f.transaction_id ? { code: f.tx_code, amountPen: f.tx_amount_pen, date: f.tx_date, categoryId: f.tx_category_id, categoryName: f.tx_category_name, categoryColor: f.tx_category_color, vendor: f.tx_vendor, description: f.tx_description, status: f.tx_status } : null,
        createdAt: f.created_at, uploadedAt: f.uploaded_at,
      });
      const getFile = async (id) => (await db.query('SELECT * FROM files WHERE id=$1 AND deleted_at IS NULL', [id])).rows[0];
      const canRead = (u, f) => f.owner_id === u.sub || (f.scope === 'TEAM' && (inTeam(u, f.team_id) && (f.kind === 'ATTACHMENT' || hasPerm(u, 'finance:team:write')) || (f.kind === 'RECEIPT' && hasPerm(u, 'finance:read:all'))));
      const canWrite = (u, f) => f.owner_id === u.sub || (f.scope === 'TEAM' && (isAdmin(u) || (inTeam(u, f.team_id) && hasPerm(u, 'finance:team:write'))));

      // ---------- 1) Solicitar URL de carga ----------
      const uploadUrl = async (req, res) => {
        const s = await getSettings();
        const kind = v.enum(req.body.kind, 'kind', ['RECEIPT', 'ATTACHMENT'], { def: req.path.includes('/receipts/') ? 'RECEIPT' : 'ATTACHMENT' });
        const fileName = v.str(req.body.fileName, 'fileName', { required: true, max: 200 }).replace(/[\\/:*?"<>|]/g, '_');
        const mime = String(req.body.mime || '').toLowerCase();
        const size = v.num(req.body.size, 'size', { required: true, min: 1 });
        const sha = String(req.body.sha256 || '').toLowerCase();
        if (!MIME[kind].includes(mime)) throw new ApiError(415, 'DOC-001', kind === 'RECEIPT' ? 'Formato no permitido (PDF, JPG, PNG, HEIC).' : 'Formato de archivo no permitido.');
        if (size > s.maxFileSizeMb * 1024 * 1024) throw new ApiError(413, 'DOC-002', `El archivo supera ${s.maxFileSizeMb} MB.`);
        if (!/^[0-9a-f]{64}$/.test(sha)) throw badRequest('DOC-004', 'Hash SHA-256 inválido.');
        const scope = v.enum(req.body.scope, 'scope', ['PERSONAL', 'TEAM'], { def: 'PERSONAL' });
        const teamId = scope === 'TEAM' ? v.uuid(req.body.teamId, 'teamId', { required: true }) : null;
        if (teamId && !inTeam(req.user, teamId)) throw forbidden();
        if (kind === 'RECEIPT' && !req.body.allowDuplicate) {
          const { rows: dup } = await db.query("SELECT id, tx_code, transaction_id FROM files WHERE owner_id=$1 AND sha256=$2 AND kind='RECEIPT' AND status='READY' AND deleted_at IS NULL LIMIT 1", [req.user.sub, sha]);
          if (dup[0]) throw conflict('DOC-003', dup[0].tx_code ? `Esta boleta ya está asociada al gasto ${dup[0].tx_code}.` : 'Esta boleta ya fue cargada anteriormente.', { duplicateOf: dup[0].id, transactionId: dup[0].transaction_id, txCode: dup[0].tx_code });
        }
        const id = randomUUID();
        const d = new Date();
        const key = `${scope === 'TEAM' ? teamId : req.user.sub}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${id}`;
        await db.query('INSERT INTO files (id, kind, owner_id, scope, team_id, storage_key, file_name, mime_type, size_bytes, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [id, kind, req.user.sub, scope, teamId, key, fileName, mime, size, sha]);
        const token = signToken({ op: 'put', id, size, sha }, 300);
        res.status(201).json({ fileId: id, receiptId: id, uploadUrl: `/api/v1/files/upload/${token}`, method: 'PUT', expiresIn: 300 });
      };
      app.post('/api/v1/receipts/upload-url', requireUser, uploadUrl);
      app.post('/api/v1/files/upload-url', requireUser, uploadUrl);

      // ---------- 2) Carga directa (URL firmada) ----------
      app.put('/api/v1/files/upload/:token', async (req, res) => {
        const t = verifyToken(req.params.token);
        if (!t || t.op !== 'put') throw new ApiError(403, 'DOC-005', 'El enlace de carga expiró. Inténtalo nuevamente.');
        const f = await getFile(t.id);
        if (!f || f.status !== 'UPLOADING') throw conflict('DOC-006', 'El archivo ya fue cargado.');
        const tmp = path.join(TMP_DIR, `${f.id}.part`);
        const hash = createHash('sha256');
        let bytes = 0;
        const meter = new Transform({ transform(chunk, _e, cb) { bytes += chunk.length; if (bytes > t.size) return cb(new ApiError(413, 'DOC-002', 'El archivo supera el tamaño declarado.')); hash.update(chunk); cb(null, chunk); } });
        try { await pipeline(req, meter, fs.createWriteStream(tmp)); } catch (e) { fs.rmSync(tmp, { force: true }); throw e instanceof ApiError ? e : new ApiError(400, 'DOC-007', 'La carga se interrumpió.'); }
        const digest = hash.digest('hex');
        if (bytes !== t.size || digest !== t.sha) { fs.rmSync(tmp, { force: true }); throw badRequest('DOC-008', 'El archivo recibido no coincide con el declarado (tamaño o hash).'); }
        const fd = fs.openSync(tmp, 'r'); const head = Buffer.alloc(16); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
        if (!compatible(f.mime_type, sniff(head))) { fs.rmSync(tmp, { force: true }); throw new ApiError(415, 'DOC-001', 'El contenido del archivo no corresponde a su formato.'); }
        const scanStatus = await scan(tmp); // escaneo antes de persistir
        await storage.putFromFile(f.storage_key, tmp, f.mime_type);
        await db.tx(async (q) => {
          await q.query("UPDATE files SET status='READY', scan_status=$2, uploaded_at=now() WHERE id=$1", [f.id, scanStatus]);
          await enqueue(q, SVC, scanStatus === 'QUARANTINED' ? 'receipt.quarantined' : 'receipt.uploaded', { receiptId: f.id, ownerId: f.owner_id, fileName: f.file_name, kind: f.kind, sha256: digest }, f.id);
        });
        if (scanStatus === 'QUARANTINED') throw new ApiError(422, 'DOC-009', 'El archivo fue puesto en cuarentena por el antivirus.');
        res.status(201).json({ ok: true, fileId: f.id, scanStatus });
      });

      // ---------- 3) Metadatos del comprobante + vínculo con el gasto ----------
      app.post('/api/v1/receipts/:id/complete', requireUser, async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canWrite(req.user, f)) throw notFound('Boleta');
        if (f.status !== 'READY') throw conflict('DOC-010', 'La boleta aún no termina de cargarse.');
        const b = req.body;
        const ruc = v.str(b.issuerRuc, 'issuerRuc', { max: 11 });
        if (ruc && !/^\d{11}$/.test(ruc)) throw badRequest('DOC-011', 'El RUC debe tener 11 dígitos.', { field: 'issuerRuc' });
        const series = v.str(b.series, 'series', { max: 4 })?.toUpperCase() || null;
        const number = v.str(b.number, 'number', { max: 10 }) || null;
        let possibleDuplicate = null;
        if (ruc && series && number) {
          const { rows } = await db.query("SELECT id, tx_code FROM files WHERE issuer_ruc=$1 AND series=$2 AND number=$3 AND id<>$4 AND deleted_at IS NULL AND (owner_id=$5 OR team_id IS NOT DISTINCT FROM $6) LIMIT 1", [ruc, series, number, f.id, f.owner_id, f.team_id]);
          if (rows[0]) possibleDuplicate = { id: rows[0].id, txCode: rows[0].tx_code };
          if (rows[0] && !b.confirmDuplicate) throw conflict('DOC-012', `Posible duplicado: ya existe el comprobante ${series}-${number} del RUC ${ruc}${rows[0].tx_code ? ` (gasto ${rows[0].tx_code})` : ''}.`, { possibleDuplicate });
        }
        const tx = b.transactionId ? await fetchTx(b.transactionId) : null;
        await db.tx(async (q) => {
          await q.query('UPDATE files SET doc_type=$2, series=$3, number=$4, issuer_ruc=$5, issue_date=$6, total=$7, igv=$8, vendor_name=$9 WHERE id=$1', [
            f.id, v.enum(b.docType, 'docType', DOC_TYPES), series, number, ruc, v.date(b.issueDate, 'issueDate'), v.num(b.total, 'total', { min: 0 }), v.num(b.igv, 'igv', { min: 0 }), v.str(b.vendorName, 'vendorName', { max: 120 })]);
          if (tx) await linkTx(q, req, f, tx);
          await audit(q, SVC, req, 'receipt', f.id, 'COMPLETE', { series, number, ruc });
        });
        res.json({ ...mapFile(await getFile(f.id)), possibleDuplicate });
      });
      // La consulta al Finance Service se hace ANTES de abrir la transacción local.
      const fetchTx = (transactionId) => callService('finance', 'GET', `/internal/transactions/${v.uuid(transactionId, 'transactionId', { required: true })}`);
      async function linkTx(q, req, f, tx) {
        const allowed = tx.ownerScope === 'PERSONAL' ? tx.ownerId === req.user.sub : (inTeam(req.user, tx.ownerId) || isAdmin(req.user));
        if (!allowed || tx.txType !== 'EXPENSE') throw forbidden('No puedes vincular la boleta a ese gasto.');
        if (f.transaction_id && f.transaction_id !== tx.id) await enqueue(q, SVC, 'receipt.unlinked', { receiptId: f.id, transactionId: f.transaction_id }, f.id);
        await q.query(`UPDATE files SET transaction_id=$2, scope=$3, team_id=$4, tx_code=$5, tx_amount_pen=$6, tx_date=$7, tx_category_id=$8, tx_category_name=$9, tx_category_color=$10, tx_vendor=$11, tx_description=$12, tx_status=$13 WHERE id=$1`,
          [f.id, tx.id, tx.ownerScope, tx.ownerScope === 'TEAM' ? tx.ownerId : null, tx.code, tx.amountPen, tx.date, tx.parentCategoryId, tx.parentCategoryName, tx.parentCategoryColor, tx.vendor, tx.description, tx.status]);
        await enqueue(q, SVC, 'receipt.linked', { receiptId: f.id, transactionId: tx.id }, f.id);
      }
      app.post('/api/v1/receipts/:id/link', requireUser, async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canWrite(req.user, f)) throw notFound('Boleta');
        const tx = await fetchTx(req.body.transactionId);
        await db.tx(async (q) => { await linkTx(q, req, f, tx); await audit(q, SVC, req, 'receipt', f.id, 'LINK', { transactionId: req.body.transactionId }); });
        res.json(mapFile(await getFile(f.id)));
      });
      app.post('/api/v1/receipts/:id/unlink', requireUser, async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canWrite(req.user, f)) throw notFound('Boleta');
        if (f.transaction_id) await db.tx(async (q) => {
          await q.query('UPDATE files SET transaction_id=NULL, tx_code=NULL, tx_amount_pen=NULL, tx_date=NULL, tx_category_id=NULL, tx_category_name=NULL, tx_category_color=NULL, tx_vendor=NULL, tx_description=NULL, tx_status=NULL WHERE id=$1', [f.id]);
          await enqueue(q, SVC, 'receipt.unlinked', { receiptId: f.id, transactionId: f.transaction_id }, f.id);
        });
        res.json(mapFile(await getFile(f.id)));
      });
      app.delete('/api/v1/receipts/:id', requireUser, async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canWrite(req.user, f)) throw notFound('Boleta');
        await db.tx(async (q) => {
          await q.query('UPDATE files SET deleted_at=now() WHERE id=$1', [f.id]); // borrado lógico; purga física por retención
          if (f.transaction_id) await enqueue(q, SVC, 'receipt.unlinked', { receiptId: f.id, transactionId: f.transaction_id }, f.id);
          await audit(q, SVC, req, 'receipt', f.id, 'DELETE', { fileName: f.file_name });
        });
        res.status(204).end();
      });

      // ---------- Búsqueda (UC-41) ----------
      app.get('/api/v1/receipts', requireUser, async (req, res) => {
        const u = req.user;
        const p = []; const where = ["f.kind='RECEIPT'", 'f.deleted_at IS NULL', "f.status='READY'"];
        const add = (c, val) => { p.push(val); where.push(c.replace(/\$\?/g, `$${p.length}`)); };
        const scope = v.enum(req.query.scope, 'scope', ['PERSONAL', 'TEAM'], { def: 'PERSONAL' });
        if (scope === 'PERSONAL') { add("f.owner_id=$? AND f.scope='PERSONAL'", u.sub); }
        else {
          const teamId = v.uuid(req.query.teamId, 'teamId', { required: true });
          if (!(isAdmin(u) || hasPerm(u, 'finance:read:all') || (inTeam(u, teamId) && hasPerm(u, 'finance:team:write')))) { add('f.owner_id=$?', u.sub); }
          add("f.scope='TEAM' AND f.team_id=$?", teamId);
        }
        if (req.query.from) add('COALESCE(f.tx_date, f.issue_date, f.created_at::date) >= $?', v.date(req.query.from, 'from'));
        if (req.query.to) add('COALESCE(f.tx_date, f.issue_date, f.created_at::date) <= $?', v.date(req.query.to, 'to'));
        if (req.query.month) { add("COALESCE(f.tx_date, f.issue_date, f.created_at::date) >= $?::date", `${req.query.month}-01`); add("COALESCE(f.tx_date, f.issue_date, f.created_at::date) < ($?::date + interval '1 month')", `${req.query.month}-01`); }
        if (req.query.ruc) add('f.issuer_ruc LIKE $?', `${req.query.ruc}%`);
        if (req.query.number) add("(f.number LIKE $? OR (f.series || '-' || f.number) ILIKE $?)", `%${req.query.number}%`);
        if (req.query.categoryId) add('f.tx_category_id=$?', req.query.categoryId);
        if (req.query.docType) add('f.doc_type=$?', req.query.docType);
        if (req.query.linked === 'false') where.push('f.transaction_id IS NULL');
        if (req.query.minAmount) add('COALESCE(f.tx_amount_pen, f.total) >= $?', Number(req.query.minAmount));
        if (req.query.maxAmount) add('COALESCE(f.tx_amount_pen, f.total) <= $?', Number(req.query.maxAmount));
        if (req.query.q) add("lower(coalesce(f.file_name,'') || ' ' || coalesce(f.tx_vendor,'') || ' ' || coalesce(f.vendor_name,'') || ' ' || coalesce(f.tx_description,'') || ' ' || coalesce(f.tx_code,'')) LIKE $?", `%${String(req.query.q).toLowerCase()}%`);
        const { limit, offset, next } = pageParams(req, 48, 200);
        const { rows } = await db.query(`SELECT f.* FROM files f WHERE ${where.join(' AND ')} ORDER BY COALESCE(f.tx_date, f.issue_date, f.created_at::date) DESC, f.created_at DESC LIMIT ${limit} OFFSET ${offset}`, p);
        res.json({ items: rows.map(mapFile), nextCursor: next(rows.length) });
      });
      app.get('/api/v1/receipts/:id', requireUser, async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canRead(req.user, f)) throw notFound('Boleta');
        res.json(mapFile(f));
      });

      // ---------- Descarga / vista previa (enlace temporal de 5 min) ----------
      const signedUrl = (mode) => async (req, res) => {
        const f = await getFile(req.params.id);
        if (!f || !canRead(req.user, f)) throw notFound('Archivo');
        if (f.scan_status === 'QUARANTINED') throw forbidden('Archivo en cuarentena.');
        if (f.status !== 'READY') throw conflict('DOC-010', 'El archivo aún no termina de cargarse.');
        if (mode === 'download') await db.tx((q) => audit(q, SVC, req, 'file', f.id, 'DOWNLOAD', { fileName: f.file_name }));
        res.json({ url: `/api/v1/files/download/${signToken({ op: 'get', id: f.id, mode }, 300)}`, expiresIn: 300 });
      };
      app.get('/api/v1/receipts/:id/download-url', requireUser, signedUrl('download'));
      app.get('/api/v1/receipts/:id/preview-url', requireUser, signedUrl('inline'));
      app.get('/api/v1/files/:id/download-url', requireUser, signedUrl('download'));
      app.get('/api/v1/files/:id/preview-url', requireUser, signedUrl('inline'));
      app.get('/api/v1/files/download/:token', async (req, res) => {
        const t = verifyToken(req.params.token);
        if (!t || t.op !== 'get') throw new ApiError(403, 'DOC-005', 'El enlace expiró.');
        const f = await getFile(t.id);
        if (!f) throw notFound('Archivo');
        if (!(await storage.exists(f.storage_key))) throw notFound('Archivo');
        res.setHeader('Content-Type', f.mime_type);
        res.setHeader('Content-Length', f.size_bytes);
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
        res.setHeader('Content-Disposition', `${t.mode === 'inline' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.file_name)}`);
        (await storage.stream(f.storage_key)).pipe(res);
      });

      app.get('/internal/files/:id', requireInternal, async (req, res) => { const f = await getFile(req.params.id); if (!f) throw notFound('Archivo'); res.json(mapFile(f)); });

      // ---------- Eventos: mantener datos del gasto desnormalizados (búsqueda por monto/categoría) ----------
      await bus.subscribe(['expense.*', 'settings.updated'], idempotent(db, async (evt) => {
        if (evt.type === 'settings.updated') return invalidateSettings();
        const t = evt.data;
        await db.tx(async (q) => {
          // Boletas enviadas al crear/editar el gasto (receiptIds): se vinculan.
          for (const rid of t.receiptIds || []) {
            const { rows } = await q.query('SELECT id, transaction_id FROM files WHERE id=$1 AND deleted_at IS NULL', [rid]);
            if (rows[0] && rows[0].transaction_id !== t.id) await q.query('UPDATE files SET transaction_id=$2 WHERE id=$1', [rid, t.id]);
          }
          await q.query(`UPDATE files SET scope=$2, team_id=$3, tx_code=$4, tx_amount_pen=$5, tx_date=$6, tx_category_id=$7, tx_category_name=$8, tx_category_color=$9, tx_vendor=$10, tx_description=$11, tx_status=$12 WHERE transaction_id=$1`,
            [t.id, t.ownerScope, t.ownerScope === 'TEAM' ? t.ownerId : null, t.code, t.amountPen, t.date, t.parentCategoryId, t.parentCategoryName, t.parentCategoryColor, t.vendor, t.description, t.status]);
        });
      }));
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
