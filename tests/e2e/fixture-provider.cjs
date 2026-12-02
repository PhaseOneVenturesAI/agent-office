// Local-only provider CLI used by the disposable office for sign-in, plan readers and live terminals.
const path = require('node:path');
const readline = require('node:readline');
const provider = path.basename(process.argv[1]);
const args = process.argv.slice(2);
const send = message => process.stdout.write(JSON.stringify(message) + '\n');

if (args[0] === 'auth' && args[1] === 'status') {
  send({ loggedIn: true, email: 'claude-fixture@example.test', subscriptionType: 'staging' });
} else if (args[0] === 'login' && args[1] === 'status') {
  console.log('Logged in using ChatGPT');
} else if (provider === 'claude' && args.includes('--input-format')) {
  readline.createInterface({ input: process.stdin }).on('line', line => {
    if (JSON.parse(line).request_id === 'usage') send({
      type: 'control_response', response: { request_id: 'usage', subtype: 'success',
        response: { subscription_type: 'staging', rate_limits: { five_hour: { utilization: 25 } } } },
    });
  });
} else if (provider === 'codex' && args[0] === 'app-server') {
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const { id } = JSON.parse(line);
    send({ id, result: id === 2 ? { rateLimits: { planType: 'team',
      primary: { usedPercent: 42, windowDurationMins: 300 } } } : {} });
  });
} else {
  console.log('Hosted fixture worker ready');
  readline.createInterface({ input: process.stdin }).on('line', line => console.log(`Received: ${line}`));
}
