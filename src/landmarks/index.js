// Registry of hand-modelled buildings. Each module file exports a default object { 'OSM building name': { build(ctx) } }.
// A registered building skips the generic walls/roof/facade; see README.md for the ctx API.
import memorial from './memorial.js';
import oldyard from './oldyard.js';
import libraries from './libraries.js';
import houses from './houses.js';

export const LANDMARKS = { ...memorial, ...oldyard, ...libraries, ...houses };
