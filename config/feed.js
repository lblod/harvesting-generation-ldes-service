// The instances published on the feed of a bestuurseenheid. Every instance is a member of its own: it is versioned on
// its own, and links to other instances point to their canonical IRI, never to a version.
//
// An instance kind is:
// - where: what makes ?s an instance (its type, or the target of its shape)
// - paths: property paths from ?s to its besluit:Bestuurseenheid, most reliable first. An instance is published on the
//   feed of the bestuurseenheid of the job (its dct:subject). The first path that can be followed must lead there, so
//   an instance that belongs to another bestuurseenheid is never published on this feed. When no path can be
//   followed (the data doesn't link to a bestuurseenheid) the instance is published.
// - properties: the properties that are published (the ones of its shape), as they are in the triplestore

export const prefixes = `
PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
PREFIX besluit: <http://data.vlaanderen.be/ns/besluit#>
PREFIX mandaat: <http://data.vlaanderen.be/ns/mandaat#>
PREFIX eli: <http://data.europa.eu/eli/ontology#>
PREFIX dct: <http://purl.org/dc/terms/>
PREFIX prov: <http://www.w3.org/ns/prov#>
PREFIX mu: <http://mu.semte.ch/vocabularies/core/>
PREFIX sro: <https://data.vlaanderen.be/ns/slimmeraadpleegomgeving#>
PREFIX schema: <https://schema.org/>
PREFIX dossier: <https://data.omgeving.vlaanderen.be/ns/dossier#>
PREFIX adms: <http://www.w3.org/ns/adms#>
`;

// from a bestuursorgaan (in tijd) to its bestuurseenheid
const orgaan = 'mandaat:isTijdspecialisatieVan?/besluit:bestuurt';
const zitting = `besluit:isGehoudenDoor/${orgaan}`;
const agendapunt = `^besluit:behandelt/${zitting}`;
const behandeling = `dct:subject/${agendapunt}`;
const besluitViaBehandeling = `prov:wasGeneratedBy/${behandeling}`;
const besluitViaOrgaan = `eli:passed_by/${orgaan}`;

export const members = [
  {
    // besluit:Zitting
    where: '?s a besluit:Zitting .',
    paths: [zitting],
    properties: [
      'rdf:type',
      'besluit:isGehoudenDoor',
      'besluit:geplandeStart',
      'prov:startedAtTime',
      'prov:endedAtTime',
      'prov:atLocation',
      'besluit:heeftAanwezigeBijStart',
      'besluit:heeftVoorzitter',
      'besluit:heeftSecretaris',
      'besluit:behandelt',
      'besluit:heeftNotulen',
      'besluit:heeftBesluitenlijst',
      'besluit:heeftZittingsverslag',
      'mu:uuid',
      'prov:wasDerivedFrom',
    ],
  },
  {
    // besluit:Agendapunt
    where: '?s a besluit:Agendapunt .',
    paths: [agendapunt],
    properties: [
      'rdf:type',
      'dct:title',
      'dct:description',
      'besluit:geplandOpenbaar',
      '<http://data.vlaanderen.be/ns/besluit#Agendapunt.type>',
      'besluit:aangebrachtNa',
      'besluit:heeftOntwerpbesluit',
      'dct:references',
      'mu:uuid',
      'prov:wasDerivedFrom',
    ],
  },
  {
    // besluit:BehandelingVanAgendapunt
    where: '?s a besluit:BehandelingVanAgendapunt .',
    paths: [behandeling],
    properties: [
      'rdf:type',
      'dct:subject',
      'besluit:openbaar',
      'besluit:gebeurtNa',
      'besluit:heeftAanwezige',
      'besluit:heeftVoorzitter',
      'besluit:heeftSecretaris',
      'besluit:heeftUittreksel',
      'besluit:heeftStemming',
      'mu:uuid',
      'prov:wasDerivedFrom',
    ],
  },
  {
    // besluit:Stemming
    where: '?s a besluit:Stemming .',
    paths: [`^besluit:heeftStemming/${behandeling}`],
    properties: [
      'rdf:type',
      'besluit:onderwerp',
      'besluit:gevolg',
      'besluit:geheim',
      'besluit:aantalVoorstanders',
      'besluit:aantalTegenstanders',
      'besluit:aantalOnthouders',
      'besluit:heeftStemmer',
      'besluit:heeftVoorstander',
      'besluit:heeftTegenstander',
      'besluit:heeftOnthouder',
      'besluit:heeftAanwezige',
      'mu:uuid',
      'prov:wasDerivedFrom',
    ],
  },
  {
    // https://data.lblod.info/shacl/ldes-zitting#DocumentShape
    where: `[] prov:wasDerivedFrom|besluit:heeftNotulen|besluit:heeftBesluitenlijst|besluit:heeftZittingsverslag|besluit:heeftUittreksel ?s .`,
    paths: [
      `(^besluit:heeftNotulen|^besluit:heeftBesluitenlijst|^besluit:heeftZittingsverslag)/${zitting}`,
      `^besluit:heeftUittreksel/${behandeling}`,
      `^prov:wasDerivedFrom/${zitting}`,
      `^prov:wasDerivedFrom/${besluitViaBehandeling}`,
      `^prov:wasDerivedFrom/${besluitViaOrgaan}`,
    ],
    properties: [
      'rdf:type',
      'dct:title',
      'prov:value',
      'dct:date',
      'schema:keywords',
      'dct:subject',
      'dossier:informatieclassificatie',
      'adms:identifier',
      'mu:uuid',
    ],
  },
  {
    // besluit:Besluit
    where: '?s a besluit:Besluit .',
    paths: [besluitViaBehandeling, besluitViaOrgaan],
    properties: [
      'rdf:type',
      'eli:title',
      'eli:description',
      'prov:value',
      'besluit:motivering',
      'eli:title_short',
      'eli:date_publication',
      'eli:first_date_entry_in_force',
      'eli:date_no_longer_in_force',
      'eli:language',
      'eli:cites',
      'eli:corrects',
      'eli:consolidates',
      'eli:repeals',
      'eli:jurisdiction',
      'eli:changes',
      'eli:related_to',
      'eli:type_document',
      'prov:wasGeneratedBy',
      'eli:passed_by',
      'sro:bekrachtigt',
      'dct:subject',
      'prov:atLocation',
      'eli:has_part',
      'mu:uuid',
      'prov:wasDerivedFrom',
    ],
  },
  {
    // https://data.lblod.info/shacl/ldes-besluit#ArtikelShape
    where: '[] eli:has_part ?s .',
    paths: [
      `^eli:has_part/${besluitViaBehandeling}`,
      `^eli:has_part/${besluitViaOrgaan}`,
    ],
    properties: [
      'rdf:type',
      'prov:value',
      'eli:number',
      'eli:language',
      'prov:wasDerivedFrom',
      'mu:uuid',
    ],
  },
];

// An instance whose type is removed gets a tombstone on the feeds it was published on
export const tombstoneTypes = [
  'http://data.vlaanderen.be/ns/besluit#Zitting',
  'http://data.vlaanderen.be/ns/besluit#Agendapunt',
  'http://data.vlaanderen.be/ns/besluit#BehandelingVanAgendapunt',
  'http://data.vlaanderen.be/ns/besluit#Stemming',
  'http://data.vlaanderen.be/ns/besluit#Besluit',
  'http://data.vlaanderen.be/ns/besluit#Artikel',
];
