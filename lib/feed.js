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
// paths leads to the unit.
export async function buildMembers(subjects, feed, unit) {
  const members = new Map();
  for (const member of feed.members) {
    const published = await findInstances(subjects, member, unit, feed);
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

// The subjects that match the where of the member and have a path to the unit. The where is checked first, in one
// cheap query, so the paths are only followed for the instances of this kind; then one query per path.
async function findInstances(subjects, member, unit, feed) {
  const instances = (
    await select(instancesQuery(subjects, member, feed.prefixes))
  ).map(({ s }) => s.value);
  const found = new Set();
  for (const path of member.paths) {
    const left = instances.filter((subject) => !found.has(subject));
    if (!left.length) break;
    const bindings = await select(pathQuery(left, path, feed.prefixes));
    bindings
      .filter(({ eenheid }) => eenheid.value === unit)
      .forEach(({ s }) => found.add(s.value));
  }
  return [...found].sort((a, b) => a.localeCompare(b));
}

// All the instances of the bestuurseenheid unit, as a map from each instance to the indexes of its kinds in
// feed.members. The instances are in the order of their first kind, then of their IRI.
export async function findUnitInstances(feed, unit, limit) {
  const kinds = new Map();
  for (const [index, member] of feed.members.entries()) {
    const found = new Set();
    for (const path of member.paths) {
      for (let offset = 0; ; offset += limit) {
        const bindings = await select(
          unitInstancesQuery(unit, member, path, feed.prefixes, limit, offset),
        );
        bindings.forEach(({ s }) => found.add(s.value));
        if (bindings.length < limit) break;
      }
    }
    for (const subject of [...found].sort((a, b) => a.localeCompare(b))) {
      if (!kinds.has(subject)) kinds.set(subject, new Set());
      kinds.get(subject).add(index);
    }
  }
  return kinds;
}

// The quads of the subjects, which are instances of the kinds given for them by findUnitInstances, grouped per
// subject in the order of the subjects. The properties of every kind of a subject are combined.
export async function buildInstanceMembers(subjects, kinds, feed) {
  const members = new Map(subjects.map((subject) => [subject, new Map()]));
  for (const [index, member] of feed.members.entries()) {
    const instances = subjects.filter((s) => kinds.get(s)?.has(index));
    if (!instances.length) continue;
    const quads = await construct(
      propertiesQuery(instances, member, feed.prefixes),
    );
    quads.forEach((quad) =>
      members.get(quad.subject.value).set(key(quad), quad),
    );
  }
  return [...members.values()].flatMap((quads) => [...quads.values()]);
}

// The instances of a kind with the path to the bestuurseenheid unit. Unlike pathQuery, the end of the path is fixed:
// all of the data of the unit is wanted.
export function unitInstancesQuery(
  unit,
  member,
  path,
  prefixes,
  limit,
  offset,
) {
  return `${prefixes}
    SELECT DISTINCT ?s WHERE {
      GRAPH ${GRAPH} {
        ${member.where}
      }
      ?s ${path} ${sparqlEscapeUri(unit)} .
    } ORDER BY ?s LIMIT ${limit} OFFSET ${offset}`;
}

export function instancesQuery(subjects, member, prefixes) {
  return `${prefixes}
    SELECT DISTINCT ?s WHERE {
      GRAPH ${GRAPH} {
        VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
        ${member.where}
      }
    }`;
}

// The instances are in SOURCE_GRAPH, but their path to the bestuurseenheid can run through any graph (e.g. the
// bestuursorganen of the OP and mandatendatabank consumers). The end of the path is left open, so the path is followed
// from the subjects: a fixed bestuurseenheid makes the triplestore walk back through all of its data.
export function pathQuery(subjects, path, prefixes) {
  return `${prefixes}
    SELECT DISTINCT ?s ?eenheid WHERE {
      VALUES ?s { ${subjects.map((s) => sparqlEscapeUri(s)).join(' ')} }
      ?s ${path} ?eenheid .
    }`;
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
