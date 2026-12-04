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

// throws when the feed file is not valid, so the service doesn't start
export async function loadFeed(file = FEED_CONFIG_FILE) {
  const feedFile = await import(file);
  const members = feedFile.members;
  if (
    !Array.isArray(members) ||
    !members.length ||
    members.some((member) => !member.where || !member.properties?.length)
  ) {
    throw new Error(
      `${file} must export members, each with a where and properties`,
    );
  }
  return {
    prefixes: feedFile.prefixes || '',
    members,
    tombstoneTypes: feedFile.tombstoneTypes || [],
  };
}

// The quads of the subjects that are members of the feed, grouped per subject: the order in which they are versioned.
export async function buildMembers(subjects, feed) {
  if (!subjects.length) return [];
  const members = new Map();
  for (const member of feed.members) {
    const quads = await construct(
      membersQuery(subjects, member, feed.prefixes),
    );
    quads.sort((a, b) => a.subject.value.localeCompare(b.subject.value));
    for (const quad of quads) {
      if (!members.has(quad.subject.value)) {
        members.set(quad.subject.value, new Map());
      }
      // a subject can match more than one kind, or come back twice
      members.get(quad.subject.value).set(key(quad), quad);
    }
  }
  return [...members.values()].flatMap((quads) => [...quads.values()]);
}

export function membersQuery(subjects, member, prefixes) {
  const objectFilters = Object.entries(member.objectFilters || {}).map(
    ([property, pattern]) =>
      `FILTER (?p != ${property} || EXISTS { ${pattern} })`,
  );
  return `${prefixes}
    CONSTRUCT { ?s ?p ?o } WHERE {
      GRAPH ${sparqlEscapeUri(SOURCE_GRAPH)} {
        VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
        FILTER EXISTS { ${member.where} }
        VALUES ?p { ${member.properties.join(' ')} }
        ?s ?p ?o .
        FILTER (!isBlank(?o))
        ${objectFilters.join('\n')}
      }
    }`;
}

async function construct(queryString) {
  const result = await query(queryString, {}, connectionOptions);
  return result.results.bindings.map((binding) =>
    DataFactory.quad(
      DataFactory.namedNode(binding.s.value),
      DataFactory.namedNode(binding.p.value),
      toTerm(binding.o),
    ),
  );
}

function key(quad) {
  const o = quad.object;
  return `${quad.predicate.value} ${o.termType} ${o.value} ${o.language || ''} ${o.datatype?.value || ''}`;
}
