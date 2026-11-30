export function timestampedLog(write: (line: string) => void, now = () => new Date()) {
  return (message: string) => {
    const stamp = now().toISOString();
    for (const line of message.split(/\r?\n/)) write(`${stamp} ${line}`);
  };
}
