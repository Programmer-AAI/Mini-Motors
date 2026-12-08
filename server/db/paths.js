import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
export const dataDirectory = join(projectRoot, 'data');
export const databasePath = resolve(process.env.MINI_MOTORS_DB_PATH || join(dataDirectory, 'mini-motors.sqlite'));
export const assetsDirectory = join(projectRoot, 'assets');
export const productUploadsDirectory = resolve(process.env.MINI_MOTORS_UPLOAD_DIR || join(assetsDirectory, 'products'));
export const backupDirectory = resolve(process.env.MINI_MOTORS_BACKUP_DIR || join(dataDirectory, 'backups'));
