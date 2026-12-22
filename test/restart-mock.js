// Loaded into the server test/restart.js starts (node --import): the mocked
// sources, with every download taking HOLD_MS.
import { mockSubs } from './mock-subs.js';

const m = mockSubs();
const ms = Number(process.env.HOLD_MS || 0);
for (let n = 1; n <= 20; n++) {
  m.titles.set(n, ['A']);
  if (ms) m.hold.set(n, { then: (done) => setTimeout(done, ms) });
}
