// Deliberately implements the read-only commands exercised by the staging boards.
const [group, verb, ...args] = process.argv.slice(2);
const encode = value => process.stdout.write(JSON.stringify(value));
const open = args[args.indexOf('--state') + 1] === 'open';
const repo = `https://github.com/fixture-org/${require('node:path').basename(process.cwd())}`;
const at = new Date().toISOString();
const common = { state: 'OPEN', createdAt: at, updatedAt: at, author: { login: 'fixture-user' }, labels: [] };
const issue = { ...common, number: 17, title: 'Document the test elevator', url: `${repo}/issues/17`, body: 'Fixture issue details.', assignees: [], comments: [] };
const pull = { ...common, number: 23, title: 'Polish the test floor', url: `${repo}/pull/23`, body: 'Fixture pull request details.', headRefName: 'fixture-topic', baseRefName: 'main' };

if (group === 'issue' && verb === 'list') {
  encode(open ? [issue] : []);
} else if (group === 'pr' && verb === 'list') {
  encode(open ? [pull] : []);
} else if (group === 'issue' && verb === 'view' && args[0] === String(issue.number)) {
  encode(issue);
} else if (group === 'pr' && verb === 'view' && args[0] === String(pull.number)) {
  encode(pull);
} else if (group === 'pr' && verb === 'diff' && args[0] === String(pull.number)) {
  process.stdout.write('diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-# Fixture\n+# Staging fixture\n');
} else if (group === 'repo' && verb === 'view') {
  encode({ nameWithOwner: `fixture-org/${require('node:path').basename(process.cwd())}`, squashMergeAllowed: true });
} else if (group === 'api' && verb === 'repos/{owner}/{repo}/pulls/23/comments?per_page=100') {
  // This query asks for one JSON record per comment. The fixture has no comments.
  process.stdout.write('');
} else if (group === 'api' && verb === 'user') {
  if (args.includes('.login')) process.stdout.write('fixture-user');
  else encode({ login: 'fixture-user', id: 1234, name: 'Fixture User' });
} else {
  process.stderr.write('GitHub operation unavailable in colleague staging\n');
  process.exitCode = 1;
}
