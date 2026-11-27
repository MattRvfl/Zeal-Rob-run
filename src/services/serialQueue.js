// One queue per shared resource. A rejected job must not block later jobs.
export function createSerialQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  return {
    get busy() { return pending > 0; },
    run(operation) {
      pending += 1;
      const result = tail.then(operation);
      tail = result.then(() => { pending -= 1; }, () => { pending -= 1; });
      return result;
    },
  };
}
