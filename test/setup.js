import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.BASE_URL = 'http://example.org/ldes/';
process.env.DATA_FOLDER = mkdtempSync(join(tmpdir(), 'ldes-'));
// small checkpoint pages, so a checkpoint has more than one
process.env.MAX_PAGE_SIZE_BYTES = '1500';
process.env.FEED_CONFIG_FILE = join(process.cwd(), 'config/feed.js');

// no mu-javascript-template in the tests, and an in-memory triplestore
jest.mock(
  'mu',
  () => ({
    sparqlEscapeUri: (uri) => `<${uri}>`,
    sparqlEscapeString: (value) => JSON.stringify(value),
    sparqlEscapeDateTime: (value) =>
      `"${value}"^^<http://www.w3.org/2001/XMLSchema#dateTime>`,
  }),
  { virtual: true },
);
jest.mock('@lblod/mu-auth-sudo', () => require('./triplestore'));

let mockUuid = 0;
jest.mock('uuid', () => ({ v4: () => `${++mockUuid}` }));
beforeEach(() => {
  mockUuid = 0;
});
jest.useFakeTimers({
  now: new Date('2026-01-01T00:00:00.000Z'),
  doNotFake: [
    'hrtime',
    'nextTick',
    'performance',
    'queueMicrotask',
    'setImmediate',
    'clearImmediate',
    'setInterval',
    'clearInterval',
    'setTimeout',
    'clearTimeout',
  ],
});
