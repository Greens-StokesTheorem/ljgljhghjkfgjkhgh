// Remap dataset task statuses (todo/in_progress/done) to the seeded column names
// (To Do / In Progress / Done) so /board renders every task.
// Usage:
//   node remap-kanban.mjs <workspace.db>            # -> To Do / In Progress / Done
//   node remap-kanban.mjs <workspace.db> --reverse  # -> todo / in_progress / done
import Database from '/Users/autumn/Documents/syncedspace/backend/node_modules/better-sqlite3/lib/index.js';
const file = process.argv[2];
const reverse = process.argv.includes('--reverse');
if (!file) {
	console.error('usage: node remap-kanban.mjs <workspace.db> [--reverse]');
	process.exit(1);
}
const db = new Database(file);
const pairs = reverse
	? [
			['To Do', 'todo'],
			['In Progress', 'in_progress'],
			['Done', 'done'],
		]
	: [
			['todo', 'To Do'],
			['in_progress', 'In Progress'],
			['done', 'Done'],
		];
const txn = db.transaction(() => {
	for (const [from, to] of pairs) {
		db.prepare("UPDATE entities SET status = ? WHERE type = 'task' AND status = ?").run(to, from);
	}
});
txn();
console.log(db.prepare("SELECT status, COUNT(*) n, SUM(completed) done FROM entities WHERE type='task' AND deleted_at IS NULL GROUP BY status").all());
db.pragma('wal_checkpoint(TRUNCATE)');
db.close();
