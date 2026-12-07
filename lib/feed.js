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
// order in which they are to be versioned. An instance is a member when it matches the where of its kind, and its
// paths don't lead to another bestuurseenheid: the first path that can be followed decides, and when none can be
// followed (the data has no link to its bestuurseenheid) the instance is published on the feed of the unit.
export async function buildMembers(subjects, feed, unit) {
  const members = new Map();
  for (const member of feed.members) {
    const instances = await findInstances(subjects, member, feed);
    if (!instances.length) continue;
    const eenheden = await findBestuurseenheden(instances, member, feed);
    const published = instances.filter(
      (s) => !eenheden.has(s) || eenheden.get(s).includes(unit),
    );
    if (!published.length) continue;
    const quads = await construct(
      propertiesQuery(published, member, feed.prefixes),
    );
    quads.sort((a, b) => a.subject.value.localeCompare(b.subject.value));
    // a subject can be more than one kind of instance
    quads.forEach((quad) => members.set(key(quad), quad));
  }
  return [...members.values()];
}

async function findInstances(subjects, member, feed) {
  const bindings = await select(`${feed.prefixes}
    SELECT DISTINCT ?s WHERE {
      GRAPH ${GRAPH} {
        VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
        ${member.where}
      }
    } ORDER BY ?s`);
  return bindings.map(({ s }) => s.value);
}

// Map<subject, bestuurseenheden>, following the paths of the member in order: the first one that can be followed
// decides, so a less reliable path never overrules it.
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
