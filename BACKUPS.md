# Store backups and recovery

The server creates a verified backup when it starts, then repeats it every 24 hours. Set `MINI_MOTORS_BACKUP_DIR` to a persistent backup location on a different disk or mounted storage. The default is `data/backups`, which is convenient for development but is not protection against losing the server disk. Backups contain customer/order data and product images; restrict access to that location.

Backups are written into a temporary folder first, then checked and atomically renamed into place. Each folder contains a SQLite snapshot, the uploaded `assets/products` images, and a manifest with SHA-256 checksums. SQLite integrity and foreign-key checks run before a backup is published. The server keeps the newest 30 backups by default; set `MINI_MOTORS_BACKUP_RETENTION` to change that.

## Commands

Create a backup now:

```powershell
npm run backup
```

Verify an existing backup:

```powershell
npm run backup:verify -- "F:\Mini Motors Website\data\backups\<backup-folder>"
```

Restore requires stopping the server first. The command verifies the selected backup, attempts a complete pre-restore safety backup, stages the database and uploads beside their destinations, swaps them into place, and checks the restored database and every image checksum. If the current database or image set is damaged or incomplete, the command reports that it could not make a complete safety backup and proceeds with the verified restore. `--apply` is required because restoration replaces the configured store files:

```powershell
npm run backup:restore -- "F:\Mini Motors Website\data\backups\<backup-folder>" --apply
```

The configured paths can be changed with `MINI_MOTORS_DB_PATH`, `MINI_MOTORS_UPLOAD_DIR`, and `MINI_MOTORS_BACKUP_DIR`. Keep the database and uploaded image directory on persistent storage. For production, copy completed backup folders to separate off-site storage and periodically test restores on a separate database and image directory.

`MINI_MOTORS_BACKUP_INTERVAL_HOURS` controls the automatic interval (1–744 hours; default 24). Failed backups are logged and retried within an hour.

The app uses Node.js 24 or newer and `better-sqlite3` instead of the built-in experimental SQLite module. The database remains SQLite; this changes the Node driver only.
