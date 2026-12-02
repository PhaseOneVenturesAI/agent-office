// Replay the two-member queue walk on a production build:
// node --import tsx tests/e2e/colleague-queue-phone.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { colleague, launchBrowser } from './colleague-browser.mjs';
import { root, secondTeammate, stage, startOffice, teammate } from './colleague-fixtures.mjs';

const title = 'Check the elevator label';
const prompt = title + '\nCompare the lobby sign with the floor picker before changing the label.';
const queueRow = dialog => dialog.locator('li.queued').filter({ hasText: title });
const removeButton = row => row.getByRole('button', { name: 'Remove', exact: true });

async function openQueue(page) {
  await page.locator('#floor').selectOption('plimbo');
  await page.locator('#btn-queue').click();
  const dialog = page.getByRole('dialog', { name: 'Task queue', exact: true });
  await dialog.waitFor();
  assert.equal(await page.evaluate(() => innerWidth === 400 && document.documentElement.scrollWidth <= innerWidth), true);
  return dialog;
}

export async function phoneQueueWalk(browser, url, sandbox, shot) {
  let creator, observer;
  try {
    creator = await colleague(browser, url, sandbox, teammate, { lite: true });
    observer = await colleague(browser, url, sandbox, secondTeammate, { lite: true });
    const mine = await openQueue(creator.page);
    const other = await openQueue(observer.page);
    const input = mine.getByRole('textbox', { name: 'New task' });
    const add = mine.getByRole('button', { name: 'Add to queue' });
    await mine.getByText('Nothing on the queue yet.').waitFor();
    await add.click();
    assert.equal(await input.evaluate(node => node === document.activeElement), true);
    assert.equal(await mine.locator('li.queued').count(), 0);
    await shot('01-empty', creator.page, 'Empty submission keeps the queue empty and focuses New task.');

    await input.fill(prompt);
    await add.click();
    await queueRow(mine).locator('summary').click();
    assert.equal(await queueRow(mine).locator('.queue-prompt').innerText(), prompt);
    assert.equal(await queueRow(mine).count(), 1);
    const otherRow = queueRow(other);
    await otherRow.waitFor();
    assert.equal(await otherRow.count(), 1);
    await shot('02-created', creator.page, 'One task reaches both members and its expanded prompt keeps both lines.');

    await otherRow.getByText(`Only ${teammate.name} or an admin can change this task.`, { exact: true }).waitFor();
    assert.match(await otherRow.locator('.queue-meta').first().innerText(), /added by/);
    assert.equal(await otherRow.getByRole('button', { name: /^(Remove|Move up|Move down)$/ }).count(), 0);
    await shot('03-other-teammate', observer.page, 'The other member sees who can change the task and has no Remove or Move controls.');

    const queued = observer.received.filter(frame => frame.t === 'queue').at(-1)?.state.tasks.find(task => task.title === title);
    assert.equal(queued?.owner, teammate.id);
    await observer.page.evaluate(taskId => window.__lite.net.send({ t: 'queue.remove', taskId }), queued.id);
    const refusal = `Only ${teammate.name} (who queued this task) or an admin can remove it.`;
    await observer.page.getByText(refusal, { exact: true }).waitFor();
    assert.equal(await otherRow.isVisible(), true);
    assert.equal(await queueRow(mine).isVisible(), true);
    await shot('03b-forced-refusal', observer.page, refusal);

    await creator.page.reload();
    const restored = await openQueue(creator.page);
    await queueRow(restored).locator('summary').click();
    assert.equal(await queueRow(restored).locator('.queue-prompt').innerText(), prompt);
    await shot('04-persisted', creator.page, 'A fresh page load restores the original multiline prompt.');

    await removeButton(queueRow(restored)).click();
    await restored.getByText('Nothing on the queue yet.').waitFor();
    await other.getByText('Nothing on the queue yet.').waitFor();
    const disk = JSON.parse(await readFile(join(sandbox.projects, 'plimbo', '.agent-office', 'queue.json'), 'utf8'));
    assert.equal(disk.tasks.length, 0);
    assert.equal(disk.maxWorkers, 0);
    await shot('05-removed', creator.page, 'The creator removes the task, both clients clear it, and it is removed from disk.');
    for (const client of [creator, observer]) {
      assert.deepEqual(client.errors, []);
      assert.deepEqual(client.blocked, []);
    }
    return { width: 400, readOnly: true, refusal, tasksRemaining: disk.tasks.length };
  } finally {
    await observer?.context.close();
    await creator?.context.close();
  }
}

async function replay() {
  const output = join(root, '.paradev/shots-queue-remove');
  await mkdir(output, { recursive: true });
  const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const steps = [];
  const shot = async (name, page, observed) => {
    const file = name + '.png';
    const bytes = await page.screenshot({ path: join(output, file), animations: 'disabled' });
    steps.push({ file, observed, sha256: createHash('sha256').update(bytes).digest('hex') });
    console.log(`PASS ${observed}`);
  };
  const sandbox = stage();
  let office, browser;
  const result = { revision, viewport: '400×844', steps };
  try {
    // Isolate the queue from the unrelated workers used in the full staging suite.
    await writeFile(join(sandbox.projects, 'plimbo', '.agent-office', 'workers.json'), '[]');
    office = await startOffice(sandbox, join(output, 'office.log'));
    browser = await launchBrowser();
    result.browser = browser.version();
    result.evidence = await phoneQueueWalk(browser, office.url, sandbox, shot);
    result.status = 'passed';
    console.log('PASS two-member /lite queue replay at 400×844, with no browser errors or off-origin requests.');
  } catch (error) {
    result.status = 'failed';
    result.error = error.message;
    throw error;
  } finally {
    await browser?.close();
    await office?.stop();
    sandbox.cleanup();
    await writeFile(join(output, 'receipt.json'), JSON.stringify(result, null, 2) + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await replay();
