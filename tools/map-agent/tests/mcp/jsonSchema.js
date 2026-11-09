// A small structural checker for the JSON Schema an MCP tool advertises (the subset toJsonSchema emits). It is NOT a
// validator of instances: it answers "is this a well-formed schema that a client / the model API will accept", and flags
// keywords that must never leak out of the command declarations (such as the CLI-only `positional`).

const TYPES = new Set(['string', 'integer', 'number', 'boolean', 'array', 'object']);
const KEYWORDS = new Set(['type', 'description', 'enum', 'default', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'items', 'properties', 'required', 'additionalProperties']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function typeMatches(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isInteger(value);
    case 'number': return typeof value === 'number';
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return isObject(value);
    default: return true;
  }
}

/** @returns {string[]} what is wrong with `schema` (empty = fine) */
export function schemaProblems(schema, at = 'schema') {
  const problems = [];
  if (!isObject(schema)) return [`${at}: not an object`];
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key)) problems.push(`${at}: unexpected keyword "${key}"`);
  if (schema.type !== undefined && !TYPES.has(schema.type)) problems.push(`${at}: bad type ${JSON.stringify(schema.type)}`);
  if (schema.description !== undefined && typeof schema.description !== 'string') problems.push(`${at}: description is not a string`);
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) problems.push(`${at}: enum must be a non-empty array`);
    else if (schema.type !== undefined && !schema.enum.every((v) => typeMatches(schema.type, v))) problems.push(`${at}: an enum value does not match the type`);
  }
  if (schema.default !== undefined && schema.type !== undefined && !typeMatches(schema.type, schema.default)) problems.push(`${at}: default does not match the type`);
  if (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum) problems.push(`${at}: minimum > maximum`);
  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern);
    } catch {
      problems.push(`${at}: pattern does not compile`);
    }
  }
  if (schema.items !== undefined) {
    if (schema.type !== 'array') problems.push(`${at}: items on a non-array`);
    problems.push(...schemaProblems(schema.items, `${at}.items`));
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties)) problems.push(`${at}: properties is not an object`);
    else for (const [name, node] of Object.entries(schema.properties)) problems.push(...schemaProblems(node, `${at}.properties.${name}`));
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required) || !schema.required.every((r) => typeof r === 'string')) problems.push(`${at}: required must be an array of strings`);
    else if (!schema.required.every((r) => isObject(schema.properties) && r in schema.properties)) problems.push(`${at}: required names a property that is not declared`);
  }
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') problems.push(`${at}: additionalProperties is not a boolean`);
  return problems;
}

/** A tool inputSchema must additionally be an object schema at the root. */
export function inputSchemaProblems(schema, at = 'inputSchema') {
  const problems = schemaProblems(schema, at);
  if (isObject(schema) && schema.type !== 'object') problems.push(`${at}: the root type must be "object"`);
  return problems;
}
