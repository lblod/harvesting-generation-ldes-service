import { sparqlEscapeUri } from 'mu';
import { querySudo as query } from '@lblod/mu-auth-sudo';
import { DataFactory } from 'n3';
import {
  FEED_CONFIG_FILE,
  SOURCE_GRAPH,
  HIGH_LOAD_DATABASE_ENDPOINT,
} from '../constants';
import { toTerm } from './utils';

const connectionOptions = {
  sparqlEndpoint: HIGH_LOAD_DATABASE_ENDPOINT,
  mayRetry: true,
};
const GRAPH = sparqlEscapeUri(SOURCE_GRAPH);

// throws when the feed file is not valid, so the service doesn't start
export async function loadFeed(file = FEED_CONFIG_FILE) {
  const feedFile = await import(file);
  const members = feedFile.members;
  const valid = (member) =>
    member.where && member.paths?.length && member.properties?.length;
  if (!Array.isArray(members) || !members.length || !members.every(valid)) {
    throw new Error(
      `${file} must export members, each with a where, paths and properties`,
    );
  }
  return {
    prefixes: feedFile.prefixes || '',
    members,
    tombstoneTypes: feedFile.tombstoneTypes || [],
  };
}

// The quads of the members among the subjects, for the feed of the bestuurseenheid unit, grouped per subject in the
// order in which they are to be versioned. An instance is a member when it matches the where of its kind and one of its
// paths leads to the unit. One query per kind of instance.
export async function buildMembers(subjects, feed, unit) {
  const members = new Map();
  for (const member of feed.members) {
    const quads = await construct(
      membersQuery(subjects, member, unit, feed.prefixes),
    );
    quads.sort((a, b) => a.subject.value.localeCompare(b.subject.value));
    // a subject can be more than one kind of instance
    quads.forEach((quad) => members.set(key(quad), quad));
  }
  return [...members.values()];
}

export function membersQuery(subjects, member, unit, prefixes) {
  const paths = member.paths
    .map((path) => `{ ?s ${path} ${sparqlEscapeUri(unit)} . }`)
    .join(' UNION ');
  return `${prefixes}
    CONSTRUCT { ?s ?p ?o } WHERE {
      {
        SELECT DISTINCT ?s WHERE {
          GRAPH ${GRAPH} {
            VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
            ${member.where}
            ${paths}
          }
        }
      }
      GRAPH ${GRAPH} {
        VALUES ?p { ${member.properties.join(' ')} }
        ?s ?p ?o .
        FILTER (!isBlank(?o))
      }
    }`;
}

async function select(queryString) {
  const result = await query(queryString, {}, connectionOptions);
  return result.results.bindings;
}

async function construct(queryString) {
  return (await select(queryString)).map((binding) =>
    DataFactory.quad(
      DataFactory.namedNode(binding.s.value),
      DataFactory.namedNode(binding.p.value),
      toTerm(binding.o),
    ),
  );
}

function key(quad) {
  const o = quad.object;
  return `${quad.subject.value} ${quad.predicate.value} ${o.termType} ${o.value} ${o.language || ''} ${o.datatype?.value || ''}`;
}
