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

// The members among the subjects, per bestuurseenheid: Map<bestuurseenheid, quads>. The quads are grouped per
// subject, in the order in which they are to be versioned.
export async function buildMembers(subjects, feed) {
  const feeds = new Map();
  for (const member of feed.members) {
    const eenheden = await findBestuurseenheden(subjects, member, feed);
    if (!eenheden.size) continue;
    const quads = await construct(
      propertiesQuery([...eenheden.keys()], member, feed.prefixes),
    );
    quads.sort((a, b) => a.subject.value.localeCompare(b.subject.value));
    for (const quad of quads) {
      for (const eenheid of eenheden.get(quad.subject.value)) {
        if (!feeds.has(eenheid)) feeds.set(eenheid, new Map());
        // a subject can be more than one kind of instance
        feeds.get(eenheid).set(key(quad), quad);
      }
    }
  }
  return new Map(
    [...feeds].map(([eenheid, quads]) => [eenheid, [...quads.values()]]),
  );
}

// Map<subject, bestuurseenheden>, following the paths of the member in order: the first one that can be followed
// decides the feed, so a less reliable path never adds a feed.
async function findBestuurseenheden(subjects, member, feed) {
  const found = new Map();
  for (const path of member.paths) {
    const left = subjects.filter((subject) => !found.has(subject));
    if (!left.length) break;
    const bindings = await select(pathQuery(left, member, path, feed.prefixes));
    for (const { s, eenheid } of bindings) {
      if (!found.has(s.value)) found.set(s.value, []);
      found.get(s.value).push(eenheid.value);
    }
  }
  return found;
}

export function pathQuery(subjects, member, path, prefixes) {
  return `${prefixes}
    SELECT DISTINCT ?s ?eenheid WHERE {
      GRAPH ${GRAPH} {
        VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
        ${member.where}
        ?s ${path} ?eenheid .
        ?eenheid a <http://data.vlaanderen.be/ns/besluit#Bestuurseenheid> .
      }
    } ORDER BY ?s ?eenheid`;
}

export function propertiesQuery(subjects, member, prefixes) {
  return `${prefixes}
    CONSTRUCT { ?s ?p ?o } WHERE {
      GRAPH ${GRAPH} {
        VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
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
