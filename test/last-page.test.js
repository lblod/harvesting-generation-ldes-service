import { readFile, rm } from 'fs/promises';
import { load } from './triplestore';
import { readDiffFile } from '../lib/graph';
import { loadFeed } from '../lib/feed';
import { readLastPage } from '../lib/last-page';
import { generateFeed } from '../lib/pipeline-generating-ldes';

// a zitting and an agendapunt of bestuurseenheid/last-page
const DATA = 'test/examples/new-insert/0007.ttl';
const UNIT = 'http://ex.org/bestuurseenheid/last-page';
const STREAM = `${process.env.BASE_URL}last-page`;

test('the last page of a feed is kept, and a feed whose pages are gone is not restarted', async () => {
  load(await readFile(DATA, 'utf-8'));
  const { subjects } = await readDiffFile(DATA);
  const feed = await loadFeed();

  await generateFeed(feed, UNIT, subjects);
  expect(await readLastPage(STREAM)).toBe(1);

  await rm(`${process.env.DATA_FOLDER}/last-page`, { recursive: true });
  await expect(generateFeed(feed, UNIT, subjects)).rejects.toThrow(
    'was at page 1, but its pages are gone',
  );
});
