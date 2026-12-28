import { waitForMidnight } from './midnight';

/**
 * A test reads "today" and then runs tco several times (LEV-741). jest waits for this before it loads a test file, so it
 * holds as well where the file reads today at its head or in beforeAll, and no test's own timeout runs meanwhile.
 */
module.exports = async (): Promise<void> => {
  const wait = waitForMidnight(Date.now());
  if (wait === 0) return;
  console.log(`Waiting ${Math.ceil(wait / 1000)} s for midnight in Japan before this file (e2e/setup-midnight.ts)`);
  await new Promise(resolve => setTimeout(resolve, wait));
};
