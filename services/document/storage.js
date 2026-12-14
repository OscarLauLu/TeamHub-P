// Adaptadores de almacenamiento de objetos para boletas y adjuntos.
// - Local (desarrollo / on-premise con volumen o NAS): STORAGE_DIR
// - Azure Blob Storage (producción en Azure): AZURE_STORAGE_CONNECTION_STRING + AZURE_STORAGE_CONTAINER
//   (cifrado SSE, soft delete y versionado se configuran en la cuenta; ver infra/azure/main.bicep)
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../packages/common/config.js';

export async function createStorage() {
  const conn = env('AZURE_STORAGE_CONNECTION_STRING', '');
  if (conn) {
    const { BlobServiceClient } = await import('@azure/storage-blob');
    const container = BlobServiceClient.fromConnectionString(conn).getContainerClient(env('AZURE_STORAGE_CONTAINER', 'receipts'));
    await container.createIfNotExists();
    return {
      kind: 'azure-blob',
      async putFromFile(key, filePath, mime) { await container.getBlockBlobClient(key).uploadFile(filePath, { blobHTTPHeaders: { blobContentType: mime } }); fs.rmSync(filePath, { force: true }); },
      async exists(key) { return container.getBlockBlobClient(key).exists(); },
      async stream(key) { const r = await container.getBlockBlobClient(key).download(); return r.readableStreamBody; },
    };
  }
  const root = path.resolve(env('STORAGE_DIR', '.data/files'));
  fs.mkdirSync(root, { recursive: true });
  return {
    kind: 'local',
    async putFromFile(key, filePath) { const dest = path.join(root, key); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(filePath, dest); },
    async exists(key) { return fs.existsSync(path.join(root, key)); },
    async stream(key) { return fs.createReadStream(path.join(root, key)); },
  };
}
