import { DataFactory, Writer } from 'n3';
import { getConfigFromEnv, addData } from '@lblod/ldes-producer';
const { namedNode } = DataFactory;

const STREAM_PREFIX = process.env.LDES_STREAM_PREFIX || process.env.BASE_URL;

export const config = getConfigFromEnv();

// Every subject in the quads becomes a member of the feed <STREAM_PREFIX><name>, stored in <DATA_FOLDER>/<name>.
export async function addMembers(name, quads) {
  if (!quads.length) return;
  await addData(
    {
      ...config,
      streamPrefix: (folder) => namedNode(`${STREAM_PREFIX}${folder}`),
    },
    {
      folder: name,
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
