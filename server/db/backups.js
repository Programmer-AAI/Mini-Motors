import { createHash, randomUUID } from 'node:crypto';
import { chmod, copyFile, cp, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { backupDirectory, databasePath, productUploadsDirectory } from './paths.js';

const backupPrefix = 'mini-motors-';
const snapshotName = 'database.sqlite';
const manifestName = 'manifest.json';
const maxBackupCount = Math.max(2, Number.parseInt(process.env.MINI_MOTORS_BACKUP_RETENTION || '30', 10) || 30);

const sha256File = async path => createHash('sha256').update(await readFile(path)).digest('hex');

function safeRelativeName(value) {
  return typeof value === 'string' && value.length <= 180 &&
    !value.includes('\\') && !value.startsWith('/') &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && /^[A-Za-z0-9._-]+$/.test(part));
}

async function inspectDatabase(path, { cleanupSidecars = false } = {}) {
  const snapshot = new Database(path, { readonly: true, fileMustExist: true });
  let images;
  try {
    const integrity = snapshot.pragma('integrity_check', { simple: true });
    const foreignKeys = snapshot.pragma('foreign_key_check');
    if (integrity !== 'ok' || foreignKeys.length) throw new Error('Database integrity verification failed.');
    images = snapshot.prepare("SELECT image FROM products WHERE image LIKE 'assets/products/%'").all().map(row => row.image.slice('assets/products/'.length));
  } finally {
    snapshot.close();
    if (cleanupSidecars) {
      for (const suffix of ['-wal', '-shm', '-journal']) await rm(`${path}${suffix}`, { force: true });
    }
  }
  return images;
}

async function listUploadFiles(directory) {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const files = [];
  for (const entry of entries) {
    if (!safeRelativeName(entry.name)) throw new Error(`Unsafe upload filename found: ${entry.name}`);
    const absolute = join(directory, entry.name);
    const details = await lstat(absolute);
    if (details.isSymbolicLink() || !details.isFile()) throw new Error(`Unexpected non-file item in uploaded images: ${entry.name}`);
    if (!/\.(?:jpg|jpeg|png|webp)$/i.test(entry.name)) throw new Error(`Unsupported item in uploaded images: ${entry.name}`);
    files.push({ name: entry.name, absolute, size: details.size });
  }
  return files;
}

export async function verifyBackup(path) {
  const backupPath = resolve(path);
  const manifestPath = join(backupPath, manifestName);
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch { throw new Error('Backup manifest is missing or invalid.'); }
  if (manifest.version !== 1 || manifest.database?.file !== snapshotName || !Array.isArray(manifest.uploads)) {
    throw new Error('Backup format is not supported.');
  }

  const databaseFile = join(backupPath, snapshotName);
  const databaseStat = await lstat(databaseFile);
  if (!databaseStat.isFile() || databaseStat.isSymbolicLink() || !/^[\da-f]{64}$/i.test(manifest.database.sha256 || '')) {
    throw new Error('Backup database file is missing or unsafe.');
  }
  if (await sha256File(databaseFile) !== manifest.database.sha256) throw new Error('Backup database checksum does not match.');
  const referenced = await inspectDatabase(databaseFile, { cleanupSidecars: true });
  const uploadedFiles = new Set();
  const productsDirectory = join(backupPath, 'products');
  const productsDirectoryStat = await lstat(productsDirectory);
  if (!productsDirectoryStat.isDirectory() || productsDirectoryStat.isSymbolicLink()) throw new Error('Backup product-image folder is missing or unsafe.');
  const directoryEntries = await readdir(productsDirectory, { withFileTypes: true });
  const manifestNames = new Set(manifest.uploads.map(item => item?.file));
  if (directoryEntries.length !== manifestNames.size || directoryEntries.some(entry => !entry.isFile() || !manifestNames.has(entry.name))) {
    throw new Error('Backup product-image folder contains unexpected files.');
  }
  for (const item of manifest.uploads) {
    if (!safeRelativeName(item.file) || item.file.includes('/') || !Number.isSafeInteger(item.size) || item.size < 0 || !/^[\da-f]{64}$/i.test(item.sha256 || '')) throw new Error('Backup contains invalid image metadata.');
    if (uploadedFiles.has(item.file)) throw new Error('Backup contains duplicate image filenames.');
    const imagePath = join(productsDirectory, item.file);
    const details = await lstat(imagePath);
    if (!details.isFile() || details.isSymbolicLink() || details.size !== item.size || await sha256File(imagePath) !== item.sha256) {
      throw new Error(`Backup image verification failed: ${item.file}`);
    }
    uploadedFiles.add(item.file);
  }
  for (const image of referenced) {
    if (!safeRelativeName(image) || image.includes('/') || !uploadedFiles.has(image)) {
      throw new Error(`A database product image is missing from the backup: ${image}`);
    }
  }
  return { backupPath, manifest, productsImages: manifest.uploads.length, integrity: 'ok' };
}

async function pruneBackups(directory, protectedPath = '') {
  const protectedResolved = protectedPath ? resolve(protectedPath) : '';
  const items = await readdir(directory, { withFileTypes: true });
  const backups = [];
  for (const item of items) {
    if (!item.isDirectory() || !item.name.startsWith(backupPrefix)) continue;
    const path = join(directory, item.name);
    let createdAt;
    try {
      const manifest = JSON.parse(await readFile(join(path, manifestName), 'utf8'));
      createdAt = Date.parse(manifest.createdAt);
    } catch {}
    if (!Number.isFinite(createdAt)) createdAt = (await stat(path)).mtimeMs;
    backups.push({ path, createdAt });
  }
  backups.sort((a, b) => b.createdAt - a.createdAt);
  const keep = new Set(protectedResolved && backups.some(item => item.path === protectedResolved) ? [protectedResolved] : []);
  for (const backup of backups) {
    if (keep.size >= maxBackupCount) break;
    keep.add(backup.path);
  }
  for (const backup of backups) if (!keep.has(backup.path)) await rm(backup.path, { recursive: true, force: true });
}

export async function createBackup({ label = 'scheduled', preservePath = '' } = {}) {
  if (!['scheduled', 'manual', 'before-restore'].includes(label)) throw new Error('Unsupported backup label.');
  const { db } = await import('./database.js');
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  const id = `${backupPrefix}${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID()}`;
  const staging = join(backupDirectory, `.staging-${id}`);
  const output = join(backupDirectory, `${label === 'scheduled' ? backupPrefix : `${backupPrefix}${label}-`}${id.slice(backupPrefix.length)}`);
  await mkdir(staging, { mode: 0o700 });
  await mkdir(join(staging, 'products'), { mode: 0o700 });
  try {
    const databaseFile = join(staging, snapshotName);
    await db.backup(databaseFile);
    await chmod(databaseFile, 0o600).catch(() => {});
    const referenced = await inspectDatabase(databaseFile, { cleanupSidecars: true });
    const files = await listUploadFiles(productUploadsDirectory);
    const fileNames = new Set(files.map(file => file.name));
    for (const name of referenced) {
      if (!safeRelativeName(name) || name.includes('/') || !fileNames.has(name)) {
        throw new Error(`Cannot back up because a product image is missing: ${name}`);
      }
    }

    const uploads = [];
    for (const file of files) {
      const destination = join(staging, 'products', file.name);
      await copyFile(file.absolute, destination);
      await chmod(destination, 0o600).catch(() => {});
      uploads.push({ file: file.name, size: file.size, sha256: await sha256File(destination) });
    }
    const manifest = {
      version: 1,
      createdAt: new Date().toISOString(),
      database: { file: snapshotName, sha256: await sha256File(databaseFile) },
      uploads
    };
    await writeFile(join(staging, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await verifyBackup(staging);
    await rename(staging, output);
    await pruneBackups(backupDirectory, preservePath);
    return { path: output, createdAt: manifest.createdAt, uploads: uploads.length };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function restoreBackup(path) {
  const verified = await verifyBackup(path);
  let safetyCopy = null;
  try { safetyCopy = await createBackup({ label: 'before-restore', preservePath: verified.backupPath }); }
  catch (error) { console.warn(`Could not create a complete pre-restore backup: ${error.message}`); }
  const id = randomUUID();
  const dbStage = `${databasePath}.restore-${id}`;
  const uploadStage = `${productUploadsDirectory}.restore-${id}`;
  const dbOld = `${databasePath}.old-${id}`;
  const uploadOld = `${productUploadsDirectory}.old-${id}`;
  const sidecars = ['-wal', '-shm', '-journal'];
  const movedSidecars = [];
  let movedDatabase = false;
  let movedUploads = false;
  let installedDatabase = false;
  let installedUploads = false;

  try {
    await mkdir(dirname(databasePath), { recursive: true });
    await mkdir(dirname(productUploadsDirectory), { recursive: true });
    await copyFile(join(verified.backupPath, snapshotName), dbStage);
    await cp(join(verified.backupPath, 'products'), uploadStage, { recursive: true });
    await inspectDatabase(dbStage, { cleanupSidecars: true });

    let currentDb;
    try {
      ({ db: currentDb } = await import('./database.js'));
      const checkpoint = currentDb.pragma('wal_checkpoint(TRUNCATE)')[0];
      if (checkpoint?.busy || (checkpoint?.log >= 0 && checkpoint.checkpointed < checkpoint.log)) {
        throw new Error('SQLite is busy. Stop the web server before restoring a backup.');
      }
      currentDb.close();
    } catch (error) {
      try { if (currentDb?.open) currentDb.close(); } catch {}
      if (error.message.includes('Stop the web server')) throw error;
      console.warn(`Could not checkpoint the current database before restore: ${error.message}`);
    }

    try {
      try { await rename(databasePath, dbOld); movedDatabase = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const suffix of sidecars) {
        try { await rename(`${databasePath}${suffix}`, `${dbOld}${suffix}`); movedSidecars.push(suffix); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      try { await rename(productUploadsDirectory, uploadOld); movedUploads = true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await rename(dbStage, databasePath); installedDatabase = true;
      await rename(uploadStage, productUploadsDirectory); installedUploads = true;
      const restored = await inspectDatabase(databasePath, { cleanupSidecars: true });
      for (const image of restored) {
        if (!safeRelativeName(image) || image.includes('/') || !verified.manifest.uploads.some(item => item.file === image)) {
          throw new Error(`Restored product image is missing: ${image}`);
        }
      }
      for (const item of verified.manifest.uploads) {
        const restoredImage = join(productUploadsDirectory, item.file);
        const details = await lstat(restoredImage);
        if (!details.isFile() || details.size !== item.size || await sha256File(restoredImage) !== item.sha256) {
          throw new Error(`Restored image checksum does not match: ${item.file}`);
        }
      }
      await rm(dbOld, { force: true });
      for (const suffix of sidecars) await rm(`${dbOld}${suffix}`, { force: true });
      await rm(uploadOld, { recursive: true, force: true });
      return { restoredFrom: verified.backupPath, safetyBackup: safetyCopy?.path || null, integrity: 'ok', uploads: verified.productsImages };
    } catch (error) {
      if (installedDatabase) await rm(databasePath, { force: true });
      if (installedUploads) await rm(productUploadsDirectory, { recursive: true, force: true });
      if (movedDatabase) await rename(dbOld, databasePath);
      for (const suffix of movedSidecars) await rename(`${dbOld}${suffix}`, `${databasePath}${suffix}`);
      if (movedUploads) await rename(uploadOld, productUploadsDirectory);
      throw error;
    }
  } finally {
    await rm(dbStage, { force: true });
    for (const suffix of sidecars) await rm(`${dbStage}${suffix}`, { force: true });
    await rm(uploadStage, { recursive: true, force: true });
  }
}

export function startAutomaticBackups() {
  const hours = Number(process.env.MINI_MOTORS_BACKUP_INTERVAL_HOURS || 24);
  if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 31) throw new Error('MINI_MOTORS_BACKUP_INTERVAL_HOURS must be from 1 to 744.');
  const intervalMs = hours * 60 * 60 * 1000;
  let timer;
  let running = false;
  let stopped = false;

  const schedule = delay => {
    if (stopped) return;
    timer = setTimeout(run, delay);
    timer.unref?.();
  };
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const result = await createBackup();
      console.info(`SQLite and product-image backup created: ${result.path}`);
      schedule(intervalMs);
    } catch (error) {
      console.error('Automatic store backup failed:', error.message);
      schedule(Math.min(intervalMs, 60 * 60 * 1000));
    } finally {
      running = false;
    }
  };

  void run();
  return () => { stopped = true; clearTimeout(timer); };
}
