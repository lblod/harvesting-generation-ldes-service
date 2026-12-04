import { DataFactory, Writer } from 'n3';
import { getConfigFromEnv, addData } from '@lblod/ldes-producer';
const { namedNode } = DataFactory;

const STREAM_PREFIX = process.env.LDES_STREAM_PREFIX || process.env.BASE_URL;

export const config = getConfigFromEnv();

// Every subject in the quads becomes a member of the feed of the unit: <STREAM_PREFIX><unit>
export async function addMembers(unit, quads) {
  if (!quads.length) return;
  await addData(
    {
      ...config,
      streamPrefix: (name) => namedNode(`${STREAM_PREFIX}${name}`),
    },
    {
      folder: unit,
      contentType: 'application/n-triples',
      body: await toNTriples(quads),
    },
  );
}

function toNTriples(quads) {
  return new Promise((resolve, reject) => {
    const writer = new Writer({ format: 'N-Triples' });
    writer.addQuads(quads);
    writer.end((error, result) => (error ? reject(error) : resolve(result)));
  });
}
