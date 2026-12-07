import { sparqlEscapeUri } from 'mu';
import { querySudo as query, updateSudo as update } from '@lblod/mu-auth-sudo';
import { DEFAULT_GRAPH, HIGH_LOAD_DATABASE_ENDPOINT } from '../constants';

// The last page of every feed is kept in the triplestore, not next to the pages: when the pages are removed to
// generate a feed again, the page its clients are on is still known, so the new feed can link it.

const LAST_PAGE = 'http://mu.semte.ch/vocabularies/ext/ldesLastPage';
const connectionOptions = {
  sparqlEndpoint: HIGH_LOAD_DATABASE_ENDPOINT,
  mayRetry: true,
};

export async function readLastPage(stream) {
  const result = await query(
    `SELECT ?page WHERE {
      GRAPH ${sparqlEscapeUri(DEFAULT_GRAPH)} {
        ${sparqlEscapeUri(stream)} <${LAST_PAGE}> ?page .
      }
    } LIMIT 1`,
    {},
    connectionOptions,
  );
  const row = result.results.bindings[0];
  return row ? parseInt(row.page.value) : null;
}

export async function saveLastPage(stream, page) {
  await update(
    `DELETE {
      GRAPH ${sparqlEscapeUri(DEFAULT_GRAPH)} {
        ${sparqlEscapeUri(stream)} <${LAST_PAGE}> ?page .
      }
    } INSERT {
      GRAPH ${sparqlEscapeUri(DEFAULT_GRAPH)} {
        ${sparqlEscapeUri(stream)} <${LAST_PAGE}> ${parseInt(page)} .
      }
    } WHERE {
      OPTIONAL {
        GRAPH ${sparqlEscapeUri(DEFAULT_GRAPH)} {
          ${sparqlEscapeUri(stream)} <${LAST_PAGE}> ?page .
        }
      }
    }`,
    {},
    connectionOptions,
  );
}
