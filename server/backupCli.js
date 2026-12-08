import { resolve } from 'node:path';
import { createBackup, restoreBackup, verifyBackup } from './db/backups.js';

const [command, target] = process.argv.slice(2);

try {
  if (command === 'create') {
    const result = await createBackup({ label: 'manual' });
    console.log(`Backup created: ${result.path}`);
    console.log(`Created ${result.uploads} product-image backup file(s) at ${result.createdAt}.`);
  } else if (command === 'verify' && target) {
    const result = await verifyBackup(resolve(target));
    console.log(`Backup is valid. SQLite integrity: ${result.integrity}. Product images: ${result.productsImages}.`);
  } else if (command === 'restore' && target && process.argv.includes('--apply')) {
    console.warn('Restore is replacing the configured store database and uploaded product images.');
    console.warn('Stop the web server first. A verified pre-restore backup will be created automatically.');
    const result = await restoreBackup(resolve(target));
    console.log(`Backup restored. SQLite integrity: ${result.integrity}.`);
    if (result.safetyBackup) console.log(`Pre-restore safety backup: ${result.safetyBackup}`);
    else console.warn('The damaged or incomplete current store could not be fully backed up before restore.');
  } else {
    console.error('Usage: npm run backup; npm run backup:verify -- <backup-directory>; npm run backup:restore -- <backup-directory> --apply');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`Backup operation failed: ${error.message}`);
  process.exitCode = 1;
}
